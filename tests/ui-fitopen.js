// "Fit to view on open" setting: desktop is fitted after load even when the
// stylesheet arrives late; when switched off it opens unfitted.
const { chromium } = require('playwright');
const out = process.argv[2] || '.';
const BASE = process.env.BASE || 'http://127.0.0.1:8081';
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 2560, height: 1300 }, colorScheme: 'dark' });
  const errs = []; p.on('pageerror', e => errs.push(String(e)));
  // delay the stylesheet like a slow router does
  await p.route(/desktop\.css/, async r => { await new Promise(x => setTimeout(x, 1500)); r.continue(); });
  await p.goto(BASE + '/cgi-bin/luci/'); await p.fill('input[name=luci_password]', 'test1234'); await p.click('button.cbi-button-positive');
  await p.waitForLoadState('networkidle');
  const open = async () => {
    await p.goto(BASE + '/cgi-bin/luci/admin/network/fwdesktop'); await p.waitForSelector('.fwd-node'); await p.waitForTimeout(2500);
    return p.evaluate(() => {
      const s = document.querySelector('.fwd-canvas').getBoundingClientRect();
      const rs = [...document.querySelectorAll('.fwd-node')].map(e => e.getBoundingClientRect());
      const x0 = Math.min(...rs.map(r => r.left)), x1 = Math.max(...rs.map(r => r.right)), y0 = Math.min(...rs.map(r => r.top)), y1 = Math.max(...rs.map(r => r.bottom));
      const n = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
      return { svgW: Math.round(s.width), svgH: Math.round(s.height), cx: Math.round(n.x + n.width / 2 - s.x), cy: Math.round(n.y + n.height / 2 - s.y),
        contentW: Math.round(n.width), contentH: Math.round(n.height), transform: document.querySelector('.fwd-canvas g[transform]').getAttribute('transform') };
    });
  };
  const on = await open();
  await p.screenshot({ path: out + '/fitopen-on.png' });
  const setFit = async v => {
    await p.click('.cbi-tabmenu a:has-text("Settings")');
    const cb = p.locator('label:has-text("Fit to view on open") input');
    if (await cb.isChecked() != v) await cb.click();
    await p.click('button.cbi-button-save'); await p.waitForTimeout(1500);
  };
  await setFit(false);
  const off = await open();
  await setFit(true);
  const back = await open();
  const fitted = r => Math.abs(r.cx - r.svgW / 2) < 60 && Math.abs(r.cy - r.svgH / 2) < 80 && (r.contentW > r.svgW * 0.5 || r.contentH > r.svgH * 0.5);
  console.log(JSON.stringify({ on, off, back }));
  console.log('on fitted:', fitted(on), 'off fitted:', fitted(off), 'back fitted:', fitted(back), 'errors:', JSON.stringify(errs));
  await b.close();
})();
