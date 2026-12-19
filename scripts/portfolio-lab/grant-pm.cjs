// The only way to grant or revoke the Portfolio Manager role. There is deliberately no API route
// or dashboard screen for this. It needs a migration-capable database connection (DIRECT_URL).
//
//   npm run portfolio-lab:grant-pm -- --list
//   npm run portfolio-lab:grant-pm -- --email someone@example.com [--note "why"]            (dry run)
//   npm run portfolio-lab:grant-pm -- --email someone@example.com --apply
//   npm run portfolio-lab:grant-pm -- --email someone@example.com --revoke --apply
//
// Policy: the fund has one Portfolio Manager. Granting a second person is refused unless
// --allow-multiple is passed.
const os = require('node:os');
require('@next/env').loadEnvConfig(process.cwd());
const { Client } = require('pg');
const { createId } = require('@paralleldrive/cuid2');

const SCOPE = 'fund';
const MEMBER_ROLES = new Set(['user', 'editor', 'admin']);

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const has = (name) => process.argv.includes(name);

async function activeGrants(client) {
  const { rows } = await client.query(
    `select g.id, g."grantedAt", g."grantedBy", u.email, u.name, u.role
       from portfolio_manager_grants g join "User" u on u.id = g."userId"
      where g."revokedAt" is null and g.scope = $1 order by g."grantedAt"`,
    [SCOPE]
  );
  return rows;
}

(async () => {
  const url = process.env.PORTFOLIO_LAB_MIGRATION_URL || process.env.DIRECT_URL || process.env.DATABASE_POSTGRES_URL;
  if (!url) throw new Error('Set DIRECT_URL (a migration-capable connection) to run this script.');
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 8000 });
  await client.connect();
  try {
    if (has('--list') || !arg('--email')) {
      const grants = await activeGrants(client);
      console.log(grants.length ? 'Active Portfolio Manager grants:' : 'No active Portfolio Manager grants.');
      for (const g of grants) console.log(`  ${g.email} (${g.role}) since ${g.grantedAt.toISOString()} by ${g.grantedBy}`);
      if (!arg('--email')) return;
    }

    const email = String(arg('--email')).trim().toLowerCase();
    const { rows: users } = await client.query(
      `select id, email, name, role, "emailVerified" from "User" where lower(email) = $1`,
      [email]
    );
    if (users.length !== 1) throw new Error(`No user with email ${email}.`);
    const user = users[0];
    const apply = has('--apply');

    if (has('--revoke')) {
      const { rows } = await client.query(
        `select id from portfolio_manager_grants where "userId" = $1 and scope = $2 and "revokedAt" is null`,
        [user.id, SCOPE]
      );
      if (!rows.length) return console.log(`${email} does not hold the Portfolio Manager role.`);
      if (!apply) return console.log(`Dry run: would revoke Portfolio Manager from ${email}. Add --apply.`);
      await client.query(
        `update portfolio_manager_grants set "revokedAt" = now() where "userId" = $1 and scope = $2 and "revokedAt" is null`,
        [user.id, SCOPE]
      );
      return console.log(`Revoked Portfolio Manager from ${email}. Takes effect on their next request.`);
    }

    if (!user.emailVerified) throw new Error(`${email} has not verified their email.`);
    if (!MEMBER_ROLES.has(user.role)) throw new Error(`${email} has role "${user.role}"; only members can be Portfolio Manager.`);
    const grants = await activeGrants(client);
    if (grants.some((g) => g.email.toLowerCase() === email)) return console.log(`${email} already holds the Portfolio Manager role.`);
    if (grants.length && !has('--allow-multiple')) {
      throw new Error(
        `Refusing: ${grants.map((g) => g.email).join(', ')} already holds the role. Revoke first, or pass --allow-multiple.`
      );
    }
    const grantedBy = `cli:${os.userInfo().username}`;
    if (!apply) return console.log(`Dry run: would grant Portfolio Manager to ${email} (${user.role}). Add --apply.`);
    await client.query(
      `insert into portfolio_manager_grants (id, "userId", scope, "grantedBy", note) values ($1, $2, $3, $4, $5)`,
      [createId(), user.id, SCOPE, grantedBy, arg('--note') ?? null]
    );
    console.log(`Granted Portfolio Manager to ${email} (keeps role "${user.role}").`);
  } finally {
    await client.end();
  }
})().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
