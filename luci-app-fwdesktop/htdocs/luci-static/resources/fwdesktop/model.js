'use strict';
'require baseclass';

/*
 * Object model and fw4 rule generator for the firewall desktop.
 *
 * This module is pure logic: it knows nothing about the DOM and only uses
 * plain objects, so it can be unit tested outside of LuCI.
 *
 * Model layout (stored in /etc/config/fwdesktop):
 *
 *   config object '<id>'
 *       option type    'router' | 'zone' | 'host' | 'network' | 'group' | 'ipset'
 *       option ipset   'blocklist'        (ipset: name of a fw4 "config ipset")
 *       option label   'NAS'
 *       option zone    'lan'              (not for router / group)
 *       list   address '192.168.1.10'     (host / network)
 *       list   member  '<object id>'      (group)
 *       option x / option y               (desktop position)
 *       option color   '#3a7bd5'          (optional symbol colour; UI-only options live here,
 *                                          never in /etc/config/firewall)
 *
 *   config service '<id>'
 *       option label   'Plex'
 *       option proto   'tcp' | 'udp' | 'tcpudp' | 'icmp' | 'any' | 'group' | <other protocol name, e.g. esp>
 *       list   port    '32400'            (tcp / udp / tcpudp)
 *       list   icmp_type 'echo-request'   (icmp)
 *       list   member  '<service id>'     (group)
 *
 *   config connection '<id>'
 *       option src     '<object id>'
 *       option dest    '<object id>'
 *       list   service '<service id>'
 *       option bidir   '1'               (same services also from dest to src)
 *       option action  'ACCEPT' | 'REJECT' | 'DROP'
 *       option nat     'none' | 'masq' | 'nosnat' | 'dnat'
 *                                          (nosnat: "prevent source rewrite", an fw4
 *                                          nat rule with target ACCEPT that exempts the
 *                                          traffic from the zone's masquerading)
 *       option ext_port '8080'            (dnat: public port)
 *       option family  'ipv4' | 'ipv6'  (optional, both if unset)
 *       list   fwopt   'limit=10/sec'    (extra fw4 options passed through)
 *       option log     '0' | '1'
 *       option enabled '0' | '1'
 *       option label / option comment
 *
 * A connection is one rule between two objects: its services, one
 * direction (or both with bidir) and its action. All connections between
 * the same two objects form the rule list of one line on the desktop.
 * NAT and port forwarding of a bidirectional rule apply to src -> dest.
 *
 * Generated firewall sections are named "fwd_<connection id>_<r|d|n><n>" so they
 * can be told apart from hand written ones and replaced as a whole.
 */

const SECTION_PREFIX = 'fwd_';

const BUILTIN_SERVICES = [
	{ id: 'b_any',      label: 'Any',          proto: 'any' },
	{ id: 'b_ping',     label: 'Ping',         proto: 'icmp', icmp_type: [ 'echo-request' ] },
	{ id: 'b_icmp',     label: 'ICMP (all)',   proto: 'icmp' },
	{ id: 'b_http',     label: 'HTTP',         proto: 'tcp',    port: [ '80' ] },
	{ id: 'b_https',    label: 'HTTPS',        proto: 'tcp',    port: [ '443' ] },
	{ id: 'b_http3',    label: 'HTTP/3 (QUIC)',proto: 'udp',    port: [ '443' ] },
	{ id: 'b_dns',      label: 'DNS',          proto: 'tcpudp', port: [ '53' ] },
	{ id: 'b_dot',      label: 'DNS over TLS', proto: 'tcp',    port: [ '853' ] },
	{ id: 'b_ntp',      label: 'NTP',          proto: 'udp',    port: [ '123' ] },
	{ id: 'b_dhcp',     label: 'DHCP',         proto: 'udp',    port: [ '67-68' ] },
	{ id: 'b_ssh',      label: 'SSH',          proto: 'tcp',    port: [ '22' ] },
	{ id: 'b_telnet',   label: 'Telnet',       proto: 'tcp',    port: [ '23' ] },
	{ id: 'b_ftp',      label: 'FTP',          proto: 'tcp',    port: [ '21' ] },
	{ id: 'b_smtp',     label: 'SMTP',         proto: 'tcp',    port: [ '25' ] },
	{ id: 'b_smtps',    label: 'SMTP submission', proto: 'tcp', port: [ '465', '587' ] },
	{ id: 'b_imaps',    label: 'IMAPS',        proto: 'tcp',    port: [ '993' ] },
	{ id: 'b_pop3s',    label: 'POP3S',        proto: 'tcp',    port: [ '995' ] },
	{ id: 'b_smb',      label: 'SMB / CIFS',   proto: 'tcp',    port: [ '445' ] },
	{ id: 'b_nfs',      label: 'NFS',          proto: 'tcpudp', port: [ '111', '2049' ] },
	{ id: 'b_rdp',      label: 'RDP',          proto: 'tcpudp', port: [ '3389' ] },
	{ id: 'b_vnc',      label: 'VNC',          proto: 'tcp',    port: [ '5900' ] },
	{ id: 'b_snmp',     label: 'SNMP',         proto: 'udp',    port: [ '161-162' ] },
	{ id: 'b_syslog',   label: 'Syslog',       proto: 'udp',    port: [ '514' ] },
	{ id: 'b_ldap',     label: 'LDAP / LDAPS', proto: 'tcp',    port: [ '389', '636' ] },
	{ id: 'b_mysql',    label: 'MySQL',        proto: 'tcp',    port: [ '3306' ] },
	{ id: 'b_pgsql',    label: 'PostgreSQL',   proto: 'tcp',    port: [ '5432' ] },
	{ id: 'b_sip',      label: 'SIP',          proto: 'tcpudp', port: [ '5060' ] },
	{ id: 'b_rtp',      label: 'RTP (10000-20000)', proto: 'udp', port: [ '10000-20000' ] },
	{ id: 'b_wireguard',label: 'WireGuard',    proto: 'udp',    port: [ '51820' ] },
	{ id: 'b_openvpn',  label: 'OpenVPN',      proto: 'udp',    port: [ '1194' ] },
	{ id: 'b_ipsec',    label: 'IPsec (IKE/NAT-T)', proto: 'udp', port: [ '500', '4500' ] },
	{ id: 'b_mqtt',     label: 'MQTT',         proto: 'tcp',    port: [ '1883', '8883' ] },
	{ id: 'b_rtmp',     label: 'RTMP',         proto: 'tcp',    port: [ '1935' ] },
	{ id: 'b_icecast',  label: 'Icecast',      proto: 'tcp',    port: [ '8000' ] },
	{ id: 'b_srt',      label: 'SRT',          proto: 'udp',    port: [ '9000' ] },
	{ id: 'b_web_alt',  label: 'HTTP alt (8080)', proto: 'tcp', port: [ '8080' ] }
].map(s => Object.assign({ builtin: true }, s));

/* fw4 options that may be passed through unchanged on generated sections */
const PASSTHROUGH_OPTS = [
	'limit', 'limit_burst', 'start_date', 'stop_date', 'start_time', 'stop_time',
	'weekdays', 'utc_time', 'src_port', 'src_mac', 'counter',
	'reflection', 'reflection_src', 'reflection_zone'
];

const OBJECT_TYPES = [ 'router', 'zone', 'host', 'network', 'group', 'ipset' ];
const ACTIONS = [ 'ACCEPT', 'REJECT', 'DROP' ];

function toList(v) {
	if (v == null || v === '')
		return [];
	return Array.isArray(v) ? v.filter(x => x != null && x !== '') : String(v).split(/\s+/).filter(Boolean);
}

function trunc(s, n) {
	s = String(s || '');
	return s.length > n ? s.substring(0, n - 1) + '…' : s;
}

function uniq(list) {
	return list.filter((v, i) => list.indexOf(v) == i);
}

function randomId(prefix, taken) {
	for (;;) {
		let id = prefix;
		for (let i = 0; i < 6; i++)
			id += 'abcdefghijklmnopqrstuvwxyz0123456789'.charAt(Math.floor(Math.random() * 36));
		if (!taken || !taken[id])
			return id;
	}
}

