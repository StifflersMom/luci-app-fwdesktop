// Run: node tests/routecheck.test.js — allowed connections vs. IPv4 policy routing
const fs = require('fs'), path = require('path'), assert = require('assert');
const src = fs.readFileSync(path.join(__dirname, '../luci-app-fwdesktop/htdocs/luci-static/resources/fwdesktop/model.js'), 'utf8');
const M = new Function('baseclass', src)({ extend: o => o });

/* two LANs, a tunnel and two uplinks; table "dsl" only has a default route */
const ZONE = { 'br-lan': 'lan', 'br-lab': 'lan', wg0: 'vpn', eth1: 'wan', eth2: 'wan_dsl' };
const routes = extra => M.parseIpRoutes(`default via 192.0.2.1 dev eth1 proto static src 192.0.2.2
192.168.10.0/24 dev br-lan proto kernel scope link src 192.168.10.1
192.168.20.0/24 dev br-lab proto kernel scope link src 192.168.20.1
172.20.0.0/24 dev wg0 proto static scope link
default via 198.51.100.1 dev eth2 table dsl proto static metric 10 onlink
local 192.168.10.1 dev br-lan table local proto kernel scope host src 192.168.10.1
local 172.20.0.1 dev wg0 table local proto kernel scope host src 172.20.0.1
broadcast 192.168.10.255 dev br-lan table local proto kernel scope link src 192.168.10.1
${extra || ''}`).map(r => Object.assign(r, { iface: r.dev, zone: ZONE[r.dev] || null }));

const objects = [
  { '.type': 'object', '.name': 'router', type: 'router', label: 'Router' },
  { '.type': 'object', '.name': 'net', type: 'network', label: 'Office', zone: 'lan', address: ['192.168.10.0/24', 'fd00:10::/64'] },
  { '.type': 'object', '.name': 'pc', type: 'host', label: 'PC', zone: 'lan', address: ['192.168.10.33'] },
  { '.type': 'object', '.name': 'lan', type: 'zone', label: 'LAN', zone: 'lan' },
  { '.type': 'object', '.name': 'vpn', type: 'zone', label: 'VPN', zone: 'vpn' },
  { '.type': 'object', '.name': 'big', type: 'network', label: 'All VPN', zone: 'vpn', address: ['172.16.0.0/12'] },
  { '.type': 'object', '.name': 'set', type: 'ipset', label: 'Set', zone: 'vpn', ipset: 'x' },
  { '.type': 'object', '.name': 'inet', type: 'zone', label: 'Internet', zone: 'wan' },
  { '.type': 'object', '.name': 'site', type: 'host', label: 'Site', zone: 'wan', address: ['203.0.113.5'] },
];
const conn = (a, b, o) => Object.assign({ '.type': 'connection', '.name': 'c', src: a, dest: b, service: ['b_any'], action: 'ACCEPT' }, o);
const run = (c, rules, o) => M.checkRouting(M.fromSections(objects.concat(c)),
  Object.assign({ rules: rules, routes: routes(), uplinks: ['wan', 'wan_dsl'] }, o));
const DSL = { priority: '2000', src: '192.168.10.0/24', lookup: 'dsl' };
const EXC = { priority: '400', src: '192.168.10.0/24', dest: '192.168.20.0/24', lookup: 'main' };
const none = (r, m) => assert.deepStrictEqual(r, [], m);

/* the reported case: source rule catches traffic to the tunnel */
{
  const r = run([ conn('net', 'vpn', { bidir: '1' }) ], [ DSL, EXC ]);
  assert.strictEqual(r.length, 1);
  assert.strictEqual(r[0].src, '192.168.10.0/24'); assert.strictEqual(r[0].dest, '172.20.0.0/24');
  assert.strictEqual(r[0].got, 'wan_dsl'); assert.strictEqual(r[0].want, 'vpn');
  assert.strictEqual(r[0].rule.priority, 2000); assert.strictEqual(r[0].reply, false); assert.strictEqual(r[0].whole, true);
  assert.deepStrictEqual(r[0].fix, { priority: '400', src: '192.168.10.0/24', dest: '172.20.0.0/24', lookup: 'main' });
  none(run([ conn('net', 'vpn', { bidir: '1' }) ], [ DSL, EXC, r[0].fix ]), 'fix clears it');
  // no exceptions yet: right before the culprit
  assert.strictEqual(run([ conn('net', 'vpn') ], [ DSL ])[0].fix.priority, '1999');
}

/* order and fall through */
none(run([ conn('net', 'vpn') ], []), 'no rules');
none(run([ conn('net', 'vpn') ], [ Object.assign({ disabled: '1' }, DSL) ]), 'disabled rule');
none(run([ conn('net', 'vpn') ], [ { priority: '2000', src: '192.168.10.0/24', lookup: 'main' }, DSL ]), 'same priority: first one wins');
assert.strictEqual(run([ conn('net', 'vpn') ], [ DSL, { priority: '2000', src: '192.168.10.0/24', lookup: 'main' } ]).length, 1);
none(run([ conn('net', 'vpn') ], [ DSL ], { routes: routes().filter(r => r.table != 'dsl') }), 'empty table falls through');
none(run([ conn('net', 'vpn') ], [ { priority: '10', src: '192.168.10.0/24', lookup: 'main', suppress_prefixlength: '0' }, DSL ]), 'main without default first');
none(run([ conn('net', 'vpn') ], [ DSL ], { routes: routes('throw 172.20.0.0/24 table dsl') }), 'throw route');
none(run([ conn('net', 'vpn') ], [ { priority: '5', goto: '32766' }, DSL ]), 'goto skips');
assert.strictEqual(run([ conn('net', 'vpn') ], [ { src: '192.168.10.0/24', lookup: 'dsl' } ])[0].fix, null, 'automatic priority 1: nothing fits before it');
none(run([ conn('net', 'vpn') ], [ { priority: '5', src: '192.168.20.0/24', invert: '1', lookup: 'main' }, DSL ]), 'inverted match');

