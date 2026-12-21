// Allowed connection whose traffic a routing rule sends to another zone: warning on the Connections tab,
// add the suggested rule, warning gone, kernel routes correctly after apply. Restores the VM's configuration.
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const path = require('path');
const out = process.argv[2] || '.';
const BASE = process.env.BASE || 'http://127.0.0.1:8081';
const ssh = cmd => execFileSync('ssh', ['-i', path.join(__dirname, '../testvm/ssh_key'), '-p', '2223', '-o', 'StrictHostKeyChecking=no',
  '-o', 'UserKnownHostsFile=/dev/null', '-o', 'LogLevel=error', 'root@127.0.0.1', cmd + '; true']).toString().trim();
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const wait = s => execFileSync('sleep', [String(s)]);
(async () => {
  ssh('mkdir -p /tmp/rc && cp /etc/config/network /etc/config/firewall /etc/config/fwdesktop /tmp/rc/');
  let b;
  try {
    ssh(`uci batch <<'E'
set network.dlab=device
set network.dlab.name='br-rclab'
set network.dlab.type='bridge'
set network.dlab.bridge_empty='1'
set network.rclab=interface
set network.rclab.device='br-rclab'
set network.rclab.proto='static'
set network.rclab.ipaddr='192.168.10.1/24'
set network.dvpn=device
set network.dvpn.name='br-rcvpn'
set network.dvpn.type='bridge'
set network.dvpn.bridge_empty='1'
set network.rcvpn=interface
set network.rcvpn.device='br-rcvpn'
set network.rcvpn.proto='static'
set network.rcvpn.ipaddr='172.20.0.1/24'
set network.rcroute=route
set network.rcroute.interface='wan'
set network.rcroute.target='0.0.0.0/0'
set network.rcroute.gateway='10.0.2.2'
set network.rcroute.table='100'
set network.rcrule=rule
set network.rcrule.priority='2000'
set network.rcrule.src='192.168.10.0/24'
set network.rcrule.lookup='100'
set firewall.rclab=zone
set firewall.rclab.name='rclab'
set firewall.rclab.network='rclab'
set firewall.rclab.input='ACCEPT'
set firewall.rclab.output='ACCEPT'
set firewall.rclab.forward='REJECT'
set firewall.rcvpn=zone
set firewall.rcvpn.name='rcvpn'
set firewall.rcvpn.network='rcvpn'
set firewall.rcvpn.input='ACCEPT'
set firewall.rcvpn.output='ACCEPT'
set firewall.rcvpn.forward='REJECT'
set fwdesktop.rcnet=object
set fwdesktop.rcnet.type='network'
set fwdesktop.rcnet.label='Office'
set fwdesktop.rcnet.zone='rclab'
set fwdesktop.rcnet.address='192.168.10.0/24'
set fwdesktop.rczvpn=object
set fwdesktop.rczvpn.type='zone'
set fwdesktop.rczvpn.label='Tunnel'
set fwdesktop.rczvpn.zone='rcvpn'
set fwdesktop.rcc1=connection
set fwdesktop.rcc1.src='rcnet'
set fwdesktop.rcc1.dest='rczvpn'
set fwdesktop.rcc1.service='b_any'
set fwdesktop.rcc1.bidir='1'
set fwdesktop.rcc1.action='ACCEPT'
set fwdesktop.rcc2=connection
set fwdesktop.rcc2.src='rcnet'
set fwdesktop.rcc2.dest='zone_wan'
set fwdesktop.rcc2.service='b_any'
set fwdesktop.rcc2.action='ACCEPT'
E
uci commit; /etc/init.d/network reload; sleep 8; /etc/init.d/firewall reload`);
    wait(5);
    const get = () => ssh('ip -4 rule show; ip -4 route get 172.20.0.9 from 192.168.10.50 iif br-rclab 2>&1');
    console.log(get());

    b = await chromium.launch();
    const p = await b.newPage({ viewport: { width: 1600, height: 1000 } });
    const errs = []; p.on('pageerror', e => errs.push(String(e)));
    await p.goto(BASE + '/cgi-bin/luci/'); await p.fill('input[name=luci_password]', 'test1234'); await p.click('button.cbi-button-positive');
    await p.waitForLoadState('networkidle'); errs.length = 0;
    const open = async () => { await p.goto(BASE + '/cgi-bin/luci/admin/network/fwdesktop'); await p.waitForSelector('.fwd-node'); await p.waitForTimeout(400); await p.click('li[data-tab="connections"] a'); await p.waitForTimeout(200); };
    const warn = () => p.locator('div[data-tab="connections"] .fwd-problem', { hasText: 'Routing:' });

    await open();
    ok(await warn().count() == 1, 'one warning, none for the internet connection');
    const text = await warn().first().innerText(); console.log(text);
    ok(/192\.168\.10\.0\/24 to 172\.20\.0\.0\/24 leaves through zone "wan" instead of "rcvpn"/.test(text), 'names networks and zones');
    await p.screenshot({ path: path.join(out, 'routecheck-tab.png'), fullPage: true });
    await p.click('button:has-text("Add routing rule…")'); await p.waitForSelector('.modal table');
    await p.screenshot({ path: path.join(out, 'routecheck-dialog.png') });
    await p.click('.modal button:text-is("Add")'); await p.waitForTimeout(1500);
    ok(await warn().count() == 0, 'warning gone after adding the rule');
    await p.click('.cbi-page-actions .cbi-button-apply'); await p.waitForTimeout(15000);
    const after = get(); console.log(after);
    ok(/1999:\s+from 192\.168\.10\.0\/24 to 172\.20\.0\.0\/24 lookup main/.test(after), 'rule active in the kernel');
    await open();
    ok(await warn().count() == 0, 'still no warning after reload');
    // removing the rule on the Routing tab brings the warning back at once
    await p.click('li[data-tab="routing"] a');
    await p.locator('div[data-tab="routing"] tr', { hasText: '172.20.0.0/24' }).locator('button:has-text("Delete")').click(); await p.waitForTimeout(1000);
    await p.click('li[data-tab="connections"] a');
    ok(await warn().count() == 1, 'warning back after deleting the rule');
    ok(!errs.length, 'no page errors ' + JSON.stringify(errs));
  } finally {
    if (b) await b.close();
    ssh('cp /tmp/rc/* /etc/config/; rm -rf /tmp/rc /tmp/.uci/* /var/run/rpcd/uci-*/*; /etc/init.d/network reload; sleep 5; /etc/init.d/firewall reload');
  }
})();