/* --- model (de)serialisation ------------------------------------------ */

/**
 * Build a model from the list of fwdesktop uci sections
 * (as returned by uci.sections('fwdesktop')).
 */
function fromSections(sections) {
	const model = { objects: {}, services: {}, connections: {}, order: [] };

	for (const s of sections || []) {
		const id = s['.name'];

		switch (s['.type']) {
		case 'object':
			model.objects[id] = {
				id: id,
				type: OBJECT_TYPES.includes(s.type) ? s.type : 'host',
				label: s.label || id,
				zone: s.zone || null,
				address: toList(s.address),
				member: toList(s.member),
				ipset: s.ipset || '',
				color: /^#[0-9a-fA-F]{6}$/.test(s.color || '') ? s.color.toLowerCase() : '',
				x: +s.x || 0,
				y: +s.y || 0,
				comment: s.comment || ''
			};
			break;

		case 'service':
			model.services[id] = {
				id: id,
				label: s.label || id,
				proto: s.proto || 'tcp',
				port: toList(s.port),
				icmp_type: toList(s.icmp_type),
				member: toList(s.member)
			};
			break;

		case 'connection':
			model.connections[id] = {
				id: id,
				src: s.src,
				dest: s.dest,
				service: toList(s.service),
				bidir: s.bidir == '1',
				action: ACTIONS.includes(s.action) ? s.action : 'ACCEPT',
				nat: [ 'masq', 'nosnat', 'dnat' ].includes(s.nat) ? s.nat : 'none',
				ext_port: s.ext_port || '',
				family: [ 'ipv4', 'ipv6' ].includes(s.family) ? s.family : '',
				fwopt: toList(s.fwopt),
				log: s.log == '1',
				enabled: s.enabled != '0',
				label: s.label || '',
				comment: s.comment || ''
			};
			model.order.push(id);

			/* early test builds stored other services for the way back: own rule for them */
			const rev = toList(s.service_rev);
			if (s.bidir == '1' && rev.length && rev.slice().sort().join(' ') != toList(s.service).slice().sort().join(' ')) {
				const c = model.connections[id];
				c.bidir = false;
				const rid = randomId('c', model.connections);
				model.connections[rid] = Object.assign({}, c, {
					id: rid, src: c.dest, dest: c.src, service: rev, nat: 'none', ext_port: '', fwopt: c.fwopt.slice(), label: ''
				});
				model.order.push(rid);
			}
			break;
		}
	}

	return model;
}

function compact(o) {
	const r = {};
	for (const k in o) {
		const v = o[k];
		if (v == null || v === '' || (Array.isArray(v) && !v.length))
			continue;
		r[k] = Array.isArray(v) ? v.slice() : String(v);
	}
	return r;
}

/**
 * Turn a model back into a list of desired uci sections:
 *   [ { '.type': ..., '.name': ..., option: value, ... }, ... ]
 */
function toSections(model) {
	const out = [];

	for (const id in model.objects) {
		const o = model.objects[id];
		out.push(Object.assign({ '.type': 'object', '.name': id }, compact({
			type: o.type,
			label: o.label,
			zone: (o.type == 'router' || o.type == 'group') ? null : o.zone,
			address: (o.type == 'host' || o.type == 'network') ? o.address : null,
			member: o.type == 'group' ? o.member : null,
			ipset: o.type == 'ipset' ? o.ipset : null,
			color: o.color || null,
			x: Math.round(o.x),
			y: Math.round(o.y),
			comment: o.comment
		})));
	}

	for (const id in model.services) {
		const s = model.services[id];
		out.push(Object.assign({ '.type': 'service', '.name': id }, compact({
			label: s.label,
			proto: s.proto,
			port: [ 'tcp', 'udp', 'tcpudp' ].includes(s.proto) ? s.port : null,
			icmp_type: s.proto == 'icmp' ? s.icmp_type : null,
			member: s.proto == 'group' ? s.member : null
		})));
	}

	for (const id of connectionOrder(model)) {
		const c = model.connections[id];
		out.push(Object.assign({ '.type': 'connection', '.name': id }, compact({
			src: c.src,
			dest: c.dest,
			service: c.service,
			bidir: c.bidir ? '1' : null,
			action: c.action,
			nat: c.nat != 'none' ? c.nat : null,
			ext_port: c.nat == 'dnat' ? c.ext_port : null,
			family: c.family || null,
			fwopt: c.fwopt,
			log: c.log ? '1' : null,
			enabled: c.enabled ? null : '0',
			label: c.label,
			comment: c.comment
		})));
	}

	return out;
}

function connectionOrder(model) {
	const seen = {};
	const order = (model.order || []).filter(id => model.connections[id] && !seen[id] && (seen[id] = true));
	for (const id in model.connections)
		if (!seen[id])
			order.push(id);
	model.order = order;
	return order;
}

/* --- lookup helpers --------------------------------------------------- */

function allServices(model) {
	const r = {};
	for (const s of BUILTIN_SERVICES)
		r[s.id] = s;
	for (const id in model.services)
		r[id] = model.services[id];
	return r;
}

function serviceLabel(model, id) {
	const s = allServices(model)[id];
	return s ? s.label : id;
}

function describeService(s) {
	switch (s.proto) {
	case 'any':    return 'any protocol';
	case 'group':  return 'group of ' + s.member.length;
	case 'icmp':   return 'ICMP' + (toList(s.icmp_type).length ? ' ' + toList(s.icmp_type).join(', ') : '');
	case 'tcpudp': return 'TCP+UDP ' + toList(s.port).join(', ');
	default:       return String(s.proto).toUpperCase() + (toList(s.port).length ? ' ' + toList(s.port).join(', ') : '');
	}
}

function isIPv6(a) {
	return String(a).indexOf(':') > -1;
}

/**
 * Resolve an object into a list of "endpoints":
 *   [ { zone: 'lan', addrs: [ ... ] | null, router: false }, ... ]
 * addrs == null means "anything in that zone".
 */
function resolveObject(model, id, errors, seen) {
	const o = model.objects[id];
	seen = seen || {};

	if (!o) {
		errors.push('Unknown object "' + id + '"');
		return [];
	}

	if (seen[id]) {
		errors.push('Group "' + o.label + '" contains itself');
		return [];
	}

	switch (o.type) {
	case 'router':
		return [ { zone: null, addrs: null, router: true } ];

	case 'zone':
		if (!o.zone) {
			errors.push('Object "' + o.label + '" has no zone');
			return [];
		}
		return [ { zone: o.zone, addrs: null, router: false } ];

	case 'host':
	case 'network':
		if (!o.zone) {
			errors.push('Object "' + o.label + '" has no zone');
			return [];
		}
		if (!o.address.length) {
			errors.push('Object "' + o.label + '" has no address');
			return [];
		}
		return [ { zone: o.zone, addrs: o.address.slice(), router: false } ];

	case 'ipset':
		if (!o.zone) {
			errors.push('Object "' + o.label + '" has no zone');
			return [];
		}
		if (!o.ipset) {
			errors.push('Object "' + o.label + '" has no IP set');
			return [];
		}
		return [ { zone: o.zone, addrs: null, router: false, ipset: o.ipset } ];

	case 'group': {
		const byZone = {};
		const result = [];
		seen[id] = true;

		for (const mid of o.member) {
			for (const ep of resolveObject(model, mid, errors, seen)) {
				if (ep.router) {
					errors.push('Group "' + o.label + '" may not contain the router object');
					continue;
				}
				/* sets cannot be folded into address lists, keep them as own endpoints */
				if (ep.ipset) {
					if (!result.some(r => r.ipset == ep.ipset && r.zone == ep.zone))
						result.push(Object.assign({}, ep));
					continue;
				}
				let e = byZone[ep.zone];
				if (!e) {
					e = byZone[ep.zone] = { zone: ep.zone, addrs: [], router: false };
					result.push(e);
				}
				if (e.addrs != null)
					e.addrs = (ep.addrs == null) ? null : uniq(e.addrs.concat(ep.addrs));
			}
		}

		delete seen[id];

		if (!result.length)
			errors.push('Group "' + o.label + '" is empty');

		return result;
	}
	}

	return [];
}

