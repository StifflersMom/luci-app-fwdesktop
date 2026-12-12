// Toolbar search: matches objects / lines, dims the rest, Esc clears.
const { chromium } = require('playwright');
const out = process.argv[2] || '.';
const BASE = process.env.BASE || 'http://127.0.0.1:8081';
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1600, height: 1000 }, colorScheme: 'dark' });
  const errs = []; p.on('pageerror', e => errs.push(String(e)));
  await p.goto(BASE + '/cgi-bin/luci/'); await p.fill('input[name=luci_password]', 'test1234'); await p.click('button.cbi-button-positive');
  await p.waitForLoadState('networkidle'); errs.length = 0;
  await p.goto(BASE + '/cgi-bin/luci/admin/network/fwdesktop'); await p.waitForSelector('.fwd-node'); await p.waitForTimeout(800);
  const state = () => p.evaluate(() => ({
    hits: [...document.querySelectorAll('.fwd-node.search-hit .fwd-title')].map(t => t.textContent),
    dim: document.querySelectorAll('.fwd-node.search-dim').length,
    lines: [...document.querySelectorAll('.fwd-edge.search-hit .fwd-badge-text')].map(t => t.textContent),
    count: document.querySelector('.fwd-search-count').textContent
  }));
  const res = {};
  for (const q of [ 'server', '10.0.2.99', '10.0.2.0/24', '147.135.176.188', '198.51.100.7', 'br-lan', '22', 'ct-test', 'zzz' ]) {
    await p.fill('.fwd-search-input', q); await p.waitForTimeout(150);
    res[q] = await state();
    if (q == '10.0.2.0/24') await p.screenshot({ path: out + '/search.png' });
  }
  await p.fill('.fwd-search-input', 'server'); await p.press('.fwd-search-input', 'Enter'); await p.waitForTimeout(300);
  await p.screenshot({ path: out + '/search-zoom.png' });
  await p.press('.fwd-search-input', 'Escape'); await p.waitForTimeout(150);
  res.afterEsc = await state();
  console.log(JSON.stringify(res, null, 1), 'errors:', JSON.stringify(errs)); await b.close();
})();
