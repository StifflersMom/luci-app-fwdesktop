// Firewall general settings (fw4 defaults section) in the Settings tab:
// change policies/flags/offloading, Save & Apply, check uci + nft, restore.
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const path = require('path');
const out = process.argv[2] || '.';
const BASE = process.env.BASE || 'http://127.0.0.1:8081';
const sshArgs = ['-i', path.join(__dirname, '../testvm/ssh_key'), '-p', '2223', '-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null', '-o', 'LogLevel=error', 'root@127.0.0.1'];
const ssh = cmd => execFileSync('ssh', sshArgs.concat([cmd])).toString().trim();
(async () => {
  const orig = ssh('uci show firewall.@defaults[0]');
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 1400 } });
  const errs = []; p.on('pageerror', e => errs.push(String(e)));
  await p.goto(BASE + '/cgi-bin/luci/'); await p.fill('input[name=luci_password]', 'test1234'); await p.click('button.cbi-button-positive');
  await p.waitForLoadState('networkidle'); errs.length = 0;
  const open = async () => {
    await p.goto(BASE + '/cgi-bin/luci/admin/network/fwdesktop'); await p.waitForSelector('.fwd-node'); await p.waitForTimeout(500);
    await p.click('li[data-tab="settings"] a'); await p.waitForTimeout(300);
  };
  const row = n => p.locator(`.fwd-row[data-name="${n}"]`);
  const apply = async () => { await p.click('.cbi-page-actions .cbi-button-apply'); await p.waitForTimeout(12000); };

  await open();
  console.log('offload choices:', JSON.stringify(await row('offloading').locator('select option').allTextContents()));
  console.log('synflood shown:', await row('synflood_protect').locator('input[type=checkbox]').isChecked(),
    '| forward shown:', await row('forward').locator('select').inputValue());
  await row('drop_invalid').locator('input[type=checkbox]').check(); await p.waitForTimeout(400);
  await row('synflood_protect').locator('input[type=checkbox]').uncheck(); await p.waitForTimeout(400);
  await row('forward').locator('select').selectOption('DROP'); await p.waitForTimeout(400);
  await row('offloading').locator('select').selectOption('1'); await p.waitForTimeout(400);
  await p.click('.fwd-details summary');
  await row('tcp_reject_code').locator('select').selectOption('admin-prohibited'); await p.waitForTimeout(400);
  await row('synflood_burst').locator('input').fill('80'); await row('synflood_burst').locator('input').blur(); await p.waitForTimeout(400);
  await row('auto_helper').locator('input[type=checkbox]').uncheck(); await p.waitForTimeout(400);
  await row('synflood_rate').locator('input').fill('10/xyz'); await row('synflood_rate').locator('input').blur(); await p.waitForTimeout(800);
  await p.screenshot({ path: path.join(out, 'fwdefaults.png'), fullPage: true });
  await apply();
  console.log('uci:', ssh('uci show firewall.@defaults[0] | cut -d. -f3- | tr "\\n" " "'));
  console.log('nft forward:', ssh("nft list chain inet fw4 forward | grep -o 'policy [a-z]*'"),
    '| flowtable:', ssh("nft list flowtables 2>/dev/null | grep -c flowtable; true"),
    '| invalid:', ssh("nft list ruleset | grep -c 'invalid : drop'; true"),
    '| reject:', ssh("nft list chain inet fw4 handle_reject | grep -o 'reject with [a-z ]*'| tr '\\n' ,"));
  console.log('fw4 warnings:', JSON.stringify(ssh('fw4 check 2>&1 | grep -i warn; true')), '| pending:', ssh('uci changes | wc -l'));

  // reopen: values shown from config, then restore via UI
  await open();
  console.log('reloaded: drop_invalid', await row('drop_invalid').locator('input[type=checkbox]').isChecked(),
    '| offload', await row('offloading').locator('select').inputValue(), '| forward', await row('forward').locator('select').inputValue());
  await row('drop_invalid').locator('input[type=checkbox]').uncheck(); await p.waitForTimeout(400);
  await row('synflood_protect').locator('input[type=checkbox]').check(); await p.waitForTimeout(400);
  await row('forward').locator('select').selectOption('REJECT'); await p.waitForTimeout(400);
  await row('offloading').locator('select').selectOption('0'); await p.waitForTimeout(400);
  await p.click('.fwd-details summary');
  await row('tcp_reject_code').locator('select').selectOption('tcp-reset'); await p.waitForTimeout(400);
  await row('synflood_burst').locator('input').fill(''); await row('synflood_burst').locator('input').blur(); await p.waitForTimeout(400);
  await row('auto_helper').locator('input[type=checkbox]').check(); await p.waitForTimeout(800);
  await apply();
  console.log('restored uci:', ssh('uci show firewall.@defaults[0] | cut -d. -f3- | tr "\\n" " "'));
  console.log('orig was:   ', orig.split('\n').map(l => l.split('.').slice(2).join('.')).join(' '));
  console.log('errors:', JSON.stringify(errs)); await b.close();
})();