/**
 * Expand service ids into protocol buckets:
 *   [ { proto: 'tcp', ports: [ '80', '443' ] | null, icmp: [ ... ] | null } ]
 * ports == null means all ports of that protocol.
 */
function resolveServices(model, ids, errors) {
	const svcs = allServices(model);
	const atoms = [];

	const expand = (id, seen) => {
		const s = svcs[id];
		if (!s) {
			errors.push('Unknown service "' + id + '"');
			return;
		}
		if (s.proto == 'group') {
			if (seen[id]) {
				errors.push('Service group "' + s.label + '" contains itself');
				return;
			}
			seen[id] = true;
			for (const m of toList(s.member))
				expand(m, seen);
			delete seen[id];
			return;
		}
		atoms.push(s);
	};

	for (const id of ids)
		expand(id, {});

	if (!atoms.length || atoms.some(s => s.proto == 'any'))
		return [ { proto: 'all', ports: null, icmp: null } ];

	const buckets = {};
	const order = [];
	const bucket = (key) => {
		if (!buckets[key]) {
			buckets[key] = { proto: key, ports: [], icmp: [] };
			order.push(key);
		}
		return buckets[key];
	};

	for (const s of atoms) {
		if (s.proto == 'icmp') {
			const b = bucket('icmp');
			const types = toList(s.icmp_type);
			b.icmp = (b.icmp == null || !types.length) ? null : uniq(b.icmp.concat(types));
		}
		else if ([ 'tcp', 'udp', 'tcpudp' ].includes(s.proto)) {
			const key = (s.proto == 'tcpudp') ? 'tcp udp' : s.proto;
			const b = bucket(key);
			const ports = toList(s.port);
			b.ports = (b.ports == null || !ports.length) ? null : uniq(b.ports.concat(ports));
		}
		else {
			bucket(String(s.proto)).ports = null;
		}
	}

	return order.map(k => buckets[k]).map(b => {
		if (b.proto != 'icmp')
			b.icmp = null;
		else
			b.ports = null;
		return b;
	});
}

/* --- rule generator --------------------------------------------------- */

function sanitize(id) {
	return String(id).replace(/[^A-Za-z0-9_]/g, '_');
}

function familyOf(addrs) {
	if (!addrs || !addrs.length)
		return null;
	const v6 = addrs.filter(isIPv6).length;
	if (v6 == addrs.length) return 'ipv6';
	if (v6 == 0) return 'ipv4';
	return 'mixed';
}

/**
 * Generate fw4 sections for the whole model.
 *
 * Returns { sections: [ {'.type','.name',...options} ], problems: [ { conn, msg } ] }
 */
function generate(model) {
	const sections = [];
	const problems = [];

	for (const cid of connectionOrder(model)) {
		const c = model.connections[cid];
		const errors = [];
		const base = SECTION_PREFIX + sanitize(cid) + '_';
		let n = 0;

		if (!c.enabled)
			continue;

		const srcO = model.objects[c.src], dstO = model.objects[c.dest];
		const title = c.label || ((srcO ? srcO.label : '?') + ' → ' + (dstO ? dstO.label : '?'));

		const srcEps = resolveObject(model, c.src, errors);
		const dstEps = resolveObject(model, c.dest, errors);
		const buckets = resolveServices(model, c.service, errors);

		if (c.nat == 'dnat') {
			if (c.action != 'ACCEPT')
				errors.push('Port forwarding requires the action "allow"');
			if (!dstO || dstO.type != 'host' || dstO.address.length != 1 || isIPv6(dstO.address[0]))
				errors.push('Port forwarding needs a host object with exactly one IPv4 address as target');
			if (srcEps.some(e => e.router))
				errors.push('Port forwarding cannot start at the router itself');
			if (buckets.some(b => ![ 'tcp', 'udp', 'tcp udp' ].includes(b.proto) || b.ports == null))
				errors.push('Port forwarding needs TCP/UDP services with ports');
			if (c.family == 'ipv6')
				errors.push('Port forwarding is only supported for IPv4');
		}

		if (c.nat == 'masq' && (srcEps.some(e => e.router) || dstEps.some(e => e.router)))
			errors.push('Masquerading only applies to forwarded traffic, not to the router itself');
		if (c.nat == 'masq' && (srcEps.some(e => e.ipset) || dstEps.some(e => e.ipset)))
			errors.push('Masquerading cannot be limited to an IP set (fw4 NAT rules do not support sets); use the zone instead');
		if (c.nat == 'nosnat' && (srcEps.some(e => e.router) || dstEps.some(e => e.router)))
			errors.push('Preventing source rewrite only applies to forwarded traffic, not to the router itself');
		if (c.nat == 'nosnat' && (srcEps.some(e => e.ipset) || dstEps.some(e => e.ipset)))
			errors.push('Preventing source rewrite cannot be limited to an IP set (fw4 NAT rules do not support sets); use the zone instead');
		if (c.nat == 'nosnat' && c.family == 'ipv6')
			errors.push('Preventing source rewrite is only supported for IPv4');
		if (c.nat == 'dnat' && dstEps.some(e => e.ipset))
			errors.push('A port forward target must be a host, not an IP set');

		if (errors.length) {
			for (const msg of uniq(errors))
				problems.push({ conn: cid, msg: msg });
			continue;
		}

		const extPorts = toList(c.ext_port);

		/* extra fw4 options, only from the whitelist and never overriding generated ones */
		const withExtra = (sec) => {
			for (const kv of (c.fwopt || [])) {
				const i = String(kv).indexOf('='), k = kv.substring(0, i).trim(), v = kv.substring(i + 1).trim();
				if (i > 0 && PASSTHROUGH_OPTS.includes(k) && v !== '' && !(k in sec))
					sec[k] = v;
			}
			return sec;
		};

		const emit = (srcEps, dstEps, bks, nat, ttl) => {
			for (const s of srcEps) {
				for (const d of dstEps) {
					if (s.router && d.router) {
						problems.push({ conn: cid, msg: 'A connection from the router to itself has no effect' });
						continue;
					}

					if (s.ipset && d.ipset) {
						problems.push({ conn: cid, msg: 'A firewall rule can match only one IP set; use an address object on one side' });
						continue;
					}
					const setMatch = s.ipset ? s.ipset + ' src' : (d.ipset ? d.ipset + ' dest' : null);

					const sf = familyOf(s.addrs), df = familyOf(d.addrs);
					if (sf && df && sf != 'mixed' && df != 'mixed' && sf != df) {
						problems.push({ conn: cid, msg: 'Source and destination use different IP families' });
						continue;
					}
					if (c.family && ((sf && sf != 'mixed' && sf != c.family) || (df && df != 'mixed' && df != c.family))) {
						problems.push({ conn: cid, msg: 'Addresses do not match the selected IP family' });
						continue;
					}

					for (const b of bks) {
						if (nat == 'dnat') {
							const ports = b.ports;
							if (extPorts.length && extPorts.length != ports.length) {
								problems.push({ conn: cid, msg: 'Number of public ports must match the number of service ports' });
								break;
							}
							/* fw4 redirects take a single src_ip, so emit one redirect per source address */
							const srcIps = s.addrs ? s.addrs.filter(a => !isIPv6(a)) : [ null ];
							if (!srcIps.length) {
								problems.push({ conn: cid, msg: 'Port forwarding is IPv4 only, but the source has only IPv6 addresses' });
								break;
							}
							ports.forEach((p, i) => srcIps.forEach(ip => {
								sections.push(withExtra(compact({
									'.type': 'redirect',
									'.name': base + 'd' + (n++),
									name: ttl + ' (' + (extPorts[i] || p) + ')' + (srcIps.length > 1 ? ' ' + ip : ''),
									target: 'DNAT',
									family: 'ipv4',
									src: s.zone,
									src_ip: ip,
									ipset: setMatch,
									src_dport: extPorts[i] || p,
									dest: d.zone,
									dest_ip: d.addrs[0],
									dest_port: p,
									proto: b.proto,
									log: c.log ? '1' : null
								})));
							}));
							continue;
						}

						const rule = {
							'.type': 'rule',
							'.name': base + 'r' + (n++),
							name: ttl,
							src: s.router ? null : s.zone,
							dest: d.router ? null : d.zone,
							src_ip: s.addrs,
							dest_ip: d.addrs,
							ipset: setMatch,
							proto: b.proto,
							dest_port: b.ports,
							icmp_type: b.icmp,
							target: c.action,
							family: c.family || null,
							log: c.log ? '1' : null
						};

						if (b.proto == 'icmp' && (c.family == 'ipv6' || sf == 'ipv6' || df == 'ipv6'))
							rule.proto = 'icmpv6';

						sections.push(withExtra(compact(rule)));
					}

					/* masq: rewrite the source; nosnat: exempt from the zone's masquerading
					 * (fw4 puts nat rules before the zone masquerade rule in srcnat_<zone>) */
					if ((nat == 'masq' || nat == 'nosnat') && c.action == 'ACCEPT' && c.family != 'ipv6') {
						/* fw4 nat sections take a single src_ip / dest_ip each */
						const sIps = s.addrs ? s.addrs.filter(a => !isIPv6(a)) : [ null ];
						const dIps = d.addrs ? d.addrs.filter(a => !isIPv6(a)) : [ null ];
						for (const sip of sIps)
							for (const dip of dIps)
								sections.push(compact({
									'.type': 'nat',
									'.name': base + 'n' + (n++),
									name: ttl + (nat == 'masq' ? ' (NAT)' : ' (no NAT)'),
									family: 'ipv4',
									/* a "no rewrite" rule towards known addresses goes into fw4's main
									 * srcnat chain (src '*'): there it runs before the zone chain, whose
									 * NAT loopback SNAT rules of port forwards come before all nat rules
									 * and also catch direct LAN connections. dest_ip pins the egress. */
									src: (nat == 'nosnat' && dip) ? '*' : d.zone,
									src_ip: sip,
									dest_ip: dip,
									proto: 'all',
									target: nat == 'masq' ? 'MASQUERADE' : 'ACCEPT'
								}));
					}
				}
			}
		};

		emit(srcEps, dstEps, buckets, c.nat, title);

		/* reverse direction of a bidirectional connection: same services and action, never NAT */
		if (c.bidir && c.src != c.dest) {
			const revTitle = c.label ? c.label + ' (←)' : ((dstO ? dstO.label : '?') + ' → ' + (srcO ? srcO.label : '?'));
			emit(dstEps, srcEps, buckets, 'none', revTitle);
		}
	}

	/* "prevent source rewrite" must come before any masquerade rule of the
	 * same zone, so all ACCEPT nat sections move in front of the first nat
	 * section (nat order is independent from rule order in fw4) */
	const isNoSnat = s => s['.type'] == 'nat' && s.target == 'ACCEPT';
	const firstNat = sections.findIndex(s => s['.type'] == 'nat');
	const ordered = firstNat < 0 ? sections : sections.slice(0, firstNat)
		.concat(sections.filter(isNoSnat), sections.slice(firstNat).filter(s => !isNoSnat(s)));

	/* both directions may report the same problem */
	const seenProblems = {};
	return {
		sections: ordered,
		problems: problems.filter(p => {
			const k = p.conn + '\n' + p.msg;
			return seenProblems[k] ? false : (seenProblems[k] = true);
		})
	};
}

