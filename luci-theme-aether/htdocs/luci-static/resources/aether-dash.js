'use strict';
'require baseclass';
'require fs';
'require poll';
'require rpc';
'require aether-lib as lib';
'require aether-tiles as tiles';

/* Aether theme: live header for Status -> Overview.
 * Everything shown is read from the router; nothing here writes. */

const SLOW = 3;          /* seconds between status refreshes; traffic is read every second */
const WINDOW = 45;       /* seconds of traffic in the stream */
const LAG = 1.25;        /* the stream runs this far behind, so it can glide between samples */
const FLOOR = 4;         /* bottom of the fixed log scale: 10^4 = 10 kbps */
const MAX_HOSTS = 24;    /* devices drawn on the map */
const SVG = 'http://www.w3.org/2000/svg';
const DOWN = lib.css('cyan'), UP = lib.css('green'), AMBER = lib.css('amber'), ROSE = lib.css('rose');

const callDevices = rpc.declare({ object: 'luci-rpc', method: 'getNetworkDevices', expect: { '': {} } });
const callWireless = rpc.declare({ object: 'luci-rpc', method: 'getWirelessDevices', expect: { '': {} } });
const callLeases = rpc.declare({ object: 'luci-rpc', method: 'getDHCPLeases', expect: { '': {} } });
const callIfaces = rpc.declare({ object: 'network.interface', method: 'dump', expect: { 'interface': [] } });
const callInfo = rpc.declare({ object: 'system', method: 'info', expect: { '': {} } });
const callAssoc = rpc.declare({ object: 'iwinfo', method: 'assoclist', params: [ 'device' ], expect: { results: [] } });

const callSurvey = rpc.declare({ object: 'iwinfo', method: 'survey', params: [ 'device' ], expect: { results: [] } });
const callPorts = rpc.declare({ object: 'luci', method: 'getBuiltinEthernetPorts', expect: { result: [] } });
const callSensors = rpc.declare({ object: 'luci.aether', method: 'sensors', expect: { sensors: [] } });
const callHints = rpc.declare({ object: 'luci-rpc', method: 'getHostHints', expect: { '': {} } });
const callHosts = rpc.declare({ object: 'luci.aether', method: 'hosts', expect: { hosts: {} } });

/* not 'aether.motion': up to 0.5.2-r1 pausing a graph page stored that too */
const MOTION_KEY = 'aether.overview.motion';

/* The dots are data, not decoration, so they run even when the desktop has
 * animations turned off; the pause button stops them and is remembered. */
function readMotion() {
	try { return localStorage.getItem(MOTION_KEY) != 'off'; }
	catch (e) { return true; }
}

function writeMotion(on) {
	try { localStorage.setItem(MOTION_KEY, on ? 'on' : 'off'); }
	catch (e) { /* storage unavailable: applies to this page only */ }
}
function rate(bits) {
	if (bits >= 1e9) return (bits / 1e9).toFixed(2) + ' Gbps';
	if (bits >= 1e6) return (bits / 1e6).toFixed(1) + ' Mbps';
	if (bits >= 1e3) return (bits / 1e3).toFixed(0) + ' kbps';
	return bits.toFixed(0) + ' bps';
}

function short(bits) {
	if (bits >= 1e9) return (bits / 1e9).toFixed(1) + 'G';
	if (bits >= 1e6) return (bits / 1e6).toFixed(bits < 1e7 ? 1 : 0) + 'M';
	if (bits >= 1e3) return (bits / 1e3).toFixed(0) + 'k';
	return '0';
}

function svg(tag, attrs, text) {
	const el = document.createElementNS(SVG, tag);

	for (const k in attrs)
		el.setAttribute(k, attrs[k]);

	if (text != null)
		el.textContent = text;

	return el;
}

const BANDS = lib.BANDS, BAND_RGB = lib.BAND_RGB;

function clip(s, n) {
	return s.length > n ? s.substr(0, n - 1) + '…' : s;
}

function card(title) {
	const val = E('div', { 'class': 'ae-val' }, [ '–' ]);
	const tag = E('span', { 'class': 'ae-tag' });
	const sub = E('div', { 'class': 'ae-sub' }, [ '\u00a0' ]);
	const bar = E('i');

	return {
		node: E('div', { 'class': 'ae-card' }, [
			E('div', { 'class': 'ae-label' }, [ E('span', {}, [ title ]), tag ]),
			val, sub,
			E('div', { 'class': 'ae-bar' }, [ bar ])
		]),
		set(value, subtitle, label, pct) {
			val.textContent = value;
			sub.textContent = subtitle || '\u00a0';
			tag.textContent = label || '';
			bar.style.width = Math.max(0, Math.min(100, pct || 0)) + '%';
		}
	};
}

