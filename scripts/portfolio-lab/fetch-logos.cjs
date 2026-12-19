// Downloads ticker logos once and serves them from the site (public/logos), so members' browsers never
// call a third-party logo service. Covers the S&P 500, the research ETFs, the proxy ETFs and the TSX
// names in the symbol index; anything else is shown as a letter badge.
//
//   npm run portfolio-lab:fetch-logos [-- --force]
//
// Source: Financial Modeling Prep's public image endpoint. Images are resized to 64 px with macOS sips.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const DIR = path.join(process.cwd(), 'public/logos');
const MANIFEST = path.join(process.cwd(), 'lib/portfolio-lab/logo-manifest.json');
const FORCE = process.argv.includes('--force');
const EXTRA = ['SPY', 'XLK', 'XLF', 'XLV', 'XLE', 'XLI', 'XLY', 'XLP', 'IWM', 'EWC', 'EWJ', 'EWG', 'EWU', 'EEM', 'TLT', 'GLD', 'IEF', 'QQQ', 'AGG', 'BND', 'VTI', 'VOO', 'EFA'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  fs.mkdirSync(DIR, { recursive: true });
  const symbols = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'reports/portfolio-lab/symbols.json'), 'utf8')).rows;
  const wanted = [...new Set([...symbols.filter((r) => r[4] || r[2] === 'TSX').map((r) => r[0]), ...EXTRA])];
  let got = 0;
  let missing = 0;
  const have = [];
  for (let i = 0; i < wanted.length; i += 1) {
    const t = wanted[i];
    const file = path.join(DIR, `${t}.png`);
    if (!FORCE && fs.existsSync(file)) {
      have.push(t);
      continue;
    }
    try {
      const res = await fetch(`https://financialmodelingprep.com/image-stock/${encodeURIComponent(t)}.png`, { headers: { 'User-Agent': 'Mozilla/5.0 (logo cache)' } });
      const type = res.headers.get('content-type') ?? '';
      if (!res.ok || !type.startsWith('image/')) {
        missing += 1;
        continue;
      }
      fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
      execFileSync('sips', ['-Z', '64', file], { stdio: 'ignore' });
      have.push(t);
      got += 1;
    } catch {
      missing += 1;
    }
    if (i % 50 === 0) console.log(`  ${i}/${wanted.length}`);
    await sleep(60);
  }
  have.sort();
  fs.writeFileSync(MANIFEST, `${JSON.stringify(have)}\n`);
  console.log(`logos: ${have.length} available (${got} downloaded now), ${missing} not found; manifest ${MANIFEST}`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