/* --- section diffing -------------------------------------------------- */

/**
 * Compute the uci operations needed to turn the current set of sections
 * into the desired set. Only sections matched by `owned(section)` are
 * considered; everything else is left untouched.
 *
 * Returns a list of { op: 'add'|'remove'|'set'|'unset', ... } operations.
 */
function diffSections(current, desired, owned) {
	const ops = [];
	const cur = {};

	for (const s of current)
		if (owned(s))
			cur[s['.name']] = s;

	const want = {};
	for (const s of desired)
		want[s['.name']] = s;

	for (const name in cur)
		if (!want[name] || want[name]['.type'] != cur[name]['.type'])
			ops.push({ op: 'remove', name: name });

	for (const s of desired) {
		const name = s['.name'];
		const c = (cur[name] && cur[name]['.type'] == s['.type']) ? cur[name] : null;

		if (!c)
			ops.push({ op: 'add', type: s['.type'], name: name });

		for (const k in s) {
			if (k.charAt(0) == '.')
				continue;
			const nv = s[k];
			const ov = c ? c[k] : null;
			if (JSON.stringify(nv) !== JSON.stringify(Array.isArray(nv) ? toList(ov) : ov))
				ops.push({ op: 'set', name: name, option: k, value: nv });
		}

		if (c)
			for (const k in c)
				if (k.charAt(0) != '.' && !(k in s))
					ops.push({ op: 'unset', name: name, option: k });
	}

	return ops;
}

function isOwnedFirewallSection(s) {
	return String(s['.name']).indexOf(SECTION_PREFIX) == 0;
}

/* --- merging parallel connections --------------------------------------- */

function mergeKey(c) {
	return JSON.stringify([ c.src, c.dest, c.action, c.nat, c.family || '', (c.fwopt || []).slice().sort(), !!c.log, !!c.enabled, !!c.bidir ]);
}

/* same settings apart from endpoints, services and NAT */
function sameSettings(a, b) {
	return a.action == b.action && (a.family || '') == (b.family || '') && !!a.log == !!b.log && !!a.enabled == !!b.enabled &&
		JSON.stringify((a.fwopt || []).slice().sort()) == JSON.stringify((b.fwopt || []).slice().sort());
}

/**
 * Fold connections among `ids` that run in opposite directions between the
 * same two objects with the same services into one bidirectional rule. The
 * folded one must not use NAT (the reverse direction never does) and both
 * must have the same action, family, options, log and state. As in mergeConnections, no
 * connection with another action may lie between them in the evaluation
 * order, because the reverse rules move to the position of the kept one.
 *
 * Returns the number of connections that were folded into others.
 */
function mergeOpposite(model, ids) {
	const order = connectionOrder(model);
	const pos = {};
	order.forEach((id, i) => pos[id] = i);
	const cand = ids.filter(id => model.connections[id]).sort((a, b) => pos[a] - pos[b]);
	let merged = 0;

	for (let i = 0; i < cand.length; i++) {
		const a = model.connections[cand[i]];
		if (!a) continue;
		for (let j = i + 1; j < cand.length; j++) {
			const b = model.connections[cand[j]];
			if (!b || b.src != a.dest || b.dest != a.src || a.src == a.dest || !sameSettings(a, b) ||
			    a.service.slice().sort().join(' ') != b.service.slice().sort().join(' '))
				continue;
			/* keep the one with NAT; the other becomes its reverse direction */
			let keep = a, fold = b;
			if (a.nat == 'none' && b.nat != 'none') { keep = b; fold = a; }
			if (fold.nat != 'none' || keep.bidir || fold.bidir)
				continue;
			const lo = Math.min(pos[a.id], pos[b.id]), hi = Math.max(pos[a.id], pos[b.id]);
			const between = order.slice(lo + 1, hi).map(x => model.connections[x]).filter(Boolean);
			if (!between.every(o => o.action == a.action || !o.enabled))
				continue;
			keep.bidir = true;
			if (!keep.label && fold.label)
				keep.label = fold.label;
			delete model.connections[fold.id];
			model.order = model.order.filter(x => x != fold.id);
			merged++;
			if (keep === b) break;
		}
	}

	if (merged)
		connectionOrder(model);

	return merged;
}

/**
 * Merge connections among `ids` that only differ in their services
 * (same endpoints, action, NAT mode, family, options, log and state).
 * Port forwards are never merged. A connection is only merged into an
 * earlier one if no connection with a different action lies between them
 * in the evaluation order, so the resulting rule set behaves the same.
 *
 * Returns the number of connections that were folded into others.
 */
