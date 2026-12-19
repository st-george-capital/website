// Verifies who may book trades and change holdings, by running the real route handlers inside
// one database transaction that is always rolled back. Auth is stubbed only inside this process.
// If the Portfolio Lab migration has not been applied yet, its DDL runs inside the same
// transaction and is rolled back too, so nothing persists either way.
//
//   npm run portfolio-lab:verify-access
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
require('@next/env').loadEnvConfig(process.cwd());
require('sucrase/register/ts');
const { PrismaClient } = require('@prisma/client');
const { NextRequest } = require('next/server');

const client = new PrismaClient({
  datasourceUrl: process.env.PORTFOLIO_LAB_MIGRATION_URL || process.env.DIRECT_URL || process.env.DATABASE_URL,
});
let session = null;
let db;
const originalLoad = Module._load;
Module._load = function (id, parent, isMain) {
  if (id === '@/lib/prisma') return { prisma: db };
  if (id === 'next-auth' || id === 'next-auth/next') return { getServerSession: async () => session };
  if (id === '@/lib/auth') {
    return {
      authOptions: {},
      getSession: async () => session,
      requireAuth: async () => {
        if (!session) throw new Error('NEXT_REDIRECT');
        return session;
      },
    };
  }
  if (id === 'next/cache') return { revalidatePath() {}, revalidateTag() {} };
  return originalLoad.call(this, id.startsWith('@/') ? path.join(process.cwd(), id.slice(2)) : id, parent, isMain);
};

const ROLLBACK = new Error('PORTFOLIO_LAB_TEST_ROLLBACK');
const route = (p) => require(path.join(process.cwd(), 'app/api', p, 'route.ts'));
const req = (url, body, method = 'POST') =>
  new NextRequest(`http://localhost${url}`, {
    method,
    ...(body !== undefined ? { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}),
  });
const as = (user) => {
  session = user ? { user: { id: user.id, email: user.email, name: user.name, role: user.role } } : null;
};
let passed = 0;
const check = async (label, fn) => {
  await fn();
  passed += 1;
  console.log(`  ok  ${label}`);
};

