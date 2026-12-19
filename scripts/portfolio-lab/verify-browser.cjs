// Renders the Portfolio Lab (and, if present, the Regime Allocation page) in headless Chrome with a
// locally minted member session, runs the analysis on a basket of tickers already stored in the
// database, and saves screenshots. Start the app first with stored prices only:
//   PORTFOLIO_LAB_OFFLINE=1 npx next dev -p 3100
//   node scripts/portfolio-lab/verify-browser.cjs [--base http://localhost:3100] [--out dir]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const puppeteer = require('puppeteer-core');
require('@next/env').loadEnvConfig(process.cwd());
const { encode } = require('next-auth/jwt');

const arg = (k, d) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : d);
const BASE = arg('--base', 'http://localhost:3100');
const OUT = arg('--out', path.join(process.cwd(), '.verify-screens'));
const STORED_BASKET = [['AAPL', 15], ['MSFT', 15], ['JPM', 15], ['META', 15], ['XOM', 10], ['JNJ', 10], ['NVDA', 10], ['EWC', 10]];

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const token = await encode({
    secret: process.env.NEXTAUTH_SECRET,
    token: { id: 'portfolio-lab-audit', email: 'audit@example.invalid', role: 'user', name: 'Lab audit' },
    maxAge: 600,
  });

  // Signed-out API calls are refused.
  for (const p of ['/api/portfolio-lab/analyze', '/api/portfolio-lab/stress']) {
    const r = await fetch(BASE + p, { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } });
    assert.equal(r.status, 401, `${p} should need a session`);
  }
  console.log('  ok  signed-out requests are refused (401)');

  const browser = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
  const errors = [];
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1400, height: 1000 });
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setCookie({ name: 'next-auth.session-token', value: token, domain: 'localhost', path: '/' });

    await page.goto(`${BASE}/dashboard/tools`, { waitUntil: 'networkidle2', timeout: 120000 });
    await page.waitForFunction(() => document.body.innerText.includes('Portfolio Lab'), { timeout: 120000 });
    const toolsText = await page.evaluate(() => document.body.innerText);
    assert.match(toolsText, /Portfolio Lab/);
    assert.match(toolsText, /Regime-Aware Optimizer/);
    assert.match(toolsText, /Stock Screen/);
    assert.ok((toolsText.match(/beta/gi) || []).length >= 2, 'both tools carry a Beta label');
    console.log('  ok  tools page lists Stock Screen, Portfolio Lab and Regime-Aware Optimizer');

    const clickText = (selector, text) => page.evaluate((s, t) => {
      const el = [...document.querySelectorAll(s)].find((b) => b.textContent.trim().includes(t));
      if (!el) throw new Error(`no ${s} containing "${t}"`);
      el.click();
    }, selector, text);
    const alertText = () => page.$eval('[role="alert"]', (el) => el.textContent).catch(() => null);
    // Picks a ticker through the search box: type, wait for the exact symbol as the top hit, press Enter.
    const pick = async (label, query, symbol) => {
      const sel = `input[role="combobox"][aria-label="${label}"]`;
      await page.click(sel, { clickCount: 3 });
      await page.keyboard.press('Backspace');
      await page.type(sel, query);
      await page.waitForFunction((sym) => {
        const first = document.querySelector('[role="option"] .font-semibold');
        return first && first.textContent.trim() === sym;
      }, { timeout: 15000 }, symbol);
      await page.keyboard.press('Enter');
      await page.waitForFunction((sym) => [...document.querySelectorAll('input[aria-label^="Weight"]')].length > 0 && document.body.innerText.includes(sym), { timeout: 5000 }, symbol);
    };

    await page.goto(`${BASE}/dashboard/tools/portfolio-lab`, { waitUntil: 'networkidle2', timeout: 120000 });
    // Replace the sample basket with tickers already stored (offline mode does not download prices).
    while (await page.$('button[aria-label^="Remove"]')) {
      await page.click('button[aria-label^="Remove"]');
      await new Promise((r) => setTimeout(r, 50));
    }
    for (const [t] of STORED_BASKET) await pick('Add a holding', t, t);
    for (let i = 0; i < STORED_BASKET.length; i += 1) {
      await page.click(`input[aria-label="Weight ${i + 1}"]`, { clickCount: 3 });
      await page.type(`input[aria-label="Weight ${i + 1}"]`, String(STORED_BASKET[i][1]));
    }
    console.log('  ok  basket built through the ticker search (logos, names, weights)');
    // Company-name and typo search.
    await page.click('input[role="combobox"][aria-label="Add a holding"]');
    await page.type('input[role="combobox"][aria-label="Add a holding"]', 'micorsoft');
    await page.waitForFunction(() => [...document.querySelectorAll('[role="option"] .font-semibold')].some((e) => e.textContent.trim() === 'MSFT'), { timeout: 15000 });
    await page.click('input[role="combobox"][aria-label="Add a holding"]', { clickCount: 3 });
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Escape');
    console.log('  ok  search finds Microsoft from a misspelt company name');
    // Every holding in the basket editor links to its stock detail.
    await page.click('button[title="Details for AAPL"]');
    await page.waitForFunction(() => /Multiples and fundamentals/i.test(document.body.innerText) && /Recent performance/i.test(document.body.innerText), { timeout: 60000 });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !/Multiples and fundamentals/i.test(document.body.innerText), { timeout: 5000 });
    console.log('  ok  basket holdings open the stock detail panel');
    // Regime ideas under the basket: "Add top 5" adds the research screen's picks, then we remove them again.
    await page.waitForFunction(() => /Ideas for the current regime/.test(document.body.innerText), { timeout: 30000 });
    const before = await page.$$eval('input[aria-label^="Weight"]', (els) => els.length);
    await clickText('button', 'Add top 5');
    await page.waitForFunction((n) => document.querySelectorAll('input[aria-label^="Weight"]').length === n + 5, { timeout: 5000 }, before);
    for (let i = 0; i < 5; i += 1) {
      const btns = await page.$$('button[aria-label^="Remove"]');
      await btns[btns.length - 1].click();
      await new Promise((r) => setTimeout(r, 60));
    }
    console.log('  ok  regime ideas suggest screen picks and add them to the basket');

    // Default window: one year.
    const startVal = await page.$eval('input[type="date"]', (el) => el.value);
    assert.ok(startVal && Date.now() - Date.parse(startVal) > 360 * 864e5 && Date.now() - Date.parse(startVal) < 370 * 864e5, `start should default to one year ago (got ${startVal})`);
    await clickText('button', 'Run analysis');
    await page.waitForFunction(() => document.body.innerText.includes('Health checks') || document.querySelector('[role="alert"]'), { timeout: 180000 });
    assert.equal(await alertText(), null, `one-year analysis error: ${await alertText()}`);
    assert.match(await page.evaluate(() => document.body.innerText), /\d{4}-\d{2}-\d{2} → \d{4}/);
    console.log(`  ok  backtest defaults to a one-year window (from ${startVal})`);
    await clickText('button', 'Full history');
    await clickText('button', 'Run analysis');
    await page.waitForFunction(() => document.body.innerText.includes('Some holdings have a much shorter history') || document.querySelector('[role="alert"]'), { timeout: 180000 });
    assert.equal(await alertText(), null, `analysis error: ${await alertText()}`);
    // META listed in 2012; the rest go back to 1999: the Lab asks what to do.
    await page.waitForFunction(() => document.body.innerText.includes('Some holdings have a much shorter history'), { timeout: 10000 });
    await page.screenshot({ path: path.join(OUT, 'lab-short-history.png'), fullPage: true });
    await clickText('button', 'Re-allocate until they start');
    await page.waitForFunction(() => document.body.innerText.includes('Extended back to'), { timeout: 180000 });
    const startChip = await page.evaluate(() => (document.body.innerText.match(/(\d{4})-\d{2}-\d{2} → \d{4}/) || [])[1]);
    assert.ok(Number(startChip) < 2005, `re-allocation should extend the start before 2005 (got ${startChip})`);
    console.log(`  ok  short-history prompt; re-allocation extends the backtest to ${startChip}`);
    await page.screenshot({ path: path.join(OUT, 'lab-overview.png'), fullPage: true });

    const expectText = { overview: /Health checks/, performance: /Calendar-year returns/, risk: /Sortino ratio/, factors: /Factor data|Factor loadings/, stress: /Global Financial Crisis/, allocation: /By currency/ };
    for (const tab of Object.keys(expectText)) {
      // Radix tabs switch on mouse-down, so use a real click rather than element.click().
      await page.click(`[role="tab"][id$="-trigger-${tab}"]`);
      await page.waitForFunction((re) => new RegExp(re).test(document.querySelector('[role="tabpanel"][data-state="active"]')?.innerText ?? ''), { timeout: 10000 }, expectText[tab].source);
      await page.screenshot({ path: path.join(OUT, `lab-${tab}.png`), fullPage: true });
    }
    console.log('  ok  analysis renders all six tabs');
    await page.click('[role="tab"][id$="-trigger-factors"]');
    const factorText = await page.evaluate(() => document.querySelector('[role="tabpanel"][data-state="active"]')?.innerText ?? '');
    if (/Factor loadings/.test(factorText)) {
      assert.match(factorText, /Tilt vs the S&P 500 \(z-score\)/);
      assert.match(factorText, /Tilt z/);
      console.log('  ok  factor tab shows loadings and tilt z-scores');
    }

    // Symbols that do not exist (pasted as a list): rows are flagged and can be replaced by searching the company name.
    await page.evaluate(() => {
      const el = document.querySelector('input[role="combobox"][aria-label="Add a holding"]');
      el.focus();
      const dt = new DataTransfer();
      dt.setData('text/plain', 'ZZQXX, ZZQXY');
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    });
    await page.waitForFunction(() => document.body.innerText.includes('ZZQXX') && document.body.innerText.includes('ZZQXY'), { timeout: 5000 });
    await clickText('button', 'Run analysis');
    await page.waitForFunction(() => document.querySelector('[role="alert"]') || document.body.innerText.includes('Health checks'), { timeout: 180000 });
    assert.match((await alertText()) ?? '', /ZZQXX/, 'unknown symbols should be reported');
    await page.waitForSelector('input[role="combobox"][aria-label="Replace ZZQXX"]', { timeout: 5000 });
    await page.screenshot({ path: path.join(OUT, 'lab-bad-ticker.png'), fullPage: true });
    await page.click('input[role="combobox"][aria-label="Replace ZZQXX"]');
    await page.type('input[role="combobox"][aria-label="Replace ZZQXX"]', 'home depot');
    await page.waitForFunction(() => document.querySelector('[role="option"] .font-semibold')?.textContent.trim() === 'HD', { timeout: 15000 });
    await page.keyboard.press('Enter');
    await page.click('button[aria-label="Remove ZZQXY"]');
    await clickText('button', 'Run analysis');
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Run analysis'), { timeout: 180000 });
    assert.equal(await alertText(), null, `rerun after replacement failed: ${await alertText()}`);
    console.log('  ok  unknown symbols flagged inline; one replaced via company search (Home Depot), one removed');

    // Compare the basket (A) with an ETF portfolio (B).
    await clickText('button[role="radio"]', 'Regime model portfolio');
    await page.waitForFunction(() => [...document.querySelectorAll('input')].some((i) => i.value.startsWith('Regime model (')), { timeout: 20000 });
    await page.waitForSelector('[aria-label="Portfolio B holdings"]');
    await clickText('button', 'Run comparison');
    await page.waitForFunction(() => document.body.innerText.includes('Holdings and trades') || document.querySelector('[role="alert"]'), { timeout: 180000 });
    assert.equal(await alertText(), null, `comparison error: ${await alertText()}`);
    const cmpText = await page.evaluate(() => document.body.innerText);
    for (const re of [/Performance and risk/, /Factor exposures/, /Crisis replays/, /Global Financial Crisis/, /Holdings and trades/, /Sharpe ratio/, /Duration|Term/]) assert.match(cmpText, re);
    assert.match(cmpText, /Both portfolios measured over the same period/);
    const pointCounts = await page.$$eval('.recharts-line-curve', (els) => els.map((e) => (e.getAttribute('d') || '').split(/[LC]/).length));
    assert.ok(pointCounts.length >= 6 && pointCounts.every((n) => n > 50), `comparison lines too short: ${pointCounts.join(',')}`);
    await page.screenshot({ path: path.join(OUT, 'lab-compare.png'), fullPage: true });
    console.log('  ok  comparison renders metrics, factor exposures (with duration and credit), crises and trades');

    // Stock detail panel: click a holding in the Lab's comparison trades table.
    await page.evaluate(() => [...document.querySelectorAll('button[title^="Details for"]')][0].click());
    await page.waitForFunction(() => /Multiples and fundamentals/i.test(document.body.innerText) && /Recent performance/i.test(document.body.innerText), { timeout: 60000 });
    await page.screenshot({ path: path.join(OUT, 'stock-detail.png') });
    await page.keyboard.press('Escape');
    console.log('  ok  stock detail panel opens from a ticker (performance, multiples, factors, news)');

    // Lab Optimizer tab: run a model on tickers and load the result as portfolio B.
    await page.click('[role="tab"][id$="-trigger-optimize"]');
    await page.waitForFunction(() => /Optimize a portfolio/i.test(document.body.innerText), { timeout: 10000 });
    // Regime-aware model with custom settings (optimizer, bands) directly in the Lab.
    await clickText('button[role="radio"]', 'Regime-aware optimizer');
    await clickText('button[role="radio"]', 'Custom settings');
    await page.waitForFunction(() => /asset-class weights/i.test(document.body.innerText), { timeout: 5000 });
    await clickText('button[role="radio"]', 'Mean-CVaR');
    for (const [label, v] of [['Equity minimum', 60], ['Equity maximum', 70], ['Fixed income minimum', 25], ['Fixed income maximum', 35], ['Alternatives maximum', 10]]) {
      await page.click(`input[aria-label="${label}"]`, { clickCount: 3 });
      await page.type(`input[aria-label="${label}"]`, String(v));
    }
    await clickText('button', 'Run model');
    await page.waitForFunction(() => /Compare with portfolio A/.test(document.body.innerText) || document.querySelector('[role="alert"]'), { timeout: 120000 });
    assert.equal(await alertText(), null, `lab custom optimizer error: ${await alertText()}`);
    assert.match(await page.evaluate(() => document.body.innerText), /Mean-CVaR/);
    console.log('  ok  Lab optimizer: regime-aware model with custom optimizer and bands');
    await clickText('button[role="radio"]', 'Inverse volatility');
    await clickText('button', 'Run model');
    await page.waitForFunction(() => /Compare with portfolio A/.test(document.body.innerText) || document.querySelector('[role="alert"]'), { timeout: 120000 });
    assert.equal(await alertText(), null, `lab optimizer error: ${await alertText()}`);
    await page.screenshot({ path: path.join(OUT, 'lab-optimizer.png'), fullPage: true });
    await clickText('button', 'Compare with portfolio A');
    await page.waitForFunction(() => /Portfolio B loaded from/.test(document.body.innerText), { timeout: 10000 });
    await page.click('[role="tab"][id$="-trigger-saved"]');
    await page.waitForFunction(() => /Saved portfolios/i.test(document.body.innerText) && (/not been created/.test(document.body.innerText) || /Nothing saved yet|Analyze/.test(document.body.innerText)), { timeout: 15000 });
    console.log('  ok  Lab optimizer tab: inverse-volatility model run and loaded as portfolio B; saved-portfolio tab renders');

    // Holdings dashboard: health preview, regime re-weighting proposal and screen ideas (nothing booked).
    await page.goto(`${BASE}/dashboard/holdings`, { waitUntil: 'networkidle2', timeout: 120000 });
    await page.waitForFunction(() => document.body.innerText.includes('Preview with a sample portfolio') || document.body.innerText.includes('Health checks'), { timeout: 60000 });
    if (await page.evaluate(() => document.body.innerText.includes('Preview with a sample portfolio'))) await clickText('button', 'Preview with a sample portfolio');
    await page.waitForFunction(() => document.body.innerText.includes('Health checks') || document.querySelector('[role="alert"]'), { timeout: 180000 });
    assert.equal(await alertText(), null, `holdings analysis error: ${await alertText()}`);
    await clickText('button', 'Update weights according to regime model');
    await page.waitForFunction(() => /how confident we are/i.test(document.body.innerText) && (/turnover/i.test(document.body.innerText) || document.querySelector('[role="alert"]')), { timeout: 180000 });
    assert.equal(await alertText(), null, `rebalance error: ${await alertText()}`);
    const hText = await page.evaluate(() => document.body.innerText);
    for (const re of [/Preview: sample portfolio, not fund holdings/i, /The optimizer for/i, /Proposed weights/i, /Ideas from the regime stock screen/i, /(Buy|Sell)/i]) assert.match(hText, re);
    await page.screenshot({ path: path.join(OUT, 'holdings-analysis.png'), fullPage: true });
    console.log('  ok  holdings page: health preview, regime explanation, proposed trades and stock-screen ideas');

    if (process.argv.includes('--regime')) {
      // Stock Screen tool: research regime preset, a classic preset, then send to the optimizer.
      await page.goto(`${BASE}/dashboard/tools/stock-screen`, { waitUntil: 'networkidle2', timeout: 120000 });
      await page.waitForFunction(() => /\d+ match/.test(document.body.innerText) && /Research regime screen/.test(document.body.innerText), { timeout: 60000 });
      await clickText('button', 'Apply');
      await page.waitForFunction(() => /How the .+ screen works/.test(document.body.innerText) && /Backtest of screen \+ regime-aware/.test(document.body.innerText), { timeout: 10000 });
      const sText = await page.evaluate(() => document.body.innerText);
      assert.match(sText, /largest S&P 500 stocks by market cap/);
      assert.match(sText, /research pick/i);
      await page.screenshot({ path: path.join(OUT, 'stock-screen-regime.png'), fullPage: true });
      await clickText('button', 'Quality at a reasonable price');
      await page.waitForFunction(() => /PEG ≤ 2/.test(document.body.innerText), { timeout: 5000 });
      const count = await page.evaluate(() => Number((document.body.innerText.match(/(\d+) match/) || [])[1]));
      assert.ok(count > 0, 'the preset should match some stocks');
      await page.screenshot({ path: path.join(OUT, 'stock-screen-preset.png'), fullPage: true });
      await clickText('button', 'Send to Regime-Aware Optimizer');
      await page.waitForFunction(() => /Loaded from the Stock Screen/.test(document.body.innerText) && Number(document.querySelector('[data-testid="optimizer-tickers"]')?.getAttribute('data-count')) > 0, { timeout: 60000 });
      console.log(`  ok  stock screen: research regime preset explained, PEG preset matched ${count}, list sent to the optimizer`);

      await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Optimize').click());
      await page.waitForFunction(() => document.body.innerText.includes('Recommended allocation') || document.querySelector('[role="alert"]'), { timeout: 120000 });
      assert.equal(await alertText(), null, `optimizer error: ${await alertText()}`);
      await page.screenshot({ path: path.join(OUT, 'regime-optimizer.png'), fullPage: true });
      console.log('  ok  optimizer tab returns an allocation for the screened stocks');

      await page.click('[role="tab"][id$="-trigger-research"]');
      await page.waitForFunction(() => /How the models tested against 80\/20/i.test(document.body.innerText) && /Choices made each January/i.test(document.body.innerText), { timeout: 30000 });
      await clickText('button[role="radio"]', 'Final test');
      await new Promise((r) => setTimeout(r, 500));
      const research = await page.evaluate(() => document.querySelector('[role="tabpanel"][data-state="active"]')?.innerText ?? '');
      for (const re of [/What goes into the model/i, /CFNAI/, /Screen \+ regime-aware/, /No regime, single model/, /Regime-aware, no screen/, /screen \+ regime-aware portfolio/i, /Crisis replays/i, /Data note/i, /Sharpe vs 80\/20/i]) assert.match(research, re);
      assert.doesNotMatch(research, /ETF regime screen \(/, 'only the four models are shown');
      const strips = await page.$$eval('span[title*="screened stocks"]', (els) => els.length);
      assert.ok(strips > 10, 'regime and optimizer strips render under the backtest chart');
      await page.screenshot({ path: path.join(OUT, 'regime-allocation.png'), fullPage: true });
      console.log('  ok  research tab: nested walk-forward results, model strips, choices by year, crisis chart');
      await page.evaluate(() => window.scrollTo(0, 0));
      await clickText('button', 'Skip to research report');
      await page.waitForFunction(() => /Research report by Matthew Braho/.test(document.body.innerText) && document.querySelector('iframe[title^="Research report"]'), { timeout: 15000 });
      console.log('  ok  "Skip to research report" opens the report tab (by Matthew Braho)');
    }
  } catch (e) {
    // Keep evidence of the failing state.
    const pages = await browser.pages();
    const last = pages[pages.length - 1];
    if (last) {
      await last.screenshot({ path: path.join(OUT, 'failure.png'), fullPage: true }).catch(() => undefined);
      const text = await last.evaluate(() => document.body.innerText).catch(() => '');
      console.error(`--- page text at failure (first 1500 chars) ---\n${text.slice(0, 1500)}`);
    }
    throw e;
  } finally {
    await browser.close();
  }
  assert.deepEqual(errors, [], `browser errors: ${errors.join(' | ')}`);
  console.log(`\nScreenshots in ${OUT}`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