function mergeConnections(model, ids) {
	const order = connectionOrder(model);
	const pos = {};
	order.forEach((id, i) => pos[id] = i);

	const cand = ids.filter(id => model.connections[id] && model.connections[id].nat != 'dnat')
		.sort((a, b) => pos[a] - pos[b]);

	let merged = 0;
	const heads = {};

	for (const id of cand) {
		const c = model.connections[id];
		const key = mergeKey(c);
		const head = heads[key] ? model.connections[heads[key]] : null;

		if (head) {
			const between = order.slice(pos[head.id] + 1, pos[id]).map(x => model.connections[x]).filter(Boolean);
			if (between.every(o => o.action == c.action || !o.enabled)) {
				head.service = uniq(head.service.concat(c.service));
				if (!head.label && c.label)
					head.label = c.label;
				else if (head.label && c.label && head.label != c.label)
					head.label = trunc(head.label + ', ' + c.label, 60);
				delete model.connections[id];
				model.order = model.order.filter(x => x != id);
				merged++;
				continue;
			}
		}

		heads[key] = id;
	}

	if (merged)
		connectionOrder(model);

	return merged;
}

/* --- import of existing firewall sections ------------------------------ */

const RULE_KEYS = [ 'name', 'enabled', 'src', 'dest', 'src_ip', 'dest_ip', 'proto',
	'dest_port', 'icmp_type', 'target', 'family', 'log', 'ipset' ];
const REDIRECT_KEYS = [ 'name', 'enabled', 'src', 'dest', 'src_ip', 'src_dport', 'dest_ip',
	'dest_port', 'proto', 'family', 'log', 'target', 'ipset' ];

function splitList(v) {
	return toList(v).reduce((a, x) => a.concat(String(x).split(/[\s,]+/)), []).filter(Boolean);
}

function sameSet(a, b) {
	a = a.slice().sort(); b = b.slice().sort();
	return a.length == b.length && a.every((x, i) => x == b[i]);
}

function isHostAddr(a) {
	return !/[\/-]/.test(a) || /\/(32|128)$/.test(a);
}

/**
 * Convert existing (hand written) fw4 rule and redirect sections into
 * objects, services and connections. The model is modified in place.
 *
 * opts.only            - list of section names to import (default: all convertible)
 * opts.zones           - list of known zone names
 * opts.zoneForAddress  - function(addr) returning the zone of an address, or null
 * opts.labels          - { wan: 'Internet', router: 'This router' } labels for new objects
 *
 * Returns [ { sid, type, name, ok, reason, conn } ] for every candidate section.
 */