(async () => {
  try {
    await client.$transaction(
      async (tx) => {
        db = new Proxy(tx, { get: (t, k) => (k === '$transaction' ? async (fn) => fn(tx) : t[k]) });

        const exists = await tx.$queryRaw`select to_regclass('public.portfolio_manager_grants') is not null as ok`;
        if (!exists[0].ok) {
          console.log('Migration not applied yet: running its DDL inside the test transaction (rolled back).');
          const sql = fs.readFileSync(
            path.join(process.cwd(), 'prisma/migrations/20261218000000_portfolio_lab/migration.sql'),
            'utf8'
          );
          for (const s of sql.split('\n').map((l) => l.replace(/--.*$/, '')).join('\n').split(';').map((x) => x.trim()).filter(Boolean)) {
            await tx.$executeRawUnsafe(s);
          }
        }

        const stamp = Date.now();
        const mk = (role, tag) =>
          tx.user.create({
            data: { email: `pl-${tag}-${stamp}@example.invalid`, passwordHash: 'test-only', name: `PL ${tag}`, role, emailVerified: true },
          });
        const visitor = await mk('visitor', 'visitor');
        const member = await mk('user', 'member');
        const admin = await mk('admin', 'admin');
        const pm = await mk('admin', 'pm');
        await tx.portfolioManagerGrant.create({ data: { userId: pm.id, grantedBy: 'verify-access' } });

        const trades = route('trades');
        const holdings = route('holdings');
        const holding = route('holdings/[id]');
        const snapshots = route('portfolio/snapshots');
        const settings = route('settings');
        const users = route('users/[id]');
        const me = route('portfolio-lab/me');
        const ticker = `ZZTEST${String(stamp).slice(-4)}`;
        const buy = (key) => req('/api/trades', { ticker, action: 'BUY', quantity: 1, price: 1, exchange: 'US', idempotencyKey: key });

        await check('signed out: booking a trade returns 401', async () => {
          as(null);
          assert.equal((await trades.POST(buy())).status, 401);
        });
        for (const [label, user] of [['visitor', visitor], ['member', member], ['admin without the grant', admin]]) {
          await check(`${label}: cannot book trades, change holdings, snapshot or set initialCash (403)`, async () => {
            as(user);
            assert.equal((await trades.POST(buy())).status, 403);
            assert.equal((await holdings.POST(req('/api/holdings', { ticker, assetType: 'Equity', quantity: 1, entryDate: '2026-01-02' }))).status, 403);
            assert.equal((await holding.PATCH(req('/api/holdings/x', { notes: 'x' }, 'PATCH'), { params: { id: 'x' } })).status, 403);
            assert.equal((await holding.DELETE(req('/api/holdings/x', undefined, 'DELETE'), { params: { id: 'x' } })).status, 403);
            assert.equal((await snapshots.POST()).status, 403);
            if (user.role === 'admin') {
              assert.equal((await settings.POST(req('/api/settings', { key: 'initialCash', value: '1' }))).status, 403);
            }
          });
        }

        await check('admin without the grant: /api/portfolio-lab/me reports not a Portfolio Manager', async () => {
          as(admin);
          const body = await (await me.GET()).json();
          assert.equal(body.isPortfolioManager, false);
        });

        await check('Portfolio Manager: books a trade, recorded with bookedById and an audit entry', async () => {
          as(pm);
          const res = await trades.POST(buy(`verify-${stamp}`));
          assert.equal(res.status, 201);
          const { transaction } = await res.json();
          assert.equal(transaction.bookedById, pm.id);
          const audit = await tx.portfolioAuditLog.findFirst({ where: { entityId: transaction.id, action: 'trade.buy' } });
          assert.ok(audit, 'audit row written');
          assert.equal(audit.actorId, pm.id);
        });

        await check('Portfolio Manager: resubmitting the same ticket does not book twice', async () => {
          as(pm);
          const res = await trades.POST(buy(`verify-${stamp}`));
          assert.equal(res.status, 200);
          assert.equal((await res.json()).duplicate, true);
          assert.equal(await tx.transaction.count({ where: { ticker } }), 1);
        });

        await check('Portfolio Manager: holding edits only touch whitelisted fields', async () => {
          as(pm);
          const h = await tx.holding.findUnique({ where: { ticker } });
          const res = await holding.PATCH(req(`/api/holdings/${h.id}`, { notes: 'checked', ticker: 'HIJACK', id: 'other' }, 'PATCH'), { params: { id: h.id } });
          assert.equal(res.status, 200);
          const after = await tx.holding.findUnique({ where: { id: h.id } });
          assert.equal(after.ticker, ticker);
          assert.equal(after.notes, 'checked');
        });

        await check('Portfolio Manager: can set initialCash and take a snapshot', async () => {
          as(pm);
          assert.equal((await settings.POST(req('/api/settings', { key: 'initialCash', value: '100000' }))).status, 200);
          assert.equal((await snapshots.POST()).status, 201);
        });

        await check('Users API cannot grant Portfolio Manager through any payload', async () => {
          as(admin);
          const p = { params: { id: member.id } };
          assert.equal((await users.PATCH(req(`/api/users/${member.id}`, { role: 'portfolio_manager' }, 'PATCH'), p)).status, 400);
          assert.equal((await users.PATCH(req(`/api/users/${member.id}`, { portfolioManager: true, isPortfolioManager: true }, 'PATCH'), p)).status, 400);
          assert.equal((await users.PATCH(req(`/api/users/${member.id}`, { tags: ['portfolio manager'] }, 'PATCH'), p)).status, 200);
          as(member);
          assert.equal((await trades.POST(buy())).status, 403);
          assert.equal(await tx.portfolioManagerGrant.count({ where: { userId: member.id } }), 0);
        });

        await check('Revoking the grant takes effect on the next request', async () => {
          await tx.portfolioManagerGrant.updateMany({ where: { userId: pm.id, revokedAt: null }, data: { revokedAt: new Date() } });
          as(pm);
          assert.equal((await trades.POST(buy())).status, 403);
        });

        throw ROLLBACK;
      },
      { timeout: 60000, maxWait: 10000 }
    );
  } catch (error) {
    if (error !== ROLLBACK) throw error;
  } finally {
    await client.$disconnect();
  }
  console.log(`\n${passed} access checks passed. All test records rolled back.`);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