/* choosing between uplinks is no mistake */
none(run([ conn('net', 'inet', { nat: 'masq' }), ], [ DSL ]), 'internet via another uplink');
none(run([ conn('net', 'site') ], [ DSL ]), 'internet host via another uplink');
none(run([ conn('inet', 'net') ], [ DSL ]), 'from the internet');

/* not allowed, disabled, router, sets, IPv6 */
none(run([ conn('net', 'vpn', { action: 'DROP' }) ], [ DSL ]));
none(run([ conn('net', 'vpn', { enabled: '0' }) ], [ DSL ]));
none(run([ conn('net', 'router') ], [ DSL ]));
none(run([ conn('net', 'set') ], [ DSL ]));
none(run([ conn('net', 'vpn', { family: 'ipv6' }) ], [ DSL ]));

/* nothing known about the target, or live routes not readable */
none(run([ conn('net', 'vpn') ], [ DSL ], { routes: routes().filter(r => r.dev != 'wg0') }));
none(run([ conn('net', 'vpn') ], [ DSL ], { routes: [] }));

/* replies are routed by the answering host's address */
{
  const r = run([ conn('vpn', 'net') ], [ DSL ]);
  assert.strictEqual(r.length, 1); assert.strictEqual(r[0].reply, true); assert.strictEqual(r[0].want, 'vpn');
}

/* zone as source: only the affected network; explicit wide target: only the routed part */
{
  const r = run([ conn('lan', 'big') ], [ DSL ]);
  assert.deepStrictEqual(r.map(x => [ x.src, x.dest ]), [ [ '192.168.10.0/24', '172.20.0.0/24' ] ]);
}

/* one host has its own rule */
{
  const own = { priority: '1000', src: '192.168.10.33/32', lookup: 'main' };
  none(run([ conn('pc', 'vpn') ], [ DSL, own ]));
  const r = run([ conn('net', 'vpn') ], [ DSL, own ]);
  assert.strictEqual(r[0].whole, false); assert.ok(r[0].fix);
  const only = run([ conn('net', 'vpn') ], [ { priority: '1000', src: '192.168.10.33/32', lookup: 'dsl' } ]);
  assert.strictEqual(only[0].example[0], '192.168.10.33');
}

/* rules that hit only some traffic neither blame ... nor get ignored when they help */
none(run([ conn('net', 'vpn') ], [ Object.assign({ mark: '0x1' }, DSL) ]), 'marked traffic only');
none(run([ conn('net', 'vpn') ], [ Object.assign({ ipproto: 'tcp', dport: '443' }, DSL) ]), 'one port only');
none(run([ conn('net', 'vpn') ], [ DSL, { priority: '9', mark: '0x1', lookup: 'main' } ]), 'marks may handle it');
none(run([ conn('net', 'vpn') ], [ DSL ], { foreignRules: M.parseIpRules('100:\tfrom all fwmark 0x1/0xff lookup main') }), 'other program handles it');
none(run([ conn('net', 'vpn') ], [], { foreignRules: M.parseIpRules('100:\tfrom 192.168.10.0/24 lookup dsl') }), 'foreign rule not blamed');
none(run([ conn('net', 'vpn') ], [ { priority: '9', src: '192.168.10.0/24', out: 'eth2', lookup: 'dsl' } ]), 'oif never matches forwarded traffic');
none(run([ conn('net', 'vpn') ], [ { priority: '9', in: 'br-lab', lookup: 'dsl' } ]), 'other incoming interface');
assert.strictEqual(run([ conn('net', 'vpn') ], [ { priority: '9', in: 'br-lan', lookup: 'dsl' } ]).length, 1);
none(run([ conn('net', 'vpn') ], [ { priority: '9', src: '192.168.10.0/24', dest: '172.20.0.0/24', action: 'blackhole' } ]), 'blocked on purpose');

/* parsers: busybox output, multipath, host routes */
{
  const r = M.parseIpRoutes('default via 10.0.2.2 dev eth1  src 10.0.2.15 \nlocal 127.0.0.0/8 dev lo table local scope host  src 127.0.0.1 \n' +
    'default table x proto static \n\tnexthop via 1.1.1.1 dev a weight 1 \n\tnexthop via 1.1.1.2 dev b weight 1 \nunreachable 10.0.0.0/8 table x');
  assert.deepStrictEqual(r.map(x => [ x.table, x.type, x.target, x.dev ]), [ [ 'main', 'unicast', 'default', 'eth1' ], [ 'local', 'local', '127.0.0.0/8', 'lo' ],
    [ 'x', 'unicast', 'default', 'a' ], [ 'x', 'unicast', 'default', 'b' ], [ 'x', 'unreachable', '10.0.0.0/8', '' ] ]);
  assert.deepStrictEqual(M.parseIpRules('0:\tfrom all lookup local \n400:\tfrom 10.0.0.1 to 10.1.0.0/16 lookup main'),
    [ { priority: '0', lookup: 'local' }, { priority: '400', src: '10.0.0.1', dest: '10.1.0.0/16', lookup: 'main' } ]);
}
console.log('ALL OK');