function importFirewall(model, fwSections, opts) {
	opts = opts || {};
	const zones = opts.zones || [];
	const labels = opts.labels || {};
	const results = [];
	const newObjs = [];

	const ys = Object.values(model.objects).map(o => o.y);
	const baseY = (ys.length ? Math.max.apply(null, ys) : 0) + 130;

	const addObject = (o) => {
		o.id = randomId('o', model.objects);
		const k = newObjs.length;
		o.x = 120 + (k % 5) * 200;
		o.y = baseY + Math.floor(k / 5) * 100;
		o.comment = o.comment || '';
		o.member = o.member || [];
		o.address = o.address || [];
		model.objects[o.id] = o;
		newObjs.push(o);
		return o.id;
	};

	const routerObject = () => {
		for (const id in model.objects)
			if (model.objects[id].type == 'router')
				return id;
		return addObject({ type: 'router', label: labels.router || 'This router', zone: null });
	};

	const endpointObject = (zone, addrs) => {
		if (!addrs.length) {
			for (const id in model.objects)
				if (model.objects[id].type == 'zone' && model.objects[id].zone == zone)
					return id;
			return addObject({ type: 'zone', zone: zone, label: /^wan/.test(zone) ? (labels.wan || 'Internet') : zone.toUpperCase() });
		}

		const type = (addrs.length == 1 && isHostAddr(addrs[0])) ? 'host' : 'network';
		const address = addrs.map(a => type == 'host' ? a.replace(/\/(32|128)$/, '') : a);

		for (const id in model.objects) {
			const o = model.objects[id];
			if (o.type == type && o.zone == zone && sameSet(o.address, address))
				return id;
		}

		return addObject({ type: type, zone: zone, address: address, label: trunc(address.join(', '), 24) });
	};

	const ipsetObject = (zone, name) => {
		for (const id in model.objects) {
			const o = model.objects[id];
			if (o.type == 'ipset' && o.zone == zone && o.ipset == name)
				return id;
		}
		return addObject({ type: 'ipset', zone: zone, ipset: name, label: name });
	};

	const fwSets = {};
	for (const sec of fwSections || [])
		if (sec['.type'] == 'ipset' && sec.name)
			fwSets[sec.name] = sec;

	/* returns { name, dir: 'src'|'dest' } or a string with the reason */
	const parseSetMatch = (val) => {
		if (val == null || val === '')
			return null;
		val = toList(val).join(' ').trim();
		if (val.charAt(0) == '!')
			return 'Negated IP set matches ("!") are not supported';
		const parts = val.split(/[\s,]+/);
		const name = parts[0];
		let dirs = parts.slice(1).map(d => d == 'dst' ? 'dest' : d).filter(d => d == 'src' || d == 'dest');
		if (!fwSets[name])
			return 'IP set "' + name + '" is not defined in the firewall configuration';
		if (!dirs.length)
			dirs = toList(fwSets[name].match).map(m => (m.indexOf('dest') == 0 || m.indexOf('dst') == 0) ? 'dest' : 'src');
		dirs = uniq(dirs.length ? dirs : [ 'src' ]);
		if (dirs.length != 1)
			return 'IP set "' + name + '" matches source and destination at once';
		return { name: name, dir: dirs[0] };
	};

	const serviceFor = (proto, ports, icmp) => {
		const svcs = allServices(model);
		for (const id in svcs) {
			const s = svcs[id];
			if (s.proto != proto)
				continue;
			if ([ 'tcp', 'udp', 'tcpudp' ].includes(proto) && !sameSet(toList(s.port), ports))
				continue;
			if (proto == 'icmp' && !sameSet(toList(s.icmp_type), icmp))
				continue;
			return id;
		}

		const id = randomId('s', model.services);
		const pname = { tcpudp: 'TCP+UDP', icmp: 'ICMP' }[proto] || proto.toUpperCase();
		model.services[id] = {
			id: id,
			label: trunc(pname + ' ' + (proto == 'icmp' ? icmp.join(', ') : ports.join(', ')), 30).trim(),
			proto: proto,
			port: ports,
			icmp_type: icmp,
			member: []
		};
		return id;
	};

	/* returns { services, family } or a string with the reason */
	const servicesFor = (sec, family, portsKey) => {
		let protos = splitList(sec.proto || 'tcp udp').map(p => p.toLowerCase());
		const ports = splitList(sec[portsKey]);
		const icmp = splitList(sec.icmp_type);

		if (protos.includes('all') || protos.includes('any'))
			return ports.length ? 'Ports together with protocol "all" are not supported' : { services: [ 'b_any' ], family: family };

		if (protos.includes('icmpv6')) {
			if (family == 'ipv4')
				return 'ICMPv6 together with family IPv4';
			family = 'ipv6';
			protos = protos.map(p => p == 'icmpv6' ? 'icmp' : p);
		}

		const out = [];
		const tcp = protos.includes('tcp'), udp = protos.includes('udp');
		if (tcp && udp) out.push(serviceFor('tcpudp', ports, []));
		else if (tcp) out.push(serviceFor('tcp', ports, []));
		else if (udp) out.push(serviceFor('udp', ports, []));
		else if (ports.length) return 'Ports are only supported for TCP and UDP';

		for (const p of uniq(protos)) {
			if (p == 'tcp' || p == 'udp')
				continue;
			if (!/^[a-z0-9_-]+$/.test(p))
				return 'Unsupported protocol "' + p + '"';
			out.push(serviceFor(p, [], p == 'icmp' ? icmp : []));
		}

		return { services: uniq(out), family: family };
	};

	const checkCommon = (sec, allowed) => {
		for (const k in sec) {
			if (k.charAt(0) == '.' || allowed.includes(k) || PASSTHROUGH_OPTS.includes(k))
				continue;
			return 'Uses option "' + k + '", which the desktop cannot express';
		}
		for (const k of [ 'src_ip', 'dest_ip', 'src_dport', 'dest_port', 'proto', 'icmp_type', 'src_mac', 'src_port' ])
			if (splitList(sec[k]).some(v => v.charAt(0) == '!'))
				return 'Negated matches ("!") are not supported';
		for (const k of [ 'src', 'dest' ])
			if (sec[k] != null && sec[k] != '*' && !zones.includes(sec[k]))
				return 'Unknown zone "' + sec[k] + '"';
		if (sec.src == '*' || sec.dest == '*')
			return '"Any zone" is not supported, create one connection per zone instead';
		const fam = sec.family;
		if (fam != null && ![ 'any', 'ipv4', 'ipv6', '4', '6', 'inet' ].includes(fam))
			return 'Unsupported family "' + fam + '"';
		return null;
	};

	const normFamily = f => (f == 'ipv4' || f == '4') ? 'ipv4' : (f == 'ipv6' || f == '6') ? 'ipv6' : '';

	const fwopts = sec => PASSTHROUGH_OPTS.filter(k => sec[k] != null && sec[k] !== '').map(k => k + '=' + toList(sec[k]).join(' '));

	const convertRule = (sec) => {
		let r = checkCommon(sec, RULE_KEYS);
		if (r) return r;

		const target = String(sec.target || 'DROP').toUpperCase();
		if (!ACTIONS.includes(target))
			return 'Target "' + target + '" is not supported';
		if (sec.src == null && sec.dest == null)
			return 'Rules for traffic from the router to itself are not supported';

		const svc = servicesFor(sec, normFamily(sec.family), 'dest_port');
		if (typeof svc == 'string')
			return svc;

		const set = parseSetMatch(sec.ipset);
		if (typeof set == 'string')
			return set;
		if (set) {
			const zone = set.dir == 'src' ? sec.src : sec.dest;
			if (zone == null)
				return 'IP set matches on the router itself are not supported';
			if (splitList(set.dir == 'src' ? sec.src_ip : sec.dest_ip).length)
				return 'Address and IP set on the same side are not supported';
		}

		const side = (dir, zone, ips) => (zone == null) ? routerObject()
			: (set && set.dir == dir) ? ipsetObject(zone, set.name) : endpointObject(zone, splitList(ips));

		const src = side('src', sec.src, sec.src_ip);
		const dest = side('dest', sec.dest, sec.dest_ip);

		if (sec.src == null && splitList(sec.src_ip).length || sec.dest == null && splitList(sec.dest_ip).length)
			return 'Addresses of the router itself are not supported';

		return {
			src: src, dest: dest, service: svc.services, action: target, nat: 'none', ext_port: '',
			family: svc.family, fwopt: fwopts(sec)
		};
	};

	const convertRedirect = (sec) => {
		let r = checkCommon(sec, REDIRECT_KEYS);
		if (r) return r;

		if (String(sec.target || 'DNAT').toUpperCase() != 'DNAT')
			return 'Only port forwards (DNAT) can be imported';
		if (normFamily(sec.family) == 'ipv6')
			return 'IPv6 port forwards are not supported';
		if (!sec.src)
			return 'Port forward without source zone';
		if (!sec.src_dport)
			return 'Port forward without external port';

		const destIp = splitList(sec.dest_ip);
		if (destIp.length != 1 || isIPv6(destIp[0]) || !isHostAddr(destIp[0]))
			return 'Port forward needs exactly one internal IPv4 address';

		const destZone = sec.dest || (opts.zoneForAddress ? opts.zoneForAddress(destIp[0]) : null);
		if (!destZone)
			return 'Cannot determine the internal zone of ' + destIp[0];
		if (!zones.includes(destZone))
			return 'Unknown zone "' + destZone + '"';

		const protos = splitList(sec.proto || 'tcp udp').map(p => p.toLowerCase());
		if (!protos.length || protos.some(p => p != 'tcp' && p != 'udp'))
			return 'Port forwards can only be imported for TCP and UDP';

		const ext = splitList(sec.src_dport), int = splitList(sec.dest_port);
		if (ext.length != 1 || int.length > 1)
			return 'Port forwards with several port lists are not supported';

		const svc = servicesFor({ proto: protos.join(' '), port: int.length ? int : ext }, 'ipv4', 'port');
		if (typeof svc == 'string')
			return svc;

		const set = parseSetMatch(sec.ipset);
		if (typeof set == 'string')
			return set;
		if (set && set.dir != 'src')
			return 'Port forwards can only match an IP set on the source side';
		if (set && splitList(sec.src_ip).length)
			return 'Address and IP set on the same side are not supported';

		return {
			src: set ? ipsetObject(sec.src, set.name) : endpointObject(sec.src, splitList(sec.src_ip)),
			dest: endpointObject(destZone, destIp),
			service: svc.services, action: 'ACCEPT', nat: 'dnat',
			ext_port: (int.length && int[0] != ext[0]) ? ext[0] : '',
			family: '', fwopt: fwopts(sec)
		};
	};

	for (const sec of fwSections || []) {
		const type = sec['.type'];
		if (![ 'rule', 'redirect', 'nat' ].includes(type) || isOwnedFirewallSection(sec))
			continue;

		const res = { sid: sec['.name'], type: type, name: sec.name || sec['.name'], ok: false, reason: null, conn: null };
		results.push(res);

		if (opts.only && !opts.only.includes(res.sid)) {
			res.reason = 'not selected';
			continue;
		}

		if (type == 'nat') {
			res.reason = 'NAT rules are not imported; use masquerading on a connection instead';
			continue;
		}

		/* convert on a scratch copy so failed conversions leave no stray objects behind */
		const snapshot = { objects: Object.assign({}, model.objects), services: Object.assign({}, model.services), n: newObjs.length };
		const out = (type == 'rule') ? convertRule(sec) : convertRedirect(sec);

		if (typeof out == 'string') {
			model.objects = snapshot.objects;
			model.services = snapshot.services;
			newObjs.length = snapshot.n;
			res.reason = out;
			continue;
		}

		const cid = randomId('c', model.connections);
		model.connections[cid] = Object.assign({
			id: cid, log: sec.log != null && sec.log != '0', enabled: sec.enabled != '0',
			label: sec.name || '', comment: ''
		}, out);
		model.order = (model.order || []).concat([ cid ]);
		res.ok = true;
		res.conn = cid;
	}

	return results;
}

/* --- policy routing check --------------------------------------------- */

/*
 * An allowed connection only works if the routing really sends its packets to
 * the zone the firewall rule names. The functions below walk the IPv4 routing
 * rules like the kernel does and report connections whose traffic (or whose
 * replies) would leave through another zone, although some routing table does
 * know the way into the right one.
 *
 * Addresses are handled as [first, last] integer spans.
 */

const IP4_MAX = 4294967295;
const CIDR4_RE = /^(\d+)\.(\d+)\.(\d+)\.(\d+)(?:\/(\d+))?$/;
const RANGE4_RE = /^([\d.]+)\s*-\s*([\d.]+)$/;
const LIVE_RULE_RE = /^(\d+):\s+(.*)$/;
const ROUTE_TYPES = [ 'unicast', 'local', 'broadcast', 'multicast', 'anycast', 'throw', 'unreachable', 'prohibit', 'blackhole' ];
const ROUTE_CHECK_MAX_CELLS = 20000;

function ip4Text(n) {
	return [ Math.floor(n / 16777216), Math.floor(n / 65536) % 256, Math.floor(n / 256) % 256, n % 256 ].join('.');
}

/* span of an address, CIDR or "a-b" range; null if it is none (IPv6, negated, ...) */
function span4(v) {
	const s = String(v == null ? '' : v).trim();
	if (s == 'default' || s == 'all')
		return [ 0, IP4_MAX ];
	const r = RANGE4_RE.exec(s);
	if (r) {
		const a = span4(r[1]), b = span4(r[2]);
		return (a && b && a[0] <= b[0]) ? [ a[0], b[0] ] : null;
	}
	const m = CIDR4_RE.exec(s);
	if (!m || [ 1, 2, 3, 4 ].some(i => +m[i] > 255) || +(m[5] || 0) > 32)
		return null;
	const size = Math.pow(2, 32 - (m[5] != null ? +m[5] : 32));
	const lo = Math.floor((+m[1] * 16777216 + +m[2] * 65536 + +m[3] * 256 + +m[4]) / size) * size;
	return [ lo, lo + size - 1 ];
}

