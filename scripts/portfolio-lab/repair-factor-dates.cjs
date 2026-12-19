// Repairs factor_returns_daily and fx_rate_daily rows written by an earlier load-factors.cjs, which sent
// JavaScript Dates through node-postgres in local time (America/Toronto): a row for 2018-01-02 was stored
// as 2018-01-01 19:00 (20:00 in daylight time). Each such row is moved back to UTC midnight of its real
// date; where a correct midnight row already exists, the misdated duplicate is deleted instead.
//
//   node scripts/portfolio-lab/repair-factor-dates.cjs            (dry run: repairs inside a transaction, checks, rolls back)
//   node scripts/portfolio-lab/repair-factor-dates.cjs --apply    (commits)
//
// The check: SPY's daily return must correlate with the same day's Mkt-RF above 0.95 after the repair.
require('@next/env').loadEnvConfig(process.cwd());
const { PrismaClient } = require('@prisma/client');

const APPLY = process.argv.includes('--apply');
const ZONE = 'America/Toronto';
const TABLES = [
  { table: 'factor_returns_daily', key: 'region' },
  { table: 'fx_rate_daily', key: 'pair' },
];
const ROLLBACK = new Error('DRY_RUN_ROLLBACK');

async function spyCorrelation(tx) {
  const rows = await tx.$queryRawUnsafe(`
    with p as (
      select date::date d, "adjClose" / lag("adjClose") over (order by date) - 1 r from ohlcv_daily where ticker = 'SPY'
    )
    select corr(p.r, f."mktRf") c, count(*)::int n
    from p join factor_returns_daily f on f.region = 'US' and f.date = p.d::timestamp
    where p.r is not null and f.date >= '2010-01-01'`);
  return { corr: Number(rows[0].c), n: rows[0].n };
}

(async () => {
  const client = new PrismaClient({ datasourceUrl: process.env.DIRECT_URL || process.env.DATABASE_URL });
  try {
    await client.$transaction(async (tx) => {
      console.log(`before: SPY vs same-day Mkt-RF`, await spyCorrelation(tx));
      for (const { table, key } of TABLES) {
        const misdated = `extract(hour from t.date) in (19, 20) and extract(minute from t.date) = 0`;
        const fixed = `((t.date at time zone '${ZONE}') at time zone 'UTC')`;
        const dup = await tx.$executeRawUnsafe(`
          delete from ${table} t where ${misdated}
            and exists (select 1 from ${table} o where o."${key}" = t."${key}" and o.date = ${fixed})`);
        const moved = await tx.$executeRawUnsafe(`update ${table} t set date = ${fixed} where ${misdated}`);
        const left = await tx.$queryRawUnsafe(`select count(*)::int n from ${table} t where t.date <> date_trunc('day', t.date)`);
        console.log(`${table}: ${moved} rows moved to midnight UTC, ${dup} misdated duplicates removed, ${left[0].n} rows still off midnight`);
        if (left[0].n !== 0) throw new Error(`${table} still has rows that are not at midnight`);
      }
      const after = await spyCorrelation(tx);
      console.log(`after:  SPY vs same-day Mkt-RF`, after);
      if (!(after.corr > 0.95)) throw new Error(`repair check failed: correlation ${after.corr}`);
      if (!APPLY) throw ROLLBACK;
    }, { timeout: 300000, maxWait: 20000 });
    console.log('\nCommitted.');
  } catch (e) {
    if (e === ROLLBACK) console.log('\nDry run: rolled back. Re-run with --apply to commit.');
    else { console.error(e); process.exitCode = 1; }
  } finally {
    await client.$disconnect();
  }
})();