return baseclass.extend({
	__init__() {
		this.prev = null;
		this.cpuPrev = null;
		this.links = [];
		this.rates = {};
		this.hists = {};
		this.sel = 'net';
		this.survey = {};
		this.spots = {};
		this.phases = {};
		this.topoKey = null;
		this.motion = readMotion();

		this.build();
		poll.add(() => this.sample(), 1);
		poll.add(() => this.tick(), SLOW);
		requestAnimationFrame((t) => this.animate(t));
	},

	build() {
		this.cpu = card('CPU');
		this.mem = card(_('Memory'));
		this.conn = card(_('Active Connections'));
		this.cli = card(_('Clients'));

		/* canvases are sized inline: they must never take their size from their own content */
		const readout = (color, arrow) => {
			const num = E('b', {}, [ '–' ]), unit = E('small', {}, [ '' ]);

			return {
				num, unit,
				node: E('span', { 'style': 'color:' + color }, [ E('i', {}, [ arrow ]), num, unit ])
			};
		};

		this.down = readout(DOWN, '↓');
		this.up = readout(UP, '↑');
		this.legend = E('div', { 'class': 'ae-readout' }, [ this.down.node, this.up.node ]);
		this.gauge = E('canvas', {
			'role': 'img', 'aria-label': _('WAN speed'),
			'style': 'position:absolute;inset:0;width:100%;height:100%'
		});
		this.mini = E('canvas', {
			'role': 'img', 'aria-label': _('Traffic of the selected item'),
			'style': 'position:absolute;inset:0;width:100%;height:100%'
		});
		this.info = E('div', { 'class': 'ae-info' });
		this.head = E('div', { 'class': 'ae-info-head' });
		this.miniBox = E('div', { 'class': 'ae-mini', 'style': 'position:relative;height:125px' }, [ this.mini ]);
		this.bands = E('div', { 'class': 'ae-bands' });
		this.wifi = E('canvas', {
			'role': 'img', 'aria-label': _('Wi-Fi devices by signal strength'),
			'style': 'position:absolute;inset:0;width:100%;height:100%',
			'click': (ev) => this.pickSpot(ev)
		});

		this.ports = [];
		this.portBox = E('div', { 'class': 'ae-ports' });
		this.tempBox = E('div', { 'class': 'ae-temps' });

		this.topo = E('div', { 'class': 'ae-topo' });

		const motion = E('button', {
			'type': 'button',
			'class': 'ae-motion',
			'click': (ev) => {
				this.motion = !this.motion;
				writeMotion(this.motion);
				ev.currentTarget.textContent = this.motion ? _('Pause') : _('Play');
			}
		}, [ this.motion ? _('Pause') : _('Play') ]);

		const tile = (...nodes) => E('div', { 'class': 'ae-card' }, nodes);

		this.tiles = tiles;

		const root = E('div', { 'class': 'ae-dash' }, [ tiles.create([
			{ id: 'cpu', name: 'CPU', size: 6, node: this.cpu.node },
			{ id: 'memory', name: _('Memory'), size: 6, node: this.mem.node },
			{ id: 'connections', name: _('Active Connections'), size: 6, node: this.conn.node },
			{ id: 'clients', name: _('Clients'), size: 6, node: this.cli.node },
			{ id: 'ports', name: _('Ports'), size: 15, node: tile(
				E('div', { 'class': 'ae-label' }, [
					E('span', {}, [ _('Ports') ]),
					E('a', { 'href': L.url('admin/status/realtime/bandwidth') }, [ _('live graphs ›') ])
				]),
				this.portBox
			) },
			{ id: 'wifi', name: _('Wi-Fi signal'), size: 9, node: tile(
				E('div', { 'class': 'ae-label' }, [ E('span', {}, [ _('Wi-Fi signal') ]), E('span', { 'class': 'ae-tag' }, [ _('closer = stronger') ]) ]),
				E('div', { 'class': 'ae-gauge', 'style': 'position:relative;min-height:190px' }, [ this.wifi ]),
				this.bands
			) },
			{ id: 'map', name: _('Network map'), size: 17, node: tile(
				E('div', { 'class': 'ae-label' }, [
					E('span', {}, [ _('Network map') ]),
					E('span', { 'class': 'ae-tag' }, [ _('click anything to inspect it') ]),
					motion
				]),
				this.topo
			) },
			{ id: 'internet', name: _('Internet'), size: 7, node: tile(
				E('div', { 'class': 'ae-follow' }, [
					this.head,
					E('div', { 'class': 'ae-speed', 'style': 'position:relative;height:218px' }, [ this.gauge, this.legend ]),
					this.info,
					this.miniBox
				])
			) },
			{ id: 'temps', name: _('Temperatures'), size: 12, node: tile(
				E('div', { 'class': 'ae-label' }, [
					E('span', {}, [ _('Temperatures') ]),
					E('a', { 'href': L.url('admin/status/realtime/temperature') }, [ _('history ›') ]),
					lib.unitSwitch(() => this.showTemps())
				]),
				this.tempBox
			) }
		], () => {
			this.drawTopo();
			this.paint();
		}) ]);

		tiles.setEmpty('temps', true);

		const view = document.querySelector('#view');
		view.parentNode.insertBefore(root, view);

		/* tag the stock sections so the stylesheet can pair them up */
		const names = { [_('System')]: 'system', [_('Memory')]: 'memory', [_('Storage')]: 'storage', [_('Port status')]: 'ports', [_('Temperature')]: 'temps' };
		const tag = () => {
			const found = view.querySelectorAll(':scope > .cbi-section');

			found.forEach((s) => {
				const name = names[s.querySelector('h3')?.firstChild?.data];

				if (name)
					s.setAttribute('data-ae', name);
			});

			return found.length > 0;
		};

		if (!tag()) {
			const obs = new MutationObserver(() => { if (tag()) obs.disconnect(); });
			obs.observe(view, { childList: true });
		}

		/* canvases hold pixels, so they are redrawn when light and dark swap */
		document.addEventListener('aether-mode', () => {
			this.paint();
			this.showTemps();
		});

		new ResizeObserver(() => {
			this.paint();
			this.topoKey = null;
			this.drawTopo();
		}).observe(root);
	},

	/* traffic counters only, once a second */
	async sample() {
		const aps = this.model?.aps || [];
		const [ devs, ...lists ] = await Promise.all([
			L.resolveDefault(callDevices(), null),
			...aps.map((ap) => L.resolveDefault(callAssoc(ap.dev), []))
		]);
		const now = performance.now() / 1000;

		if (!devs)
			return;

		const dt = this.prev ? now - this.prev.t : 0;

		if (dt > .2) {
			this.rates = {};

			for (const d in devs) {
				const a = this.prev.devs[d]?.stats, b = devs[d].stats;

				if (a && b)
					this.rates[d] = {
						rx: Math.max(0, b.rx_bytes - a.rx_bytes) * 8 / dt,
						tx: Math.max(0, b.tx_bytes - a.tx_bytes) * 8 / dt
					};
			}

		}

		const stations = {};

		aps.forEach((ap, i) => {
			ap.stations = lists[i];
			lists[i].forEach((st) => { stations[st.mac.toLowerCase()] = st; });
		});

		const before = this.prev;

		if (!before || dt > .2)
			this.prev = { t: now, devs, stations };

		if (this.model) {
			this.model.devs = devs;

			if (dt > .2)
				this.measure(now, dt, before.stations || {}, stations);

			const shown = this.ports.find((p) => p.node.matches(':hover, :focus-visible'));

			if (shown)
				this.portTip(shown.device);

			this.drawTopo();
		}

		if (!this.motion)
			this.paint();
	},

	paint() {
		const t = this.clock();

		this.drawGauge(t);
		this.drawWifi(t);

		if (!this.miniBox.hidden)
			lib.stream(this.mini, this.pair(this.sel), t, { scale: lib.bits(Math.pow(10, this.ceiling())), motion: this.motion });

		/* numbers ten times a second: smooth, still readable */
		if (!this.motion || Math.abs(t - (this.lastRead || 0)) > .1) {
			const hist = this.hists[this.sel] || [];

			this.lastRead = t;
			this.showReadout(this.down, 'rx', t, hist);
			this.showReadout(this.up, 'tx', t, hist);
			this.portRates(t);
		}
	},

	async tick() {
		const safe = (p, d) => L.resolveDefault(p, d);
		const [ devs, wifi, ifaces, info, leases, hints, table, builtin, sensors, stat, count, max, temp ] = await Promise.all([
			safe(callDevices(), {}), safe(callWireless(), {}), safe(callIfaces(), []),
			safe(callInfo(), {}), safe(callLeases(), {}),
			safe(callHints(), {}), safe(callHosts(), {}),
			safe(this.builtin || callPorts(), []), safe(callSensors(), []),
			safe(fs.read('/proc/stat'), ''),
			safe(fs.trimmed('/proc/sys/net/netfilter/nf_conntrack_count'), ''),
			safe(fs.trimmed('/proc/sys/net/netfilter/nf_conntrack_max'), ''),
			safe(fs.trimmed('/sys/devices/virtual/thermal/thermal_zone0/temp'), '')
		]);
		const aps = [];

		for (const r in wifi)
			for (const i of (wifi[r].interfaces || []))
				if (i.ifname && devs[i.ifname])
					aps.push({ radio: r, mhz: i.iwinfo?.frequency, channel: wifi[r].iwinfo?.channel, htmode: wifi[r].config?.htmode, dev: i.ifname, band: wifi[r].config?.band, ssid: i.config?.ssid || i.ifname });

		await Promise.all(aps.map((ap) => safe(callAssoc(ap.dev), []).then((l) => { ap.stations = l; })));
		await Promise.all(aps.map((ap) => safe(callSurvey(ap.dev), []).then((l) => this.measureAir(ap, l))));

		const wan = this.findWan(ifaces);

		this.showCpu(stat, info, temp);

		const m = info.memory || {};

		if (m.total) {
			const used = m.total - (m.available ?? (m.free + m.buffered));
			const pct = used / m.total * 100;

			this.mem.set('%1024.0mB'.format(used), _('of %1024.0mB, cache excluded').format(m.total), pct.toFixed(0) + '%', pct);
		}

		if (+max > 0)
			this.conn.set((+count).toLocaleString(), _('limit %s').format((+max).toLocaleString()), (count / max * 100).toFixed(1) + '%', count / max * 100);

		const wl = aps.reduce((n, ap) => n + ap.stations.length, 0);
		const ls = (leases.dhcp_leases || []).length;

		this.cli.set(String(wl), N_(ls, 'on Wi-Fi • %d DHCP lease', 'on Wi-Fi • %d DHCP leases').format(ls), aps.length ? '%d SSID'.format(aps.length) : '', ls ? wl / Math.max(ls, wl) * 100 : 0);

		const known = {};

		for (const mac in hints)
			known[mac.toLowerCase()] = { name: hints[mac].name, ip: hints[mac].ipaddrs?.[0] };

		for (const l of (leases.dhcp_leases || []))
			known[(l.macaddr || '').toLowerCase()] = { name: l.hostname, ip: l.ipaddr, expires: l.expires };

		this.model = { wan, devs, aps, known, table, ifaces };
		this.builtin = builtin;
		this.sensors = sensors.map((s) => Object.assign(s, { name: lib.sensorName(s, wifi) }));
		this.showBands();
		this.showPorts();
		this.showTemps();
		this.drawTopo();
	},

	findWan(ifaces) {
		const up = ifaces.filter((i) => i.up && i.l3_device);
		const has = (t) => up.find((i) => (i.route || []).some((r) => r.target == t && r.mask == 0));

		return has('0.0.0.0') || has('::');
	},

	showCpu(stat, info, temp) {
		const lines = stat.split('\n').filter((l) => /^cpu/.test(l));
		const f = (lines[0] || '').trim().split(/\s+/).slice(1, 9).map(Number);
		const cores = Math.max(1, lines.length - 1);
		const load = Array.isArray(info.load) ? (info.load[0] / 65535).toFixed(2) : '?';
		const parts = [ _('load %s').format(load), N_(cores, '%d core', '%d cores').format(cores) ];

		if (+temp > 0) {
			const c = temp > 1000 ? temp / 1000 : +temp;
			parts.push(lib.temp(c));
		}

		let pct = null;

		if (f.length == 8) {
			const total = f.reduce((a, b) => a + b, 0), idle = f[3] + f[4];

			if (this.cpuPrev && total > this.cpuPrev.total)
				pct = 100 * (1 - (idle - this.cpuPrev.idle) / (total - this.cpuPrev.total));

			this.cpuPrev = { total, idle };
		}

		this.cpu.set(pct == null ? '–' : pct.toFixed(0) + '%', parts.join(' • '), '', pct);
	},

	clock() {
		return performance.now() / 1000 - (this.motion ? LAG : 0);
	},

	/* top of the scale: the WAN port's link speed, so it never rescales */
	ceiling() {
		const speed = this.model?.devs[this.model.wan?.l3_device]?.link?.speed;
		return Math.log10((speed > 0 ? speed : 1000) * 1e6);
	},

	level(bits, top) {
		return Math.max(0, Math.min(1, (Math.log10(bits + 1) - FLOOR) / (top - FLOOR)));
	},

	/* value at time t, eased between samples */
	at(key, t, map, h) {
		return lib.at(key, t, map, h);
	},

	/* the selected item's speed; a dash when the router cannot count it */
	showReadout(out, key, t, hist) {
		const [ n, u ] = hist.length ? rate(this.at(key, t, (v) => v, hist)).split(' ') : [ '–', '' ];

		out.num.textContent = n;
		out.unit.textContent = u;
	},

	pair(id) {
		const hist = this.hists[id] || [];

		return [ { key: 'rx', rgb: lib.DOWN, label: '↓', hist }, { key: 'tx', rgb: lib.UP, label: '↑', hist } ];
	},

	/* size a canvas to its box; returns null when there is nothing to draw on */
	surface(c) {
		return lib.surface(c);
	},

	/* speedometer on the same fixed scale: download outside, upload inside */
	drawGauge(t) {
		const s = this.surface(this.gauge);

		if (!s)
			return;

		const { g, w, h } = s, top = this.ceiling(), hist = this.hists[this.sel] || [];
		const R = Math.min(w / 2 - 46, (h - 42) / 1.6), cx = w / 2, cy = R + 24;
		const A0 = Math.PI * .8, SPAN = Math.PI * 1.4;
		const arc = (r, f, width, style) => {
			g.beginPath();
			g.arc(cx, cy, r, A0, A0 + SPAN * f);
			g.lineWidth = width;
			g.strokeStyle = style;
			g.stroke();
		};

		const rail = `rgba(${lib.rgb('line')},.1)`, muted = `rgb(${lib.rgb('muted')})`;

		g.lineCap = 'round';
		arc(R, 1, 13, rail);
		arc(R - 20, 1, 8, rail);

		g.textAlign = 'center';
		g.textBaseline = 'middle';

		for (let e = FLOOR; e <= top; e++) {
			const a = A0 + SPAN * (e - FLOOR) / (top - FLOOR);

			g.fillStyle = muted;
			g.fillText([ '10k', '100k', '1M', '10M', '100M', '1G', '10G' ][e - 4] || '', cx + Math.cos(a) * (R + 26), cy + Math.sin(a) * (R + 17));
		}

		for (const [ key, rgb, r, lw ] of [ [ 'rx', lib.rgb('cyan'), R, 13 ], [ 'tx', lib.rgb('green'), R - 20, 8 ] ]) {
			const f = this.at(key, t, (v) => this.level(v, top), hist);

			if (f <= 0)
				continue;

			arc(r, f, lw + 9, `rgba(${rgb},.13)`);
			arc(r, f, lw, `rgb(${rgb})`);

			const a = A0 + SPAN * f, x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
			const glow = g.createRadialGradient(x, y, 0, x, y, 22);

			glow.addColorStop(0, `rgba(${rgb},.8)`);
			glow.addColorStop(1, `rgba(${rgb},0)`);
			g.fillStyle = glow;
			g.beginPath(); g.arc(x, y, 22, 0, 7); g.fill();
			g.fillStyle = '#fff';
			g.beginPath(); g.arc(x, y, lw / 2 - 1.5, 0, 7); g.fill();
		}

		this.legend.style.top = cy + 'px';
	},

	/* Wi-Fi devices around the router: distance is signal strength, color is
	 * the band (zones already show strong/fair/weak), ripples
	 * are the network's traffic. One slice per network. */
	drawWifi(t) {
		const s = this.surface(this.wifi), aps = this.model?.aps;

		if (!s || !aps)
			return;

		const { g, w, h } = s, cx = w / 2, cy = h - 14, R = Math.min(w / 2 - 6, h - 22), top = this.ceiling();
		const dist = (dbm) => R * (.14 + .86 * Math.max(0, Math.min(1, (-30 - dbm) / 55)));
		const dt = Math.max(0, Math.min(.1, t - (this.wifiAt || t)));
		const lvl = (hist) => Math.max(this.at('rx', t, (v) => this.level(v, top), hist), this.at('tx', t, (v) => this.level(v, top), hist));

		const text = `rgb(${lib.rgb('text')})`, muted = `rgb(${lib.rgb('muted')})`;

		this.wifiAt = t;
		this.hits = [];
		g.textAlign = 'center';

		/* strong, fair and weak zones */
		let inner = 0;

		for (const [ dbm, rgb ] of [ [ -60, lib.rgb('green') ], [ -70, lib.rgb('amber') ], [ -85, lib.rgb('rose') ] ]) {
			const o = dist(dbm);

			g.beginPath();
			g.arc(cx, cy, o, Math.PI, 0);
			g.arc(cx, cy, inner, 0, Math.PI, true);
			g.closePath();
			g.fillStyle = `rgba(${rgb},.05)`;
			g.fill();
			g.beginPath();
			g.arc(cx, cy, o, Math.PI, 0);
			g.lineWidth = 1;
			g.strokeStyle = `rgba(${rgb},.28)`;
			g.stroke();
			g.fillStyle = muted;
			g.fillText(String(dbm), cx + o - 4, cy + 12);
			inner = o;
		}

		if (!aps.length) {
			g.fillText(_('No Wi-Fi networks are up'), cx, cy - R / 2);
			return;
		}

		const slice = Math.PI / aps.length, seen = {}, labels = [];

		aps.forEach((ap, i) => {
			const a0 = Math.PI + slice * i, rgb = lib.rgb(BAND_RGB[ap.band] || 'cyan');
			const busy = lvl(this.hists['dev:' + ap.dev] || []);
			const phase = this.phases[ap.dev] = (this.phases[ap.dev] || 0) + dt * (.1 + busy * .8);

			for (let n = 0; n < 4; n++) {
				const f = (phase + n / 4) % 1;

				g.beginPath();
				g.arc(cx, cy, R * f, a0 + .02, a0 + slice - .02);
				g.lineWidth = 1.5 + busy * 3;
				g.strokeStyle = `rgba(${rgb},${((1 - f) * (.1 + busy * .55)).toFixed(3)})`;
				g.stroke();
			}

			if (i) {
				g.beginPath();
				g.moveTo(cx, cy);
				g.lineTo(cx + Math.cos(a0) * R, cy + Math.sin(a0) * R);
				g.lineWidth = 1;
				g.strokeStyle = `rgba(${lib.rgb('line')},.25)`;
				g.stroke();
			}

			const list = (ap.stations || []).slice().sort((a, b) => a.mac < b.mac ? -1 : 1);

			list.forEach((st, k) => {
				const mac = st.mac.toLowerCase(), known = this.model.known[mac] || {};
				const ang = a0 + slice * (k + 1) / (list.length + 1), far = dist(st.signal);
				const spot = this.spots[mac] ||= { d: far, a: ang };
				const ease = this.motion ? Math.min(1, dt * 3) : 1;

				/* glide when the signal or the line-up changes */
				spot.d += (far - spot.d) * ease;
				spot.a += (ang - spot.a) * ease;
				seen[mac] = true;

				const x = cx + Math.cos(spot.a) * spot.d, y = cy + Math.sin(spot.a) * spot.d;
				const tone = rgb, rad = 4 + lvl(this.hists[mac] || []) * 5;
				const glow = g.createRadialGradient(x, y, 0, x, y, rad * 3);

				glow.addColorStop(0, `rgba(${tone},.67)`);
				glow.addColorStop(1, `rgba(${tone},0)`);
				g.fillStyle = glow;
				g.beginPath(); g.arc(x, y, rad * 3, 0, 7); g.fill();
				g.fillStyle = `rgb(${tone})`;
				g.beginPath(); g.arc(x, y, rad, 0, 7); g.fill();

				if (mac == this.sel) {
					g.lineWidth = 2;
					g.strokeStyle = text;
					g.beginPath(); g.arc(x, y, rad + 3, 0, 7); g.stroke();
				}

				if (list.length <= 6 || mac == this.sel) {
					const name = clip((known.name || '').replace(/\..*$/, '') || known.ip || mac, 14);

					labels.push({ name, spot, x, y, rad, half: g.measureText(name).width / 2 });
				}

				this.hits.push({ id: mac, x, y });
			});
		});

		this.placeLabels(g, labels, w, cy, text);

		for (const mac in this.spots)
			if (!seen[mac])
				delete this.spots[mac];

		g.fillStyle = `rgb(${lib.rgb('green')})`;
		g.beginPath(); g.arc(cx, cy, 5, Math.PI, 0); g.fill();
	},

	/* names beside their dots, clear of each other. A name keeps its side for
	 * as long as it fits there, so it does not hop about while dots glide */
	placeLabels(g, labels, w, floor, color) {
		const boxes = labels.map((l) => ({ of: l, x0: l.x - l.rad, x1: l.x + l.rad, y0: l.y - l.rad, y1: l.y + l.rad }));
		const sides = [ [ 0, -1 ], [ 1, 0 ], [ -1, 0 ], [ 0, 1 ], [ 1, -1 ], [ -1, -1 ], [ 0, -2 ], [ 1, 1 ], [ -1, 1 ] ];

		g.fillStyle = color;

		for (const l of labels) {
			const at = (n) => {
				const [ sx, sy ] = sides[n], gap = l.rad + 4;
				const x = Math.max(l.half + 2, Math.min(w - l.half - 2, l.x + sx * (l.half + (sy ? 2 : gap))));
				const y = Math.max(6, l.y + (sy ? Math.sign(sy) * (gap + 5) + (Math.abs(sy) - 1) * Math.sign(sy) * 11 : 0));
				const b = { n, x, y, x0: x - l.half - 1, x1: x + l.half + 1, y0: y - 5, y1: y + 5 };

				/* how much of it would be covered, or fall below the base line */
				b.cost = boxes.reduce((sum, o) => o.of == l && !o.name ? sum
					: sum + Math.max(0, Math.min(b.x1, o.x1) - Math.max(b.x0, o.x0)) * Math.max(0, Math.min(b.y1, o.y1) - Math.max(b.y0, o.y0)), 0)
					+ Math.max(0, b.y1 - floor) * 100;

				return b;
			};
			let best = at(l.spot.side || 0);

			for (let n = 0; n < sides.length && best.cost > 0; n++) {
				const b = at(n);

				if (b.cost < best.cost)
					best = b;
			}

			l.spot.side = best.n;
			boxes.push(Object.assign(best, { name: true }));
			g.textBaseline = 'middle';
			g.fillText(l.name, best.x, best.y);
		}

		g.textBaseline = 'alphabetic';
	},

	pickSpot(ev) {
		const near = (this.hits || [])
			.map((p) => ({ id: p.id, d: Math.hypot(p.x - ev.offsetX, p.y - ev.offsetY) }))
			.sort((a, b) => a.d - b.d)[0];

		if (near && near.d < 26) {
			this.sel = near.id;
			this.drawTopo();
			this.paint();
		}
	},

	/* the router's own jacks, WAN first */
	showPorts() {
		const { devs, wan } = this.model;
		const list = this.builtin.filter((p) => devs[p.device])
			.sort((a, b) => (b.role == 'wan') - (a.role == 'wan') || L.naturalCompare(a.device, b.device));
		const key = JSON.stringify(list.map((p) => [ p.device, devs[p.device].link?.carrier, devs[p.device].link?.speed ]));

		if (key == this.portKey)
			return;

		this.portKey = key;
		this.ports = list.map((p) => {
			const up = !!devs[p.device].link?.carrier, speed = devs[p.device].link?.speed || 0;
			const color = !up ? 'var(--ae-jack-off)' : speed >= 2500 ? DOWN : speed >= 1000 ? UP : AMBER;
			const isWan = p.device == wan?.l3_device;
			const pic = svg('svg', { viewBox: '0 0 80 98', 'aria-hidden': 'true' });

			pic.appendChild(svg('rect', { x: 8, y: 4, width: 64, height: 54, rx: 7, fill: 'var(--ae-node)', stroke: color, 'stroke-width': 1.6, 'stroke-opacity': up ? .8 : 1 }));
			pic.appendChild(svg('path', { d: 'M18 50V24h9v-7h26v7h9v26z', fill: 'var(--ae-jack)', stroke: 'rgba(var(--ae-line-rgb), .3)' }));

			if (up) {
				pic.appendChild(svg('path', { d: 'M40 58V96', stroke: color, 'stroke-width': 7, 'stroke-opacity': .3, 'stroke-linecap': 'round' }));
				pic.appendChild(svg('path', { d: 'M23 58V29h8v-7h18v7h8v29z', fill: color, 'fill-opacity': .28, stroke: color, 'stroke-opacity': .8 }));
			}

			for (let i = 0; i < 8; i++)
				pic.appendChild(svg('path', { d: `M${29.5 + i * 3} 25v7`, stroke: up ? 'var(--ae-pin)' : 'var(--ae-pin-off)', 'stroke-width': 1.3 }));

			/* the usual jack lights: green is link and blinks with traffic,
			 * orange is speed, lit from gigabit up */
			const led = pic.appendChild(svg('rect', { x: 13, y: 9, width: 9, height: 5, rx: 1.5, fill: up ? UP : 'var(--ae-jack-off)' }));

			pic.appendChild(svg('rect', { x: 58, y: 9, width: 9, height: 5, rx: 1.5, fill: up && speed >= 1000 ? AMBER : 'var(--ae-jack-off)' }));

			const down = pic.appendChild(svg('circle', { cx: 38, r: 2.4, fill: isWan ? UP : DOWN, opacity: 0 }));
			const back = pic.appendChild(svg('circle', { cx: 42, r: 2.4, fill: isWan ? DOWN : UP, opacity: 0 }));
			const num = E('small', {}, [ up ? '' : _('no link') ]);
			const tip = E('div', { 'class': 'ae-tip', 'role': 'tooltip' });
			const name = p.role == 'wan' ? 'WAN' : p.device.replace(/^lan(\d+)$/, 'LAN $1');

			return {
				id: isWan ? 'net' : 'dev:' + p.device, device: p.device, name, tip, up, led, down, back, num, phase: 0, a: 0, b: 0,
				node: E('button', {
					'type': 'button',
					'class': up ? 'up' : '',
					'mouseenter': () => this.portTip(p.device),
					'focus': () => this.portTip(p.device),
					'click': () => {
						if (up) {
							this.sel = isWan ? 'net' : 'dev:' + p.device;
							this.drawTopo();
							this.paint();
						}
					}
				}, [
					pic, E('b', {}, [ name ]),
					E('span', { 'style': 'color:' + (up ? color : 'inherit') }, [ !up ? '–' : speed >= 1000 ? speed / 1000 + ' GbE' : speed > 0 ? speed + ' Mbit' : _('Connected') ]),
					num, tip
				])
			};
		});
		this.portBox.replaceChildren(...this.ports.map((p) => p.node));
	},

	/* technical details of one jack, shown while it is hovered or focused */
	portTip(device) {
		const p = this.ports.find((x) => x.device == device), d = this.model.devs[device];

		if (!p || !d)
			return;

		const s = d.stats || {}, num = (v) => (v || 0).toLocaleString(), size = (v) => '%1024.2mB'.format(v || 0);
		const nets = this.model.ifaces.filter((i) => i.device && (i.device == device || i.device == d.master)).map((i) => i.interface);
		const bad = (v) => v > 0 ? 'color:' + AMBER : '';
		const rows = [
			[ _('Interface'), d.master ? _('%s in %s').format(device, d.master) : device ],
			[ _('Networks'), nets.join(', ') || _('none') ],
			[ _('Link'), p.up ? (d.link?.duplex == 'half' ? _('%s Mbit/s, half duplex') : _('%s Mbit/s, full duplex')).format(d.link?.speed > 0 ? d.link.speed : '?') : _('down', 'link') ],
			[ 'MAC', (d.mac || '').toUpperCase() ],
			[ 'MTU', d.mtu ],
			[ _('Received'), _('%s (%s packets)').format(size(s.rx_bytes), num(s.rx_packets)) ],
			[ _('Sent'), _('%s (%s packets)').format(size(s.tx_bytes), num(s.tx_packets)) ],
			[ _('Multicast'), num(s.multicast) ],
			[ _('Errors'), _('%s in, %s out').format(num(s.rx_errors), num(s.tx_errors)), bad(s.rx_errors + s.tx_errors) ],
			[ _('Dropped'), _('%s in, %s out').format(num(s.rx_dropped), num(s.tx_dropped)), bad(s.rx_dropped + s.tx_dropped) ],
			[ _('Collisions'), num(s.collisions), bad(s.collisions) ],
			[ _('Link changes'), num(d.link?.changes) ]
		].filter((x) => x[1] != null && x[1] !== '');

		p.tip.replaceChildren(E('strong', {}, [ p.name ]), E('dl', {}, rows.flatMap((x) => [
			E('dt', {}, [ x[0] ]), E('dd', x[2] ? { 'style': x[2] } : {}, [ String(x[1]) ])
		])));
	},

	portRates(t) {
		for (const p of this.ports) {
			const h = this.hists[p.id] || [];

			if (p.up)
				p.num.textContent = '↓ %s ↑ %s'.format(short(this.at('rx', t, (v) => v, h)), short(this.at('tx', t, (v) => v, h)));
		}
	},

	/* activity light and dots on the cable follow the port's traffic */
	blink(dt) {
		const top = this.ceiling(), t = this.clock();

		for (const p of this.ports) {
			if (!p.up)
				continue;

			const h = this.hists[p.id] || [];
			const rx = this.at('rx', t, (v) => v, h), tx = this.at('tx', t, (v) => v, h);
			const busy = this.level(Math.max(rx, tx), top), on = this.motion && Math.max(rx, tx) > 500;

			p.phase += dt * (1 + busy * 4);
			p.led.setAttribute('opacity', on ? (.25 + .75 * (Math.sin(p.phase * 6.283) > 0)).toFixed(2) : 1);

			/* towards the device leaves a LAN jack, but enters the WAN one */
			for (const [ dot, bits, key, out ] of [ [ p.down, p.id == 'net' ? tx : rx, 'a', 1 ], [ p.back, p.id == 'net' ? rx : tx, 'b', -1 ] ]) {
				const show = this.motion && bits > 500;

				p[key] = (p[key] + dt * (.5 + 2 * this.level(bits, top))) % 1;
				dot.setAttribute('opacity', show ? 1 : 0);
				dot.setAttribute('cy', (60 + 34 * (out > 0 ? p[key] : 1 - p[key])).toFixed(1));
			}
		}
	},

	showTemps() {
		const list = this.sensors || [];

		this.tiles.setEmpty('temps', !list.length);
		this.tempBox.replaceChildren(...list.map((s) => {
			const limit = s.limit || 110, rgb = lib.css(lib.heat(s.temp));

			return E('div', { 'title': s.tech }, [
				E('span', {}, [ s.name ]),
				E('b', { 'style': 'color:' + rgb }, [ lib.temp(s.temp) ]),
				E('div', { 'class': 'ae-bar' }, [ E('i', { 'style': 'background:%s;width:%d%%'.format(rgb, Math.min(100, s.temp / limit * 100)) }) ])
			]);
		}));
	},

	/* channel, width and how full the air is. Networks on one radio share all
	 * three, so there is one line per radio */
	showBands() {
		const radios = {};

		for (const ap of this.model.aps)
			(radios[ap.radio] ||= []).push(ap);

		this.bands.replaceChildren(...Object.values(radios).map((list) => {
			const ap = list[0], busy = list.map((a) => this.survey[a.dev]?.pct).find((v) => v != null);
			const word = busy == null ? '' : busy < 30 ? _('clear', 'airtime') : busy < 60 ? _('moderate') : _('crowded');
			const color = busy == null ? '' : busy < 30 ? UP : busy < 60 ? AMBER : ROSE;

			return E('div', { 'title': list.map((a) => a.ssid).join(', ') }, [
				E('b', { 'style': 'color:' + lib.css(BAND_RGB[ap.band] || 'cyan') }, [ BANDS[ap.band] || ap.ssid ]),
				E('span', {}, [ _('ch %s • %s MHz').format(ap.channel || '?', (ap.htmode || '').replace(/\D/g, '') || '20') ]),
				E('span', { 'style': color ? 'color:' + color : '' }, [ busy == null ? '' : _('air %d%% busy, %s').format(busy, word) ])
			]);
		}));
	},

	/* share of the last few seconds the channel was in use by anyone */
	measureAir(ap, list) {
		const now = list.find((c) => c.mhz == ap.mhz), old = this.survey[ap.dev];

		if (!now?.active_time)
			return;

		const next = { active: now.active_time, busy: now.busy_time, mhz: ap.mhz, pct: old?.pct };

		if (old && old.mhz == ap.mhz && next.active > old.active)
			next.pct = Math.max(0, Math.min(100, Math.round(100 * (next.busy - old.busy) / (next.active - old.active))));

		this.survey[ap.dev] = next;
	},

	/* ports and Wi-Fi networks, each with the devices behind it */
	groups() {
		const { devs, aps, wan, known, table } = this.model;
		const parents = Object.values(devs).map((d) => d.parent);
		const person = (mac, extra) => {
			const k = known[mac] || {}, ip = k.ip || table[mac]?.ip;

			return Object.assign({
				id: mac, mac, ip, expires: k.expires,
				name: (k.name || '').replace(/\..*$/, '') || ip || mac
			}, extra);
		};
		const byName = (a, b) => L.naturalCompare(a.name, b.name) || L.naturalCompare(a.id, b.id);

		const out = Object.values(devs).filter((d) =>
			(d.devtype == 'dsa' || d.devtype == 'ethernet') && !d.wireless && d.link?.carrier &&
			d.master && d.name != wan?.l3_device && !parents.includes(d.name)
		).sort((a, b) => L.naturalCompare(a.name, b.name)).map((d) => ({
			id: 'dev:' + d.name, dev: d.name, name: d.name, wired: true, speed: d.link.speed,
			note: d.link.speed > 0 ? (d.link.speed >= 1000 ? d.link.speed / 1000 + ' GbE' : d.link.speed + ' M') : _('Connected'),
			hosts: Object.keys(table).filter((m) => table[m].dev == d.name).map((m) => person(m, { wired: true })).sort(byName)
		}));

		for (const ap of aps)
			out.push({
				id: 'dev:' + ap.dev, dev: ap.dev, name: ap.ssid, note: BANDS[ap.band] || 'Wi-Fi',
				hosts: (ap.stations || []).map((st) => person(st.mac.toLowerCase(), { station: st })).sort(byName)
			});

		/* small groups first, so one crowded switch cannot push the rest out */
		let room = MAX_HOSTS, left = out.length;

		for (const grp of out.slice().sort((a, b) => a.hosts.length - b.hosts.length)) {
			grp.total = grp.hosts.length;
			grp.hosts = grp.hosts.slice(0, Math.max(1, Math.floor(room / left--)));
			room -= grp.hosts.length;
		}

		return out;
	},

	/* one traffic history per item on the map, always as seen by the device:
	 * rx = towards it, tx = from it */
	measure(now, dt, old, stations) {
		const push = (id, r) => {
			const h = this.hists[id] ||= [];

			h.push({ t: now, rx: r.rx, tx: r.tx, all: r.rx + r.tx });

			while (h.length > 2 && h[1].t < now - WINDOW - LAG - 2)
				h.shift();
		};
		const wan = this.rates[this.model.wan?.l3_device] || { rx: 0, tx: 0 };

		push('net', wan);
		push('gw', wan);

		for (const grp of this.groups()) {
			const r = this.rates[grp.dev] || { rx: 0, tx: 0 }, total = { rx: r.tx, tx: r.rx };

			push(grp.id, total);

			for (const host of grp.hosts) {
				const a = old[host.mac], b = stations[host.mac];

				/* alone on its port or network: the port's counters are its own */
				if (grp.total == 1)
					push(host.id, total);
				else if (a && b)
					push(host.id, {
						rx: Math.max(0, b.tx.bytes - a.tx.bytes) * 8 / dt,
						tx: Math.max(0, b.rx.bytes - a.rx.bytes) * 8 / dt
					});
			}
		}

		const bands = {};

		for (const ap of this.model.aps) {
			const r = this.rates[ap.dev] || { rx: 0, tx: 0 }, b = bands[ap.band] ||= { rx: 0, tx: 0 };

			b.rx += r.tx;
			b.tx += r.rx;
		}

		for (const b in bands)
			push('band:' + b, bands[b]);

		for (const id in this.hists)
			if (this.hists[id][this.hists[id].length - 1].t < now - WINDOW * 2)
				delete this.hists[id];
	},

	signalColor(dbm) {
		return lib.css(lib.signal(dbm));
	},

	drawTopo() {
		const w = this.topo.clientWidth;

		if (!this.model)
			return;

		const list = this.groups();

		/* map hidden: the Internet tile still shows what is picked elsewhere */
		if (!w) {
			this.links = [];
			this.boxes = {};
			this.topoKey = null;
			this.inspect(list);
			return;
		}

		const key = JSON.stringify([ w, !!this.model.wan, list.map((g) => [ g.id, g.name, g.note, g.total, g.hosts.map((h) => [ h.id, h.name ]) ]) ]);

		/* same picture: only the traffic and signal change */
		if (key != this.topoKey) {
			this.topoKey = key;
			this.layout(w, list);
		}

		const top = this.ceiling(), signal = {};

		list.forEach((g) => g.hosts.forEach((h) => { signal[h.id] = h.station?.signal; }));

		for (const l of this.links) {
			const h = this.hists[l.id], r = h?.[h.length - 1];

			l.down.bits = r?.rx || 0;
			l.up.bits = r?.tx || 0;
			l.path.style.strokeWidth = (1.5 + 6 * this.level(Math.max(l.down.bits, l.up.bits), top)).toFixed(1);

			if (signal[l.id] != null)
				l.path.style.stroke = this.signalColor(signal[l.id]);

			if (l.shared && !r) {
				l.label.textContent = _('shared', 'map');
				l.label2.textContent = _('port', 'map');
			}
			else {
				l.label.textContent = '↓ ' + short(l.down.bits);
				l.label2.textContent = '↑ ' + short(l.up.bits);
			}
		}

		this.inspect(list);
	},

	layout(w, list) {
		const narrow = w < 560;
		const rows = Math.max(1, list.reduce((n, g) => n + Math.max(1, g.hosts.length + (g.total > g.hosts.length ? 1 : 0)), 0));
		const row = narrow ? 56 : Math.max(60, Math.min(104, 440 / rows));
		const head = narrow ? 70 : 0, h = Math.max(narrow ? 0 : 250, rows * row) + head;
		const root = svg('svg', { width: w, height: h, viewBox: '0 0 %d %d'.format(w, h), role: 'group', 'aria-label': _('Network map') });
		const wires = root.appendChild(svg('g', {})), dots = root.appendChild(svg('g', {})), nodes = root.appendChild(svg('g', {}));
		const bw = narrow ? (w - 64) / 2 : Math.min(140, w * .178), bh = 48;

		const x4 = w - bw / 2 - 1, x1 = bw / 2 + 1;
		const x2 = narrow ? 18 + bw / 2 : x1 + (x4 - x1) * .31, x3 = narrow ? x2 : x1 + (x4 - x1) * .65;

		this.links = [];
		this.dots = dots;
		this.boxes = {};

		const box = (id, x, y, name, note, color) => {
			const pick = (ev) => {
				ev.preventDefault();
				this.sel = id;
				this.drawTopo();
				this.paint();
			};
			const n = svg('g', { 'class': 'ae-node', tabindex: 0, role: 'button', 'aria-label': name });
			const chars = Math.floor((bw - 10) / 6.7);

			n.appendChild(svg('title', {}, name));
			n.appendChild(svg('rect', { x: x - bw / 2, y: y - bh / 2, width: bw, height: bh, rx: 10, stroke: color }));
			n.appendChild(svg('text', { x, y: y - (note == null ? 5 : 10), fill: color }, clip(name, chars)));

			if (note != null)
				n.appendChild(svg('text', { x, y: y + 3, 'class': 'ae-note' }, clip(note, chars)));

			n.addEventListener('click', pick);
			n.addEventListener('keydown', (ev) => { if (ev.key == 'Enter' || ev.key == ' ') pick(ev); });
			nodes.appendChild(n);
			this.boxes[id] = n;

			return n;
		};

		const link = (id, d, node, x, y, opts) => {
			const path = wires.appendChild(svg('path', { d, 'class': 'ae-wire' }));
			const label = node.appendChild(svg('text', { x: x - bw * .23, y, 'class': 'ae-rate', style: 'fill:' + DOWN }));
			const label2 = node.appendChild(svg('text', { x: x + bw * .23, y, 'class': 'ae-rate', style: 'fill:' + UP }));

			this.links.push(Object.assign({
				id, path, label, label2, len: 0, max: 5,
				down: { bits: 0, dots: [], pos: 0 }, up: { bits: 0, dots: [], pos: 0 }
			}, opts));
		};
		const curve = (ax, ay, bx, by) => `M${ax} ${ay} C${(ax + bx) / 2} ${ay} ${(ax + bx) / 2} ${by} ${bx} ${by}`;

		const wan = this.model.wan, cy = narrow ? 26 : h / 2, nx = narrow ? x4 : x1;
		const name = document.querySelector('.ae-brand strong')?.textContent || _('Router');

		box('gw', x2, cy, name, _('router'), UP);

		const net = box('net', nx, cy, _('Internet'), wan ? _('Connected') : _('down', 'link'), wan ? DOWN : ROSE);

		/* drawn from the Internet side, so "down" runs towards the router */
		link('net', narrow ? curve(nx - bw / 2, cy, x2 + bw / 2, cy) : curve(nx + bw / 2, cy, x2 - bw / 2, cy), net, nx, cy + 17);

		let at = 0;

		for (const grp of list) {
			const extra = grp.total > grp.hosts.length ? 1 : 0, n = Math.max(1, grp.hosts.length + extra);
			const gy = head + (at + n / 2) * row;

			const gn = box(grp.id, x3, gy, grp.name, '%s • %d'.format(grp.note, grp.total), grp.wired ? lib.css('violet') : AMBER);
			const left = x3 - bw / 2;

			link(grp.id, narrow
				? `M${left} ${cy} Q5 ${cy} 5 ${cy + 14} V${gy - 14} Q5 ${gy} ${left} ${gy}`
				: curve(x2 + bw / 2, cy, left, gy), gn, x3, gy + 17);

			grp.hosts.forEach((host, i) => {
				const y = head + (at + i + .5) * row;
				const hn = box(host.id, x4, y, host.name, host.ip || '', lib.css('text'));

				link(host.id, curve(x3 + bw / 2, gy, x4 - bw / 2, y), hn, x4, y + 17, { max: 3, shared: grp.wired && grp.total > 1 });
			});

			if (extra)
				nodes.appendChild(svg('text', { x: x4, y: head + (at + n - .5) * row, 'class': 'ae-rate', style: 'fill:var(--ae-muted)' }, _('+%d more').format(grp.total - grp.hosts.length)));

			at += n;
		}

		this.topo.replaceChildren(root);

		/* walk each path once; animating then needs no SVG geometry calls */
		for (const l of this.links) {
			l.len = l.path.getTotalLength();
			l.pts = Array.from({ length: 65 }, (_, i) => l.path.getPointAtLength(l.len * i / 64));
		}
	},

	/* details of whatever is selected on the map */
	inspect(list) {
		if (![ 'net', 'gw' ].includes(this.sel) && !list.some((g) => g.id == this.sel || g.hosts.some((h) => h.id == this.sel)))
			this.sel = 'net';

		for (const id in this.boxes)
			this.boxes[id].classList.toggle('sel', id == this.sel);

		const { wan, aps } = this.model, id = this.sel;
		const size = (b) => '%1024.1mB'.format(b);
		let title = '', tag = '', color = '', rows = [], href = null, action = '';

		const grp = list.find((g) => g.id == id);
		const owner = list.find((g) => g.hosts.some((h) => h.id == id));
		const host = owner?.hosts.find((h) => h.id == id);

		if (host) {
			const st = host.station;

			title = host.name;
			tag = owner.name;
			rows = [ [ 'IP', host.ip ], [ 'MAC', host.mac.toUpperCase() ] ];

			if (st) {
				const word = st.signal >= -60 ? _('strong') : st.signal >= -70 ? _('fair') : _('weak');

				color = this.signalColor(st.signal);
				rows.push(
					[ _('Signal'), '%d dBm (%s)'.format(st.signal, word), color ],
					[ _('Link rate'), '↓ %d / ↑ %d Mbit/s'.format((st.tx.rate || 0) / 1000, (st.rx.rate || 0) / 1000) ],
					[ _('Connected'), '%t'.format(st.connected_time || 0) ],
					[ _('Since joining'), '↓ %s  ↑ %s'.format(size(st.tx.bytes), size(st.rx.bytes)) ]);
			}
			else {
				rows.push([ _('Connection'), _('cable, %s').format(owner.note) ]);

				if (owner.total > 1)
					rows.push([ _('Traffic'), _('counted for the whole port (%d devices)').format(owner.total) ]);
			}

			if (host.expires > 0)
				rows.push([ _('Lease left'), '%t'.format(host.expires) ]);

			/* static leases are the first thing on that page */
			href = L.url('admin/network/dhcp');
			action = _('Reserve address');
		}
		else if (grp) {
			const d = this.model.devs[grp.dev], ap = aps.find((a) => a.dev == grp.dev);

			title = grp.name;
			tag = grp.note;
			rows = [ [ _('Device'), grp.dev ], [ _('Devices on it'), String(grp.total) ] ];

			if (ap?.channel)
				rows.push([ _('Channel'), '%s (%s)'.format(ap.channel, ap.htmode || '?') ]);

			if (d?.stats)
				rows.push([ _('Total'), '↓ %s  ↑ %s'.format(size(d.stats.tx_bytes), size(d.stats.rx_bytes)) ]);

			href = L.url(grp.wired ? 'admin/network/network' : 'admin/network/wireless');
			action = grp.wired ? _('Interface settings') : _('Wireless settings');
		}
		else {
			const lan = this.model.ifaces.find((i) => i.interface == 'lan');
			const v4 = (i) => i?.['ipv4-address']?.[0]?.address;
			const d = this.model.devs[wan?.l3_device];

			title = id == 'gw' ? (document.querySelector('.ae-brand strong')?.textContent || _('Router')) : _('Internet');
			tag = id == 'gw' ? _('router') : (wan ? wan.interface : _('down', 'link'));
			rows = id == 'gw'
				? [ [ _('LAN address'), v4(lan) ], [ _('Wi-Fi clients'), String(aps.reduce((n, a) => n + a.stations.length, 0)) ], [ _('Speed shown'), _('Internet traffic') ] ]
				: [ [ _('Public IP'), v4(wan) ], [ _('Gateway'), wan?.route?.find((r) => r.mask == 0)?.nexthop ], [ 'DNS', (wan?.['dns-server'] || []).join(', ') ],
					[ _('Connected'), wan ? '%t'.format(wan.uptime) : null ],
					[ _('Link'), d?.link?.speed > 0 ? d.link.speed / 1000 + ' Gbps' : null ],
					[ _('Total'), d?.stats ? '↓ %s  ↑ %s'.format(size(d.stats.rx_bytes), size(d.stats.tx_bytes)) : null ] ];
			href = L.url(id == 'gw' ? 'admin/system/system' : 'admin/network/network');
			action = id == 'gw' ? _('System settings') : _('Interface settings');
		}

		/* the Internet tile is gauge plus facts; other items add their history */
		this.miniBox.hidden = (id == 'net' || id == 'gw');
		this.head.replaceChildren(E('strong', {}, [ title ]), E('span', { 'class': 'ae-tag' }, [ tag ]));
		this.info.replaceChildren(
			E('dl', {}, rows.filter((r) => r[1]).map((r) => [
				E('dt', {}, [ r[0] ]), E('dd', r[2] ? { 'style': 'color:' + r[2] } : {}, [ r[1] ])
			]).flat()),
			...(href ? [ E('a', { 'href': href }, [ action + ' ›' ]) ] : []));
	},

	/* dots per direction and their speed follow the measured rate */
	animate(t) {
		requestAnimationFrame((n) => this.animate(n));

		const dt = Math.min(100, t - (this.last || t));

		if (this.motion)
			this.paint();

		this.blink(dt / 1000);

		this.last = t;

		for (const l of this.links) {
			for (const [ flow, color, dir ] of [ [ l.down, DOWN, 1 ], [ l.up, UP, -1 ] ]) {
				const level = flow.bits < 500 ? 0 : Math.min(1, Math.log10(flow.bits / 500) / 6);
				const want = (!this.motion || !level) ? 0 : 1 + Math.round(level * l.max);

				while (flow.dots.length < want)
					flow.dots.push(this.dots.appendChild(svg('circle', { r: 2.8, fill: color, 'class': 'ae-dot' })));

				while (flow.dots.length > want)
					flow.dots.pop().remove();

				if (!want)
					continue;

				flow.pos = (flow.pos + dt * (45 + level * 190) / 1000 / l.len) % 1;

				flow.dots.forEach((dot, i) => {
					const p = (flow.pos + i / want) % 1, q = (dir > 0 ? p : 1 - p) * 64;
					const k = Math.min(63, Math.floor(q)), a = l.pts[k], b = l.pts[k + 1];

					dot.setAttribute('cx', (a.x + (b.x - a.x) * (q - k)).toFixed(1));
					dot.setAttribute('cy', (a.y + (b.y - a.y) * (q - k) - dir * 2.5).toFixed(1));
				});
			}
		}
	}
});