function spanBits(sp) {
	return 32 - Math.round(Math.log2(sp[1] - sp[0] + 1));
}

function spanText(sp) {
	return ip4Text(sp[0]) + '/' + spanBits(sp);
}

function inSpan(sp, n) {
	return n >= sp[0] && n <= sp[1];
}

function covers(outer, inner) {
	return outer[0] <= inner[0] && outer[1] >= inner[1];
}

/* split any span into CIDR sized ones */
function cidrSpans(sp) {
	const out = [];
	let lo = sp[0];
	while (lo <= sp[1]) {
		let size = 1;
		while (size < 4294967296 && lo % (size * 2) == 0 && lo + size * 2 - 1 <= sp[1])
			size *= 2;
		out.push([ lo, lo + size - 1 ]);
		lo += size;
	}
	return out;
}

/* drop spans that lie within another one */
function widestSpans(list) {
	return list.filter((a, i) => !list.some((b, j) => i != j && covers(b, a) && (!covers(a, b) || j < i)));
}

/* cut a span at all borders of the given spans */
function cells(sp, cutters) {
	const starts = [ sp[0] ];
	for (const c of cutters) {
		if (c[0] > sp[0] && c[0] <= sp[1]) starts.push(c[0]);
		if (c[1] >= sp[0] && c[1] < sp[1]) starts.push(c[1] + 1);
	}
	const u = Array.from(new Set(starts)).sort((a, b) => a - b);
	return u.map((lo, i) => [ lo, i + 1 < u.length ? u[i + 1] - 1 : sp[1] ]);
}

/* words of "ip" output that take a value, as { word: value } */
function ipWords(words) {
	const r = {};
	for (let i = 0; i < words.length; i++)
		if (r[words[i]] == null)
			r[words[i]] = words[i + 1] || '';
	return r;
}

/**
 * Parse "ip -4 route show table all" (ip-full, ip-tiny or busybox) into
 *   [ { table, target, type, dev, metric, linkdown } ]
 */
function parseIpRoutes(text) {
	const out = [];
	let cur = null;
	for (const line of String(text || '').split('\n')) {
		const w = line.trim().split(/\s+/);
		if (!w[0])
			continue;
		if (w[0] == 'nexthop') {
			/* multipath: one entry per hop */
			if (cur)
				out.push(Object.assign({}, cur, { dev: ipWords(w).dev || '' }));
			continue;
		}
		const type = ROUTE_TYPES.includes(w[0]) ? w.shift() : 'unicast';
		const o = ipWords(w.slice(1));
		cur = {
			table: o.table || 'main', target: w[0], type: type, dev: o.dev || '',
			metric: +o.metric || 0, linkdown: w.includes('linkdown')
		};
		if (cur.dev || type != 'unicast')
			out.push(cur);
	}
	return out;
}

/** Parse "ip -4 rule show" into rules shaped like the network.rule sections */
function parseIpRules(text) {
	const out = [];
	for (const line of String(text || '').split('\n')) {
		const m = LIVE_RULE_RE.exec(line.trim());
		if (!m)
			continue;
		const w = m[2].trim().split(/\s+/);
		const o = ipWords(w);
		const r = { priority: m[1] };
		if (w[0] == 'not') r.invert = '1';
		if (o.from && o.from != 'all') r.src = o.from;
		if (o.to && o.to != 'all') r.dest = o.to;
		if (o.lookup) r.lookup = o.lookup;
		if (o.suppress_prefixlength) r.suppress_prefixlength = o.suppress_prefixlength;
		if ([ 'fwmark', 'iif', 'oif', 'ipproto', 'dport', 'sport', 'tos', 'uidrange', 'l3mdev' ].some(k => w.includes(k)))
			r.other = '1';
		if (o.lookup)
			out.push(r);
	}
	return out;
}

/* rules in kernel order; netifd numbers rules without a priority by position */
function routingRules(ctx) {
	const list = [];
	let order = 0;
	const add = (r, prio, soft) => {
		const src = r.src ? span4(r.src) : null, dest = r.dest ? span4(r.dest) : null;
		if ((r.src && !src) || (r.dest && !dest))
			return;
		list.push({
			prio: prio, src: src, dest: dest, invert: r.invert == '1', in: r.in || '', out: r.out || '',
			/* conditions this check knows nothing about: the rule hits only some of the traffic */
			partial: soft || !!(r.mark || r.ipproto || r.dport || r.sport || r.tos || r.uidrange || r.other),
			lookup: r.action || r.goto ? null : r.lookup, action: r.action || '', goto: r.goto ? +r.goto : null,
			suppress: r.suppress_prefixlength != null && r.suppress_prefixlength !== '' ? +r.suppress_prefixlength : -1,
			uci: soft ? null : r
		});
	};
	for (const r of ctx.rules || []) {
		if (r.disabled == '1')
			continue;
		order++;
		add(r, r.priority ? +r.priority : order, false);
	}
	/* rules of other programs: only used to clear a connection, never to blame it */
	for (const r of ctx.foreignRules || [])
		add(r, +r.priority, true);
	add({ lookup: 'main' }, 32766, false);
	add({ lookup: 'default' }, 32767, false);
	return list.map((r, i) => [ r, i ]).sort((a, b) => a[0].prio - b[0].prio || a[1] - b[1]).map(x => x[0]);
}

/* longest prefix match: { zones, blocked, next } or null without a route */
function lookupRoute(table, d, suppress) {
	let best = [];
	for (const r of table || []) {
		if (!inSpan(r.span, d) || r.len <= suppress)
			continue;
		const b = best[0];
		if (!b || r.len > b.len || (r.len == b.len && r.metric < b.metric))
			best = [ r ];
		else if (r.len == b.len && r.metric == b.metric)
			best.push(r);
	}
	if (!best.length || best[0].type == 'throw')
		return null;
	return {
		blocked: best[0].type != 'unicast',
		zones: uniq(best.map(r => r.zone || ''))
	};
}

/* where a packet s -> d goes: { zones, rule } | { blocked } | { ok } */
function walkRules(rules, tables, s, d, want, iface) {
	let min = 0;
	for (const r of rules) {
		if (r.prio < min)
			continue;
		if (r.out && !r.invert)
			continue; /* only for sockets bound to a device, never for forwarded packets */
		let hit = (!r.src || inSpan(r.src, s)) && (!r.dest || inSpan(r.dest, d));
		let partial = r.partial;
		if (r.in) {
			if (iface == null) partial = true;
			else hit = hit && r.in == iface;
		}
		if (r.invert) {
			if (r.partial || partial || r.out) partial = hit = true;
			else hit = !hit;
		}
		if (!hit)
			continue;
		if (r.goto != null) {
			if (!partial) min = r.goto;
			continue;
		}
		if (r.action) {
			if (!partial && r.action != 'throw') return { blocked: true };
			continue;
		}
		const res = lookupRoute(tables[r.lookup], d, r.suppress);
		if (!res)
			continue;
		if (!res.blocked && res.zones.includes(want))
			return { ok: true };
		if (partial)
			continue;
		return res.blocked ? { blocked: true } : { zones: res.zones, rule: r };
	}
	return { blocked: true };
}

/**
 * Check allowed connections against the IPv4 policy routing.
 *
 * ctx = {
 *   rules:        network.rule sections (as configured, order matters)
 *   foreignRules: active rules that do not come from /etc/config/network
 *   routes:       [ { table, target, type, metric, zone, iface, linkdown } ]
 *   uplinks:      names of zones that lead to the internet
 * }
 *
 * Returns [ { conn, reply, src, dest, want, got, rule, example, whole, fix } ];
 * fix is a network.rule ({ priority, src, dest, lookup }) that solves it, or null.
 *
 * Only certain cases are reported. Left out are uplink zones as target (which
 * uplink the internet traffic uses is a choice, not a mistake), IP sets, IPv6,
 * the router itself, and networks that no table routes into the wanted zone.
 */
