// Apply only the additive Portfolio Lab migration; never push or reset the full schema.
// Usage: npm run portfolio-lab:setup            (dry run: shows what already exists)
//        npm run portfolio-lab:setup -- --apply (creates missing tables, columns and indexes)
const fs = require('node:fs');
const path = require('node:path');
require('@next/env').loadEnvConfig(process.cwd());
const { Client } = require('pg');

const MIGRATIONS = [
  path.join(__dirname, '../../prisma/migrations/20261218000000_portfolio_lab/migration.sql'),
  path.join(__dirname, '../../prisma/migrations/20261219000000_saved_portfolios/migration.sql'),
];
const TABLES = [
  'portfolio_manager_grants',
  'portfolio_audit_log',
  'fx_rate_daily',
  'factor_returns_daily',
  'regime_allocation_runs',
  'regime_allocation_paper_track',
  'saved_portfolios',
];

function statements(sql) {
  return sql
    .split('\n')
    .map((line) => line.replace(/--.*$/, ''))
    .join('\n')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
}

(async () => {
  const url = process.env.PORTFOLIO_LAB_MIGRATION_URL || process.env.DIRECT_URL || process.env.DATABASE_POSTGRES_URL;
  if (!url) throw new Error('Set DIRECT_URL (a migration-capable connection) to run this script.');
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 8000 });
  await client.connect();
  try {
    const { rows } = await client.query(
      `select table_name from information_schema.tables where table_schema = 'public' and table_name = any($1)`,
      [TABLES]
    );
    const cols = await client.query(
      `select column_name from information_schema.columns where table_name = 'Transaction' and column_name in ('bookedById','idempotencyKey')`
    );
    const present = new Set(rows.map((r) => r.table_name));
    console.log(`Database host: ${new URL(url).hostname}`);
    for (const t of TABLES) console.log(`  ${present.has(t) ? 'exists ' : 'missing'}  ${t}`);
    console.log(`  Transaction columns present: ${cols.rows.map((r) => r.column_name).join(', ') || 'none'}`);

    if (!process.argv.includes('--apply')) {
      console.log('\nDry run. Re-run with --apply to create anything missing (additive, idempotent).');
      return;
    }
    await client.query('BEGIN');
    for (const file of MIGRATIONS) for (const statement of statements(fs.readFileSync(file, 'utf8'))) await client.query(statement);
    await client.query('COMMIT');
    console.log('\nPortfolio Lab tables, columns and indexes are ready.');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
})().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
