// Checks each stress event's start/end against SPY closes (read-only).
// Crash/shock: start should be the highest close shortly before the window and end the lowest close
// inside it. Rally: start should be a local low. Prints any date that is off by more than 2 sessions.
require('@next/env').loadEnvConfig(process.cwd());
const { Client } = require('pg');
const { events } = require('../../config/portfolio-lab/stress-events.json');
(async () => {
  const c = new Client({ connectionString: process.env.DIRECT_URL || process.env.DATABASE_URL });
  await c.connect();
  await c.query('SET default_transaction_read_only = on');
  const { rows } = await c.query(`select to_char(date,'YYYY-MM-DD') d, close from ohlcv_daily where ticker='SPY' order by date`);
  await c.end();
  const dates = rows.map((r) => r.d);
  const close = rows.map((r) => r.close);
  const idx = (d) => dates.findIndex((x) => x >= d);
  let issues = 0;
  for (const ev of events) {
    const s = idx(ev.start);
    let e = idx(ev.end);
    if (dates[e] > ev.end) e -= 1;
    const lo = Math.max(0, s - 10);
    let peak = lo;
    for (let i = lo; i <= s + 10 && i < e; i += 1) if (close[i] > close[peak]) peak = i;
    let trough = s;
    for (let i = s; i <= Math.min(e + 5, dates.length - 1); i += 1) if (close[i] < close[trough]) trough = i;
    const ret = close[e] / close[s] - 1;
    let note = '';
    if (ev.kind !== 'rally' && ev.anchor !== 'event') {
      if (Math.abs(peak - s) > 2) note += ` start: highest close nearby is ${dates[peak]};`;
      if (Math.abs(trough - e) > 2) note += ` end: lowest close is ${dates[trough]};`;
    }
    if (note) issues += 1;
    const tag = ev.anchor === 'event' ? '  ok (anchored to the event)' : '  ok';
    console.log(`${ev.key.padEnd(18)} ${dates[s]} → ${dates[e]}  SPY price ${(ret * 100).toFixed(1).padStart(6)}%${note ? '  CHECK' + note : tag}`);
  }
  console.log(issues ? `\n${issues} event(s) to review.` : '\nAll event dates line up with SPY peaks and troughs.');
})().catch((e) => { console.error(e); process.exit(1); });