function checkRouting(model, ctx) {
	const tables = {}, local = [], zoneNets = {}, zoneIfaces = [];
	const uplink = {};
	for (const z of ctx.uplinks || [])
		uplink[z] = true;

	for (const r of ctx.routes || []) {
		const sp = span4(r.target);
		if (!sp)
			continue;
		const e = { span: sp, len: spanBits(sp), type: r.type || 'unicast', metric: +r.metric || 0, zone: r.zone || null, iface: r.iface || null };
		if (r.table == 'local' || [ 'local', 'broadcast', 'multicast', 'anycast' ].includes(e.type)) {
			local.push(sp);
			continue;
		}
		(tables[r.table || 'main'] = tables[r.table || 'main'] || []).push(e);
		if (e.type != 'unicast' || !e.zone)
			continue;
		/* default routes, also as two halves like OpenVPN sets them */
		if (e.len <= 1)
			uplink[e.zone] = true;
		else if (!r.linkdown)
			(zoneNets[e.zone] = zoneNets[e.zone] || []).push(sp);
		if (e.len > 1 && e.iface)
			zoneIfaces.push(e);
	}
	for (const z in zoneNets)
		zoneNets[z] = widestSpans(zoneNets[z]);

	const rules = routingRules(ctx);
	const tableNames = Object.keys(tables).sort((a, b) => (b == 'main') - (a == 'main') || a.localeCompare(b));
	const srcCuts = rules.filter(r => r.src).map(r => r.src).concat(zoneIfaces.map(e => e.span));
	const destCuts = rules.filter(r => r.dest).map(r => r.dest).concat(local, ...tableNames.map(t => tables[t].map(r => r.span)));
	const cache = {};

	const ifaceOf = (n, zone) => {
		let best = null;
		for (const e of zoneIfaces)
			if (e.zone == zone && inSpan(e.span, n) && (!best || e.len > best.len))
				best = e;
		return best ? best.iface : null;
	};

	const suggest = (S, D, bad, want) => {
		const first = Math.min(...bad.map(b => b.rule.prio));
		for (const t of tableNames) {
			if (!bad.every(b => { const r = lookupRoute(tables[t], b.d[0], -1); return r && !r.blocked && r.zones.includes(want); }))
				continue;
			/* the priority the user already gives to such exceptions, else just before the culprit */
			const count = {};
			for (const r of rules)
				if (r.uci && r.uci.priority && r.src && r.dest && r.lookup == t && r.prio < first)
					count[r.prio] = (count[r.prio] || 0) + 1;
			const prios = Object.keys(count).sort((a, b) => count[b] - count[a] || b - a).map(Number).slice(0, 1).concat(first - 1);
			for (const prio of prios) {
				if (prio < 1)
					continue;
				const fix = { priority: String(prio), src: spanText(S), dest: spanText(D), lookup: t };
				const after = routingRules(Object.assign({}, ctx, { rules: (ctx.rules || []).concat([ fix ]) }));
				if (bad.every(b => walkRules(after, tables, b.s[0], b.d[0], want, b.iface).ok))
					return fix;
			}
		}
		return null;
	};

	const checkPair = (S, srcZone, D, want) => {
		const key = [ spanText(S), srcZone, spanText(D), want ].join(' ');
		if (key in cache)
			return cache[key];
		cache[key] = null;

		const sc = cells(S, srcCuts), dc = cells(D, destCuts);
		if (sc.length * dc.length > ROUTE_CHECK_MAX_CELLS)
			return null;

		const dests = dc.filter(d => !local.some(l => inSpan(l, d[0])) && tableNames.some(t => {
			const r = lookupRoute(tables[t], d[0], -1);
			return r && !r.blocked && r.zones.includes(want);
		}));
		const bad = [];
		for (const s of sc) {
			/* the router's own addresses do not send forwarded traffic */
			if (local.some(l => covers(l, s)))
				continue;
			const iface = ifaceOf(s[0], srcZone);
			const srcRules = rules.filter(r => !r.src || r.invert || inSpan(r.src, s[0]));
			for (const d of dests) {
				const res = walkRules(srcRules, tables, s[0], d[0], want, iface);
				if (!res.ok && !res.blocked && !res.zones.includes(''))
					bad.push({ s: s, d: d, iface: iface, rule: res.rule, got: res.zones });
			}
		}
		if (!bad.length)
			return null;

		const size = b => (b.s[1] - b.s[0] + 1) * (b.d[1] - b.d[0] + 1);
		const main = bad.reduce((a, b) => size(b) > size(a) ? b : a);
		const host = sp => ip4Text(sp[1] > sp[0] ? sp[0] + (sp[0] % 256 == 0 ? 1 : 0) : sp[0]);
		return cache[key] = {
			src: spanText(S), dest: spanText(D), want: want, got: main.got.join(', '),
			rule: { priority: main.rule.prio, src: main.rule.src ? spanText(main.rule.src) : '', dest: main.rule.dest ? spanText(main.rule.dest) : '', lookup: main.rule.lookup },
			example: [ host(main.s), host(main.d) ],
			whole: bad.length == sc.filter(s => !local.some(l => covers(l, s))).length * dests.length,
			fix: suggest(S, D, bad, want)
		};
	};

	/* IPv4 spans of an endpoint; without addresses the networks behind its zone */
	const spansOf = (ep, asTarget) => {
		const nets = zoneNets[ep.zone] || [];
		if (ep.router || ep.ipset)
			return [];
		if (!ep.addrs)
			return uplink[ep.zone] ? [] : nets;
		const own = [].concat(...ep.addrs.map(span4).filter(Boolean).map(cidrSpans));
		if (!asTarget)
			return widestSpans(own);
		/* only the part that is routed into the zone at all */
		const cut = [];
		for (const a of own)
			for (const n of nets)
				if (covers(n, a)) cut.push(a);
				else if (covers(a, n)) cut.push(n);
		return widestSpans(cut);
	};

	const out = [];
	for (const cid of connectionOrder(model)) {
		const c = model.connections[cid];
		if (!c.enabled || c.action != 'ACCEPT' || c.family == 'ipv6')
			continue;
		const a = resolveObject(model, c.src, []), b = resolveObject(model, c.dest, []);
		const seen = {};

		/* packets from `from` into the zone of `to` */
		const check = (from, to, reply) => {
			for (const f of from) {
				for (const t of to) {
					if (f.router || t.router || uplink[t.zone])
						continue;
					for (const S of spansOf(f, false)) {
						for (const D of spansOf(t, true)) {
							const r = checkPair(S, f.zone, D, t.zone);
							const k = spanText(S) + ' ' + spanText(D) + ' ' + t.zone;
							if (!r || seen[k])
								continue;
							seen[k] = true;
							out.push(Object.assign({ conn: cid, reply: reply }, r));
						}
					}
				}
			}
		};

		check(a, b, false);
		if (c.bidir)
			check(b, a, false);
		/* answers are routed on their own, by the address of the answering host */
		check(b, a, true);
	}
	return out;
}

return baseclass.extend({
	SECTION_PREFIX: SECTION_PREFIX,
	PASSTHROUGH_OPTS: PASSTHROUGH_OPTS,
	BUILTIN_SERVICES: BUILTIN_SERVICES,
	OBJECT_TYPES: OBJECT_TYPES,
	ACTIONS: ACTIONS,

	toList: toList,
	randomId: randomId,
	fromSections: fromSections,
	toSections: toSections,
	connectionOrder: connectionOrder,
	allServices: allServices,
	serviceLabel: serviceLabel,
	describeService: describeService,
	resolveObject: resolveObject,
	resolveServices: resolveServices,
	generate: generate,
	diffSections: diffSections,
	isOwnedFirewallSection: isOwnedFirewallSection,
	importFirewall: importFirewall,
	mergeConnections: mergeConnections,
	mergeOpposite: mergeOpposite,
	parseIpRoutes: parseIpRoutes,
	parseIpRules: parseIpRules,
	checkRouting: checkRouting
});
