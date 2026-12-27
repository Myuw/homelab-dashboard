// Homelab door panel: rendering and interaction.
// Target: Android WebView 106 at 1280×800, DPR 1 (landscape display). Plain ES2020, no framework.
(function () {
  'use strict';
  var C = window.PANEL_CONFIG;
  var T = window.I18N[C.lang] || window.I18N.en;
  var ICONS = window.ICONS;
  var forecastInterval = 30 * 60000;

  var $ = function (s) { return document.querySelector(s); };
  var ha = null;
  var demo = false;
  var ui = {
    sheet: null,           // { kind: 'arm'|'disarm', mode, code, error, busy }
    tk: { code: '', error: '', busy: false }, // keypad inside a takeover
    doorbellUntil: 0,
    doorbellSeen: 0,
    ambient: false,
    lastTouch: Date.now(),
    lastMinute: -1,
    toastTimer: null,
    status: 'connecting'
  };

  // ------------------------------------------------------------ helpers
  function t(key, vars) {
    var s = T[key] != null ? T[key] : key;
    if (vars) Object.keys(vars).forEach(function (k) { s = s.replace('{' + k + '}', vars[k]); });
    return s;
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function icon(name, size, cls) {
    size = size || 24;
    return '<svg class="i ' + (cls || '') + '" width="' + size + '" height="' + size + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICONS[name] || '') + '</svg>';
  }
  // The frame may have no reliable clock of its own (no internet, no RTC): use HA's time.
  function nowMs() { return Date.now() + (ha && ha.clockOffset ? ha.clockOffset : 0); }
  function st(id) { return id && ha ? ha.states[id] : null; }
  function bad(s) { return !s || s.state === 'unavailable' || s.state === 'unknown'; }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function hm(d) { return pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function ago(ms) {
    var m = Math.round((nowMs() - ms) / 60000);
    if (m < 1) return t('justNow');
    if (m < 60) return t('minAgo', { n: m });
    var h = Math.round(m / 60);
    if (h < 24) return t('hAgo', { n: h });
    return t('dAgo', { n: Math.round(h / 24) });
  }
  function mmss(s) { s = Math.max(0, Math.ceil(s)); return Math.floor(s / 60) + ':' + pad(s % 60); }
  function remaining(a) {
    if (!a) return null;
    var at = a.attributes || {};
    if (at.expiration) { var x = Date.parse(at.expiration); if (!isNaN(x) && x > a.last_changed) return (x - nowMs()) / 1000; }
    if (at.delay) return (a.last_changed + at.delay * 1000 - nowMs()) / 1000;
    if (a.state === 'pending' && C.entryDelayFallback) return (a.last_changed + C.entryDelayFallback * 1000 - nowMs()) / 1000;
    return null;
  }

  // ------------------------------------------------------------ boot
  async function boot() {
    fit();
    window.addEventListener('resize', fit);
    var token = null;
    if (location.hash.includes('token=')) history.replaceState(null, '', location.pathname);
    var secure = location.protocol === 'https:' && (!C.haUrl || C.haUrl === location.origin);
    if (secure) {
      try { token = localStorage.getItem('hs_token'); } catch (e) {}
    }
    demo = window.PANEL_DEMO || location.hash === '#demo';
    if (window.frameAuth) {
      token = await window.frameAuth.start();
      if (!token && !demo) return;
    } else if (!token && !demo) return showSetup(secure);
    ha = demo ? new window.HAMock() : new window.HAClient(C.haUrl, token);
    document.body.classList.toggle('is-demo', !!demo);
    ha.onStatus(function (s, detail) { ui.status = s; renderBanner(detail);
      renderAmbient();
      if (s === 'connected') { loadForecast(); loadMotion(); }
      if (s === 'disconnected' || s === 'auth_invalid') {
        ui.checkVacuum?.();
        if (ui.sheet && ['arm','disarm'].includes(ui.sheet.kind)) ui.sheet = null;
        ui.tk = { code: '', error: '', busy: false };
        renderAll();
      }
      if (s === 'auth_invalid') {
        if (window.frameAuth) return window.frameAuth.rejected();
        try { localStorage.removeItem('hs_token'); } catch (e) {}
        showSetup(secure, true);
      } });
    setInterval(loadForecast, forecastInterval);
    ha.onChange(onChange);
    if (!demo) window.PanelSensors.apply();
    ha.start(entityList());

    document.addEventListener('pointerdown', onTouch, true);
    document.addEventListener('click', onClick);
    setInterval(tick, 1000);
    tick();
    renderAll();
  }

  function fit() {
    var s = Math.min(window.innerWidth / 1280, window.innerHeight / 800);
    var stage = $('#stage');
    if (Math.abs(s - 1) < 0.01) { stage.style.transform = ''; stage.style.left = stage.style.top = '0'; return; }
    stage.style.transform = 'scale(' + s + ')';
    stage.style.left = Math.max(0, (window.innerWidth - 1280 * s) / 2) + 'px';
    stage.style.top = Math.max(0, (window.innerHeight - 800 * s) / 2) + 'px';
  }

  function entityList() {
    var ids = [C.alarm, C.door, C.doorbell, C.weather, C.weatherFallback, C.nextRain, C.rainProbability, C.vacuum];
    ((C.transit && C.transit.lines) || []).forEach(function (L) { ids.push(L.departures, L.traffic); });
    if (C.peephole) ids.push(C.peephole.image, C.peephole.motion, C.peephole.battery);
    (C.covers || []).forEach(function (c) { ids.push(c.entity); });
    (C.lights || []).forEach(function (c) { ids.push(c.entity); });
    return ids.filter(function (x, i) { return x && ids.indexOf(x) === i; });
  }

  function showSetup(secure, rejected) {
    var el = $('#setup');
    el.innerHTML = '<div class="setup-card">' + icon('shield', 56) +
      '<h1>' + t('setupTitle') + '</h1><p>' + t(!secure ? 'https' : rejected ? 'authInvalid' : 'setupBody') + '</p>' +
      (secure ? '<input id="access" type="password" aria-label="Home Assistant token" autocomplete="off">' +
        '<button class="btn btn--big" data-act="connect">' + t('connect') + '</button>' : '') +
      '<button class="btn btn--big" data-act="demo">' + t('tryDemo') + '</button></div>';
    el.classList.add('is-on');
    el.addEventListener('click', function (e) {
      if (secure && e.target.closest('[data-act="connect"]')) {
        var value = $('#access').value.trim();
        if (!value) return;
        try { localStorage.setItem('hs_token', value); }
        catch (err) { el.querySelector('p').textContent = t('storage'); return; }
        $('#access').value = '';
        location.reload();
      }
      if (e.target.closest('[data-act="demo"]')) { location.hash = 'demo'; location.reload(); }
    });
  }

  // ------------------------------------------------------------ state changes
  var firstLoad = true;
  // Keep the most recent rising edge. An off transition or a late history response
  // must never replace a newer live detection.
  function rememberMotion(ms) {
    if (Number.isFinite(ms) && ms > (ui.motionAt || 0) && ms <= nowMs() + 60000) ui.motionAt = ms;
  }
  async function loadMotion() {
    var id = C.peephole && C.peephole.motion;
    if (!id) return;
    ui.motionHistory = 'loading';
    try {
      if (demo) rememberMotion(ha.motionAt);
      else {
        // Reconnects need only the gap, with overlap for delayed recorder writes.
        var now = nowMs();
        var start = now - 7 * 86400000;
        if (ui.historyThrough <= now) start = Math.max(start, ui.historyThrough - 60000);
        var result = await ha.send({
          type: 'history/history_during_period', entity_ids: [id],
          start_time: new Date(start).toISOString(),
          include_start_time_state: false, significant_changes_only: true, no_attributes: true
        });
        for (var item of result[id] || []) {
          if (item.s === 'on') rememberMotion((item.lc || item.lu) * 1000);
        }
        ui.historyThrough = now;
      }
      ui.motionHistory = 'ready';
    } catch (e) { ui.motionHistory = 'error'; }
    if (!ui.ambient) renderTiles();
  }
  function onChange(ids) {
    var wasAmbient = ui.ambient;
    if (ids.includes(C.vacuum)) ui.checkVacuum?.();
    // Keep the last good poll for estimates even while the clock hides the trains.
    for (var line of C.transit?.lines || []) {
      if (!ids.includes(line.departures)) continue;
      var dep = st(line.departures);
      if (!bad(dep) && Array.isArray(dep.attributes?.MonitoredStopVisit)) lastDepartures.set(line.departures, dep);
    }
    var motion = C.peephole && st(C.peephole.motion);
    if (motion && motion.state === 'on') rememberMotion(motion.last_changed);
    var db = st(C.doorbell);
    if (!bad(db) && ids.includes(C.doorbell)) {
      var press = Date.parse(db.state), now = nowMs();
      var until = press + (C.doorbellSeconds || 45) * 1000;
      // The panel clock can lag HA by a fraction of a second.
      if (press > ui.doorbellSeen && press <= now + 1000) {
        ui.doorbellSeen = press;
        if (!firstLoad && now < until) {
          ui.doorbellUntil = until;
          wake();
        }
      }
    }
    var a = st(C.alarm);
    if (a && ids.indexOf(C.alarm) > -1 && (a.state === 'pending' || a.state === 'triggered')) wake();
    if (ui.sheet && !ui.sheet.waiting && ['arm','disarm'].includes(ui.sheet.kind) &&
        (bad(a) || (ui.sheet.kind === 'arm') !== (a.state === 'disarmed'))) ui.sheet = null;
    if (a && ids.indexOf(C.alarm) > -1 && ui.sheet && ui.sheet.waiting) settleSheet(a);
    if (a && ids.indexOf(C.alarm) > -1 && ui.tk.waiting && a.state !== ui.tk.waitingFrom) { ui.tk = { code: '', error: '', busy: false }; }
    firstLoad = false;
    if (ui.status === 'connected' && (ids.includes(C.weather) || ids.includes(C.weatherFallback))) {
      var source = weatherId();
      if (bad(st(source))) ui.weatherId = null;
      else if (source !== ui.weatherId) loadForecast();
    }
    if (!ui.ambient || [C.alarm, C.door, C.weather, C.weatherFallback, C.nextRain, C.rainProbability].some(id => ids.includes(id)))
      renderAll(wasAmbient ? null : ids);
  }

  // ------------------------------------------------------------ render
  function setMarkup(el, html) {
    if (el._markup === html) return;
    el.innerHTML = html;
    el._markup = html;
  }

  function renderAll(ids) {
    if (ui.ambient) return renderAmbient();
    // Replacing a pressed button before pointer-up loses the click.
    var alarmChanged = !ids || ids.includes(C.alarm);
    if (alarmChanged || ids.includes(C.doorbell) || ids.includes(C.peephole?.image)) renderTakeover();
    if (alarmChanged) renderAlarm();
    if (alarmChanged || !['arm','disarm'].includes(ui.sheet?.kind)) renderSheet();
    renderAmbient();
    if (!ids || C.transit?.lines?.some(l => ids.includes(l.departures) || ids.includes(l.traffic))) renderTransit();
    if (!ids || [C.weather, C.weatherFallback, C.nextRain, C.rainProbability].some(id => ids.includes(id))) renderForecast();
    renderTiles();
  }

  function alarmLook(a) {
    var s = a ? a.state : 'unavailable';
    if (s === 'disarmed') return { cls: 'is-off', icon: 'shieldOff', label: t('st_disarmed') };
    if (s === 'arming') return { cls: 'is-arming', icon: 'shield', label: t('st_arming') };
    if (s === 'pending') return { cls: 'is-pending', icon: 'shieldAlert', label: t('st_pending') };
    if (s === 'triggered') return { cls: 'is-alert', icon: 'shieldAlert', label: t('st_triggered') };
    if (/^armed_/.test(s)) return { cls: 'is-armed', icon: 'shieldCheck', label: esc(t('st_' + s)) };
    return { cls: 'is-unknown', icon: 'shield', label: t('st_unavailable') };
  }

  function renderAlarm() {
    var a = st(C.alarm), L = alarmLook(a), el = $('#alarm');
    var sub = '', action = '';
    if (a && !bad(a)) {
      var who = a.attributes?.changed_by;
      if (typeof who !== 'string') who = '';
      if (/^keypad$/i.test(who.trim())) who = 'code';
      var by = who ? ' · ' + t('by', { who: esc(who) }) : '';
      sub = t('since', { t: hm(new Date(a.last_changed)) }) + by;
      if (a.state === 'disarmed') {
        if (C.armModes?.length !== 0) action = '<button class="btn btn--big btn--arm" data-act="arm">' + icon('shield', 30) + t('arm') + '</button>';
      } else action = '<button class="btn btn--big btn--disarm" data-act="disarm">' + icon('shieldOff', 30) + (a.state === 'arming' ? t('cancel') : t('disarm')) + '</button>';
      if (a.state === 'arming') {
        var r = remaining(a);
        var mode = a.attributes?.arm_mode;
        sub = (typeof mode === 'string' && mode ? esc(t('mode_' + mode.replace('armed_', ''))) + ' · ' : '') + (r != null ? '<span class="num" data-count="alarm">' + t('leavingIn', { t: mmss(r) }) + '</span>' : '');
      }
    }
    el.className = 'alarm ' + L.cls;
    el.innerHTML = '<div class="alarm-top"><span class="label">' + t('alarm') + '</span></div>' +
      '<div class="alarm-mid">' + icon(L.icon, 88, 'alarm-icon') + '<b class="alarm-state">' + L.label + '</b>' +
      '<span class="alarm-sub">' + sub + '</span></div>' + action;
  }

  function tileHtml(o) {
    var tag = o.action ? 'button' : 'div';
    var action = o.action ? ' data-act="' + o.action + '" aria-haspopup="dialog"' : '';
    return '<' + tag + ' class="tile ' + (o.cls || '') + '"' + action + '>' +
      '<span class="tile-head">' + icon(o.icon, 26) + '<span class="label">' + o.name + '</span></span>' +
      '<b class="tile-state">' + o.state + '</b>' +
      '<span class="tile-sub">' + (o.sub || '') + '</span>' + (o.actions || '') + '</' + tag + '>';
  }

  function doorReading() {
    var d = ui.status === 'connected' && st(C.door);
    var closed = d?.state === 'off', open = d?.state === 'on';
    return {
      closed:closed, icon:open ? 'doorOpen' : 'door',
      label:closed ? t('closed') : open ? t('open') : t('st_unavailable'),
      changed:(open || closed) && d.last_changed > 0 ? d.last_changed : null
    };
  }

  function renderTiles() {
    var out = [];
    // front door
    function sensorStatus(sensor) {
      if (ui.status !== 'connected') return t('offline');
      if (!sensor) return C.lang === 'fr' ? 'À configurer' : 'Not mapped';
      return sensor.state === 'unknown' ? t('st_unknown') : t('st_unavailable');
    }
    var d = doorReading();
    if (C.door) out.push(tileHtml({
      action:'doorInfo', icon:d.icon, name:t('door'), state:d.label,
      sub:d.changed ? ago(d.changed) : '', cls:d.closed ? '' : 'is-warn'
    }));
    // peephole
    if (C.peephole && (C.peephole.motion || C.peephole.battery || C.doorbell)) {
      var motion = st(C.peephole.motion), pb = st(C.peephole.battery);
      var battery = !bad(pb) && String(pb.state).trim() !== '' && +pb.state >= 0 && +pb.state <= 100 ? Math.round(+pb.state) : null;
      var active = motion && motion.state === 'on';
      var when = bad(motion) ? sensorStatus(motion) : ui.motionHistory === 'error' ? t('st_unavailable')
        : ui.motionHistory === 'ready' ? t('noMotion') : '…';
      if (ui.motionAt) {
        var stamp = new Date(ui.motionAt);
        var day = localDay(ui.motionAt) === localDay(nowMs()) ? '' : stamp.getDate() + ' ' + T.months[stamp.getMonth()].slice(0,3) + ' · ';
        when = day + hm(stamp) + ' · ' + (active ? t('motionActive') : ago(ui.motionAt));
      }
      var detail = battery === null ? t('noBattery') : t('battery', {n: battery});
      if (bad(motion) && ui.motionAt) detail += ' · ' + sensorStatus(motion);
      out.push(tileHtml({
        action:demo ? null : 'sensors', icon: 'eye', name: t('peephole'), state: when, sub: detail,
        cls: 'entrance' + ((battery !== null && battery < 20) || bad(motion) ? ' is-warn' : active ? ' is-active' : '')
      }));
    }
    // vacuum
    if (C.vacuum) {
      var v = st(C.vacuum);
      if (v) {
        var vs = bad(v) ? t('offline') : (T['v_' + v.state] || esc(v.state));
        var vb = v.attributes.battery_level;
        var canStart = ['docked', 'idle', 'paused'].includes(v.state);
        var actions = '';
        if (ui.vacuum) vs = t(ui.vacuum);
        else if (!bad(v)) {
          if (canStart) actions += '<button class="btn" data-act="vac" data-s="start">' + icon('play', 22) + t('start') + '</button>';
          if (!['docked', 'returning'].includes(v.state)) actions += '<button class="btn" data-act="vac" data-s="return_to_base">' + icon('home', 22) + t(canStart ? 'dock' : 'stopDock') + '</button>';
        }
        out.push(tileHtml({
          icon: 'vacuum', name: t('vacuum'), state: vs, sub: vb != null ? t('battery', { n: esc(vb) }) : '',
          cls: v.state === 'error' ? 'is-warn' : !bad(v) && (ui.vacuum || !canStart) ? 'is-active' : '',
          actions: actions && '<div class="tile-actions">' + actions + '</div>'
        }));
      }
    }
    // covers
    (C.covers || []).forEach(function (c) {
      var x = st(c.entity);
      if (!x) return;
      var pos = x.attributes.current_position;
      out.push(tileHtml({
        icon: 'blinds', name: esc(c.name), state: bad(x) ? t('offline') : (T['cover_' + x.state] || esc(x.state)),
        sub: pos != null && pos > 0 && pos < 100 ? pos + '%' : '',
        actions: bad(x) ? '' : '<div class="tile-actions tile-actions--3">' +
          '<button class="btn btn--icon" data-act="cover" data-s="open_cover" data-e="' + c.entity + '">' + icon('up', 26) + '</button>' +
          '<button class="btn btn--icon" data-act="cover" data-s="stop_cover" data-e="' + c.entity + '">' + icon('stop', 22) + '</button>' +
          '<button class="btn btn--icon" data-act="cover" data-s="close_cover" data-e="' + c.entity + '">' + icon('down', 26) + '</button></div>'
      }));
    });
    // lights
    (C.lights || []).forEach(function (c) {
      var x = st(c.entity);
      if (!x) return;
      out.push('<button class="tile tile--btn' + (x.state === 'on' ? ' is-lit' : '') + '" data-act="light" data-e="' + c.entity + '"' + (bad(x) ? ' disabled' : '') + '>' +
        '<div class="tile-head">' + icon('bulb', 26) + '<span class="label">' + esc(c.name) + '</span></div>' +
        '<b class="tile-state">' + (bad(x) ? t('offline') : x.state === 'on' ? t('on') : t('off')) + '</b><span class="tile-sub"></span></button>');
    });
    setMarkup($('#tiles'), out.join(''));
  }


  // ------------------------------------------------------------ transit (PRIM SIRI Lite + Navitia line_reports)
  function sv(x) { // SIRI Lite values come as {value} or [{value}]
    if (x == null) return '';
    if (Array.isArray(x)) return x.length ? sv(x[0]) : '';
    if (typeof x === 'object') return x.value != null ? String(x.value) : '';
    return String(x);
  }
  var lastDepartures = new Map();
  function lineTrains(L, s) {
    if (bad(s) || !Array.isArray(s.attributes?.MonitoredStopVisit)) return null;
    var re = L.destinations ? new RegExp(L.destinations, 'i') : null;
    var out = [];
    s.attributes.MonitoredStopVisit.forEach(function (v) {
      var j = v?.MonitoredVehicleJourney;
      if (!j?.MonitoredCall) return;
      var c = j.MonitoredCall;
      // compare the IDFM line code (C00002...) so small format differences don't hide every train
      var want = /C\d{5}/.exec(L.lineRef || ''), got = /C\d{5}/.exec(sv(j.LineRef));
      if (want && got && want[0] !== got[0]) return;
      var dest = sv(c.DestinationDisplay) || sv(j.DestinationName) || sv(j.DirectionName);
      if (re && !re.test(dest)) return;
      if (/^(cancelled|canceled|missed|skipped)$/i.test(c.DepartureStatus) || c.DepartureBoardingActivity === 'noBoarding') return;
      var at = [c.ExpectedDepartureTime, c.ExpectedArrivalTime, c.AimedDepartureTime, c.AimedArrivalTime].map(Date.parse).find(Number.isFinite);
      if (at == null) return;
      var mins = (at - nowMs()) / 60000;
      if (mins < 0 && !(c.VehicleAtStop === true && mins > -0.5)) return;
      out.push({ dest: dest, at: at, mins: mins, atStop: c.VehicleAtStop === true });
    });
    out.sort(function (a, b) { return a.at - b.at; });
    return out;
  }
  var noticeText = new WeakMap();
  function plain(message) {
    if (noticeText.has(message)) return noticeText.get(message);
    var text = message.text;
    try { text = new DOMParser().parseFromString(text, 'text/html').body.textContent || ''; }
    catch (e) { text = text.replace(/<[^>]+>/g, ' '); }
    text = text.replace(/\s+/g, ' ').trim();
    noticeText.set(message, text);
    return text;
  }
  // PRIM also uses service severity codes for station equipment. A mixed
  // notice still matters if it explicitly says trains or stops are affected.
  function trainImpact(effect, text) {
    var msg = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    var equipment = /\b(?:ascenseurs?|elevators?|lifts?|escalators?|escaliers? (?:mecaniques?|roulants?)|tapis roulants?|moving walkways?)\b/.test(msg);
    var stopped = /\b(?:trafic|circulation|service|trains?|metros?)\b[^.!?;]{0,40}\b(?:interrompu\w*|suspendu\w*|suspended|halted|ne circulent pas)\b|interruption (?:du trafic|de la circulation)|\bno (?:trains|service)\b/.test(msg);
    var changed = /\b(?:trafic|circulation|desserte|service|trains?|metros?)\b[^.!?;]{0,40}\b(?:perturb\w*|ralenti\w*|retard\w*|modifi\w*|reduit\w*|disrupted|delayed|cancelled)\b|\b(?:station|gare|arret)s?\b[^.!?;]{0,35}\b(?:non desserv\w*|fermee?s?|closed|skipped)\b|ne marquent pas l.arret|perturbations? (?:du trafic|de la circulation)/.test(msg);
    if (equipment && !stopped && !changed) return null;
    if (stopped || (effect === 'NO_SERVICE' && !equipment)) return 'alert';
    if (changed || /^(REDUCED_SERVICE|SIGNIFICANT_DELAYS|DETOUR|MODIFIED_SERVICE|STOP_MOVED)$/.test(effect)) return 'warn';
    return null;
  }
  function lineIssues(L) {
    var s = st(L.traffic);
    if (bad(s) || !Array.isArray(s.attributes?.disruptions)) return null;
    var active = s.attributes.disruptions.filter(d => d && (!d.status || d.status === 'active'));
    if (active.some(d => d.messages != null && !Array.isArray(d.messages))) return null;
    return active.map(function (d) {
      var eff = (d.severity && d.severity.effect) || '';
      var msgs = d.messages || [], title = '', body = '';
      msgs.forEach(function (m) {
        if (!m || typeof m.text !== 'string') return;
        var types = Array.isArray(m.channel?.types) ? m.channel.types : [];
        if (!title && types.indexOf('title') > -1 && m.text) title = plain(m);
        if (!body && types.indexOf('title') === -1 && m.text) body = plain(m);
      });
      var level = trainImpact(eff, [title, body, d.cause, d.category, d.severity && d.severity.name].join(' '));
      if (!level) return null;
      var partial = /\b(?:entre .+? et|between .+? and)\b/i.test(title + ' ' + body);
      var summary = t(level === 'alert' && !partial ? 'trafficStopped' : 'trafficAffected');
      if (!title) title = (body || (d.severity && d.severity.name) || summary).slice(0, 120);
      return { level: level, summary: summary, title: title, body: body, rank: level === 'alert' ? 2 : 1 };
    }).filter(Boolean)
      .sort(function (a, b) { return b.rank - a.rank; });
  }
  function shortDest(d) { return String(d || '').split(/\s*[-–]\s*(?=[A-Z])/)[0]; }
  function metroStatus(entity) {
    if (ui.status !== 'connected') return t('noData');
    if (!entity) return t('missingSensor');
    return entity.state === 'unknown' ? t('st_unknown') : t('st_unavailable');
  }
  function lineRow(L, i) {
    var dep = st(L.departures), issues = lineIssues(L);
    var trains = lineTrains(L, dep), estimate;
    if (dep?.state === 'unavailable' && ui.status === 'connected') {
      // Bridge one missed two-minute poll. Never carry forward an at-platform flag.
      var prior = lastDepartures.get(L.departures);
      var age = nowMs() - prior?.last_updated;
      if (age >= 0 && age < 4 * 60000) {
        var upcoming = lineTrains(L, prior)?.find(x => x.mins > 0 && !x.atStop);
        if (upcoming) estimate = '<div class="tr-estimate">≈ ' + Math.ceil(upcoming.mins) + ' ' + t('min') +
          '<small>' + t('updated', {t:ago(prior.last_updated)}) + '</small></div>';
      }
    }
    var badge = '<span class="line-badge" style="background:' + esc(L.color) + ';color:' + esc(L.ink || '#fff') + '">' + esc(L.line) + '</span>';
    var dest = L.towards || (trains && trains.length ? shortDest(trains[0].dest) : '');
    var from = esc(L.short || L.station);
    var leg = L.alight ? from + '<i class="tr-arrow">→</i><em class="tr-off">' + esc(L.alight) + '</em>' : from;
    var where = '<div class="tr-where' + (i === (C.transit.lines.length - 1) ? ' is-last' : '') + '"><b>' + leg + '</b><span>' + (dest ? t('towards', { d: esc(dest) }) : '') + '</span></div>';
    var times;
    if (estimate) times = estimate;
    else if (!trains) times = '<div class="tr-times"><span class="tr-more">' + metroStatus(dep) + '</span></div>';
    else if (!trains.length) times = '<div class="tr-times"><span class="tr-more">' + t('noTrains') + '</span></div>';
    else {
      var f = trains[0];
      var first = f.atStop || f.mins < 1 ? '<b class="tr-next tr-next--s">' + (f.atStop ? t('atPlatform') : t('now')) + '</b>'
        : '<b class="tr-next num">' + Math.floor(f.mins) + '<small> ' + t('min') + '</small></b>';
      var more = trains.slice(1, 3).map(x => x.mins < 1 ? '&lt;1' : Math.floor(x.mins)).join(' · ');
      times = '<div class="tr-times">' + first + '<span class="tr-more num">' + (more ? more + ' ' + t('min') : '') + '</span></div>';
    }
    var stale = dep && !bad(dep) && nowMs() - dep.last_updated > 12 * 60000 ? '<em>' + t('updated', { t: ago(dep.last_updated) }) + '</em>' : '';
    var status;
    if (!issues) status = '<div class="tr-status is-unknown">' + icon('info', 20) + '<span>' + metroStatus(st(L.traffic)) + '</span></div>';
    else if (!issues.length) status = '<div class="tr-status is-ok">' + icon('check', 20) + '<span>' + t('trafficOk') + '</span>' + stale + '</div>';
    else {
      var top = issues[0];
      status = '<button class="tr-status is-' + top.level + '" data-act="lineInfo" data-i="' + i + '">' + icon('alert', 20) +
        '<span>' + esc(top.summary) + '</span>' + (issues.length > 1 ? '<em>+' + (issues.length - 1) + '</em>' : '') + '</button>';
    }
    return '<div class="tr-row">' + badge + where + times + status + '</div>';
  }
  // PRIM can run out of departures before the next six-minute HA poll.
  function refreshDisruptedLine(now) {
    if (demo || !window.frameAuth || ui.status !== 'connected') return;
    var minute = now.getHours() * 60 + now.getMinutes();
    var untilPoll = (6 - minute % 6) * 60 - now.getSeconds();
    if (minute < 360 || minute >= 1410 || untilPoll > 180 || untilPoll < 30) return;
    var line = C.transit?.lines?.find(l => l.refreshOnDisruption);
    if (!line || !lineIssues(line)?.length) return;
    var dep = st(line.departures);
    if (!dep || now - dep.last_updated < 90000) return;
    var trains = lineTrains(line, dep);
    if (trains?.some(train => train.at >= +now + (untilPoll + 5) * 1000)) return;
    // Reserve quota before sending, including across reloads and failed requests.
    var day = localDay(+now), block = Math.floor(minute / 6);
    try {
      var budget = JSON.parse(localStorage.getItem('transitRefresh') || 'null');
      if (budget?.day !== day) budget = {day, count:0};
      if (budget.block === block || budget.count >= 72) return;
      localStorage.setItem('transitRefresh', JSON.stringify({day, block, count:budget.count + 1}));
    } catch (e) { return; }
    ha.callService('homeassistant', 'update_entity', {}, line.departures).catch(() => {
      console.warn('Transit refresh failed, waiting for the scheduled poll');
    });
  }
  function renderTransit() {
    var el = $('#transit'), lines = (C.transit && C.transit.lines) || [];
    if (!lines.length) { el.style.display = 'none'; return; }
    setMarkup(el, '<div class="tile-head"><span class="label">' + esc(C.transit.title || t('metro')) + '</span></div>' +
      lines.map(lineRow).join(''));
  }

  // ------------------------------------------------------------ forecast + umbrella
  function weatherId() {
    var primary = st(C.weather), backup = st(C.weatherFallback);
    if ((bad(primary) || !Number.isFinite(primary.attributes?.temperature)) &&
        !bad(backup) && Number.isFinite(backup.attributes?.temperature)) return C.weatherFallback;
    return C.weather;
  }
  async function forecast(type) {
    var first = weatherId();
    var other = first === C.weather ? C.weatherFallback : C.weather;
    for (var id of [first, other]) {
      if (!id || (id === other && bad(st(id)))) continue;
      try {
        var r = await ha.callService('weather', 'get_forecasts', {type:type}, id, true, 7000);
        var rows = (r.response || r)[id]?.forecast;
        if (!Array.isArray(rows)) continue;
        var start = type === 'daily' ? localDay(nowMs()) : nowMs() - 3600000;
        var valid = rows.filter(h => Date.parse(h?.datetime) >= start &&
          (h.condition || Number.isFinite(h.temperature) || Number.isFinite(h.precipitation) || Number.isFinite(h.precipitation_probability)));
        if (valid.some(h => type === 'daily' || Date.parse(h.datetime) > nowMs())) return valid;
      } catch (e) { console.warn('Forecast unavailable', id, type); }
    }
    return [];
  }
  async function loadForecast() {
    if (!ha || !C.weather || ui.status !== 'connected') return;
    ui.weatherId = weatherId();
    var request = ui.forecastRequest = forecast('hourly');
    var rows = await request;
    if (request !== ui.forecastRequest || ui.status !== 'connected') return;
    if (rows.length) {
      ui.forecast = rows;
      ui.forecastAt = nowMs();
    }
    if (ui.ambient) renderAmbient();
    else renderForecast();
  }
  function freshHours() {
    var age = nowMs() - ui.forecastAt;
    return ui.status === 'connected' && age >= 0 && age < 2 * forecastInterval ? ui.forecast : [];
  }
  function highChance(p) {
    return p != null && p >= (C.rainChance ?? 50);
  }
  function isWet(h) {
    return /rain|pouring|hail/.test(h.condition || '') ||
      (h.precipitation != null && h.precipitation >= (C.rainMm || 0.3)) ||
      highChance(h.precipitation_probability);
  }
  function umbrella(f) {
    var unknown = {cls:' is-unknown', icon:'umbrella', label:t('rainUnknown'), detail:t('noData')};
    if (ui.status !== 'connected') return unknown;
    var now = nowMs(), end = now + (C.umbrellaHours || 14) * 3600000;
    var current = st(weatherId());
    function take(detail) {
      return {cls:' is-wet', icon:'umbrella', label:t('umbrellaYes'), detail:detail};
    }
    if (!bad(current) && isWet({condition:current.state})) return take(t('rainNow'));

    // Météo-France returns "unknown" on dry hours and a timestamp when rain is expected.
    var radar = st(C.nextRain);
    if (!bad(radar)) {
      var ref = Date.parse(radar.attributes.forecast_time_ref), rain = Date.parse(radar.state);
      if (ref >= now - 15*60000 && ref <= now + 10*60000 && rain >= ref && rain <= ref + 3600000)
        return take(rain <= now ? t('rainNow') : t('rainFrom', {t:hm(new Date(rain))}));
    }
    var hours = f.filter(function (h) {
      var x = Date.parse(h.datetime);
      return x > now - 3600000 && x <= end &&
        (h.condition || h.precipitation != null || h.precipitation_probability != null);
    });
    var wet = hours.find(isWet);
    var at = wet && new Date(wet.datetime);
    if (wet && +at <= now) return take(t('rainSoon'));

    // The local probability covers several hours, so never assign it to an hourly slot.
    var chance = st(C.rainProbability);
    var p = !bad(chance) && String(chance.state).trim() ? Number(chance.state) : NaN;
    var detail = p >= 0 && p <= 100 ? t('rainChance', {p:Math.round(p)}) : '';
    if (detail && highChance(p)) return take(detail);
    if (wet) return take(t('rainFrom', {t:hm(at)}));
    var light = hours.some(function (h) { return h.precipitation > 0; });
    if (light || (detail && p >= 30))
      return {cls:' is-possible', icon:'umbrella', label:t('umbrellaMaybe'), detail:light ? t('lightRain') : detail};
    if (!hours.length) return unknown;
    return {cls:'', icon:'noUmbrella', label:t('umbrellaNo'), detail:detail || t('lowRisk')};
  }

  function renderForecast() {
    var el = $('#wx');
    if (!C.weather) { el.style.display = 'none'; return; }
    var now = nowMs(), w = st(weatherId()), live = ui.status === 'connected' && !bad(w);
    var f = freshHours();
    var u = umbrella(f);
    // The header uses current observations. Start the strip at the next forecast hour.
    var hours = f.filter(function (h) { return Date.parse(h.datetime) > now; }).slice(0,12);
    var temps = hours.map(function (h) { return h.temperature; }).filter(Number.isFinite);
    var attr = live ? w.attributes : {}, extra = [];
    if (temps.length && Number.isFinite(attr.temperature)) temps.push(attr.temperature);
    var range = temps.length ? t('hiLo', {
      hi:Math.round(Math.max.apply(null,temps)), lo:Math.round(Math.min.apply(null,temps)),
      end:hm(new Date(hours[hours.length - 1].datetime))
    }) : '';
    var condition = live ? esc(T.w[w.state] || w.state) : t('st_unavailable');
    var temp = Number.isFinite(attr.temperature) ? Math.round(attr.temperature) + '°' : '—';
    if (Number.isFinite(attr.wind_speed)) extra.push(t('wind', {v:Math.round(attr.wind_speed), u:esc(attr.wind_speed_unit || 'km/h')}));
    if (Number.isFinite(attr.humidity)) extra.push(t('humidity',{v:Math.round(attr.humidity)}));
    var verdict = '<div class="wx-verdict">' + icon(u.icon,42) +
      '<div><b>' + u.label + '</b><small>' + esc(u.detail) + '</small></div></div>';
    var strip = hours.map(function (h) {
      var d = new Date(h.datetime), p = h.precipitation_probability, mm = h.precipitation;
      var amount = Number.isFinite(p) && p >= 20 ? Math.round(p) + '%' :
        Number.isFinite(mm) && mm >= 0.1 ? Math.round(mm*10)/10 + ' mm' : '';
      return '<div class="fc' + (isWet(h) ? ' is-wet' : '') + (d.getHours() === 0 ? ' is-midnight' : '') + '">' +
        '<span class="fc-t num">' + pad(d.getHours()) + 'h</span>' +
        (W_ICON[h.condition] ? icon(W_ICON[h.condition],30) : '<span>—</span>') +
        '<b class="fc-temp num">' + (Number.isFinite(h.temperature) ? Math.round(h.temperature) + '°' : '—') + '</b>' +
        (amount ? '<span class="fc-r num">' + amount + '</span>' : '') + '</div>';
    }).join('');
    el.className = 'panel wx' + u.cls;
    setMarkup(el, '<div class="wx-top"><div class="wx-current">' +
      (live && W_ICON[w.state] ? icon(W_ICON[w.state],48) : '') +
      '<strong class="num">' + temp + '</strong><div><b>' + condition + '</b><small>' + range + '</small></div></div>' +
      verdict + '<span class="week-link">' + t('week') + ' →</span></div>' +
      '<div class="wx-details"><b>' + (hours.length ? t('hourly') : t('noData')) + '</b>' + extra.join(' · ') + '</div>' +
      (hours.length ? '<div class="fc-strip" style="grid-template-columns:repeat(' + hours.length + ',minmax(0,1fr))">' + strip + '</div>' : ''));
  }

  var W_ICON = { 'clear-night': 'moon', cloudy: 'cloud', fog: 'fog', hail: 'snow', lightning: 'storm', 'lightning-rainy': 'storm', partlycloudy: 'partly', pouring: 'rain', rainy: 'rain', snowy: 'snow', 'snowy-rainy': 'snow', sunny: 'sun', windy: 'wind', 'windy-variant': 'wind', exceptional: 'storm' };
  function ambientWeather() {
    if (!C.weather) return '';
    var w = st(weatherId()), u = umbrella(freshHours());
    var current = '';
    if (ui.status === 'connected' && !bad(w)) {
      var temp = w.attributes.temperature;
      current = '<span>' + icon(W_ICON[w.state] || 'cloud', 38) +
        (Number.isFinite(temp) ? '<b class="num">' + Math.round(temp) + '°</b>' : '') +
        esc(T.w[w.state] || w.state) + '</span>';
    }
    return '<div class="amb-weather">' + current + '<span class="amb-rain' + u.cls + '">' +
      icon(u.icon, 34) + u.label + '</span></div>';
  }

  function localDay(ms) {
    var d = new Date(ms);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  }

  async function openWeek() {
    if (!C.weather) return;
    var s = ui.sheet = {kind: 'week', loading: true};
    var today = localDay(nowMs());
    if (ui.week && ui.week.day === today && nowMs() - ui.week.at < forecastInterval) {
      s.days = ui.week.days;
      s.loading = false;
      renderSheet();
      return;
    }
    renderSheet();
    try {
      var rows = await forecast('daily');
      if (ui.sheet !== s) return;
      var byDay = new Map(), end = new Date(today);
      end.setDate(end.getDate() + 7);
      for (var entry of rows) {
        var date = localDay(Date.parse(entry.datetime));
        if (date >= today && date < +end && !byDay.has(date)) byDay.set(date, entry);
      }
      s.days = Array.from(byDay).sort(function (a,b) { return a[0] - b[0]; });
      if (s.days.length) ui.week = {days: s.days, day: today, at: nowMs()};
    } catch (e) {
      s.days = [];
    } finally {
      s.loading = false;
      if (ui.sheet === s) renderSheet();
    }
  }

  function weekTable(days) {
    var units = st(weatherId())?.attributes || {};
    var values = days.flatMap(function (row) { return [row[1].templow, row[1].temperature]; }).filter(Number.isFinite);
    var min = Math.min(...values), max = Math.max(...values);
    function temp(n) { return Number.isFinite(n) ? Math.round(n) + '°' : '—'; }
    function position(n) { return max > min ? Math.round(100 * (n - min) / (max - min)) : 50; }
    var heading = ['day', 'conditions', 'range', 'precip', 'breeze'].map(function (k) {
      return '<th scope="col">' + t(k) + (k === 'range' && units.temperature_unit ? ' (' + esc(units.temperature_unit) + ')' : '') + '</th>';
    }).join('');
    var rows = days.map(function (row) {
      var date = new Date(row[0]), f = row[1], lo = f.templow, hi = f.temperature;
      var label = row[0] === localDay(nowMs()) ? t('forecast') : T.days[date.getDay()];
      var bar = Number.isFinite(lo) && Number.isFinite(hi) && hi >= lo
        ? '<i style="left:' + position(lo) + '%;right:' + (100 - position(hi)) + '%"></i>' : '';
      var rain = [];
      if (Number.isFinite(f.precipitation_probability)) rain.push(Math.round(f.precipitation_probability) + '%');
      if (Number.isFinite(f.precipitation)) rain.push(Math.round(f.precipitation * 10) / 10 + ' ' + esc(units.precipitation_unit || 'mm'));
      var wind = Number.isFinite(f.wind_speed) ? Math.round(f.wind_speed) + ' ' + esc(units.wind_speed_unit || 'km/h') : '—';
      return '<tr><th scope="row">' + label + '<small>' + date.getDate() + ' ' + T.months[date.getMonth()] + '</small></th>' +
        '<td><div class="week-condition">' + (W_ICON[f.condition] ? icon(W_ICON[f.condition], 34) : '') + esc(T.w[f.condition] || f.condition || '—') + '</div></td>' +
        '<td><div class="week-temp"><span>' + temp(lo) + '</span><div>' + bar + '</div><b>' + temp(hi) + '</b></div></td>' +
        '<td>' + (rain.join(' · ') || '—') + '</td><td>' + wind + '</td></tr>';
    }).join('');
    return '<table class="week-table num"><thead><tr>' + heading + '</tr></thead><tbody>' + rows + '</tbody></table>';
  }

  // full-screen states: alarm triggered > entry delay > doorbell
  function renderTakeover() {
    var a = st(C.alarm), el = $('#takeover');
    var kind = null;
    if (a && a.state === 'triggered') kind = 'triggered';
    else if (a && a.state === 'pending') kind = 'pending';
    else if (ui.doorbellUntil > nowMs()) kind = 'doorbell';
    if (kind !== el._kind && !(el._kind === 'pending' && kind === 'triggered' && !ui.tk.busy))
      ui.tk = { code: '', error: '', busy: false };
    if (!kind) { el.className = 'takeover'; el.innerHTML = ''; el._kind = null; return; }
    if (kind !== 'doorbell') ui.sheet = null;
    el._kind = kind;
    el.className = 'takeover is-on takeover--' + kind;
    if (kind === 'doorbell') {
      var img = C.peephole && C.peephole.image && st(C.peephole.image);
      var src = img && img.attributes.entity_picture ? ha.url(img.attributes.entity_picture) : '';
      if (!src) el.className += ' takeover--noimg';
      el.innerHTML = (src ? '<div class="tk-photo"><img src="' + esc(src) + '" alt=""></div>' : '') +
        '<div class="tk-side">' + icon('bell', 72) + '<h1>' + t('doorbellTitle') + '</h1><p class="num">' + hm(new Date(nowMs())) + '</p>' +
        '<button class="btn btn--big" data-act="dismiss">' + icon('x', 28) + t('close') + '</button></div>';
      return;
    }
    var r = kind === 'pending' ? remaining(a) : null;
    el.innerHTML = '<div class="tk-left">' + icon('shieldAlert', 96) +
      '<h1>' + t(kind + 'Title') + '</h1><p>' + t(kind + 'Sub') + '</p>' +
      (r != null ? '<div class="tk-count num" data-count="tk">' + Math.max(0, Math.ceil(r)) + '</div><span class="label">' + t('secondsLeft') + '</span>' : '') +
      '</div><div class="tk-pad">' + keypad(ui.tk, 'tk') + '</div>';
  }

  function keypad(state, scope) {
    var dots = '';
    for (var i = 0; i < Math.max(4, state.code.length); i++) dots += '<i class="' + (i < state.code.length ? 'is-on' : '') + '"></i>';
    var keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'clear', '0', 'ok'];
    return '<div class="pad' + (state.error ? ' is-error' : '') + (state.busy ? ' is-busy' : '') + '">' +
      '<div class="pad-dots">' + dots + '</div>' +
      '<div class="pad-msg">' + (state.error ? esc(state.error) : '&nbsp;') + '</div>' +
      '<div class="pad-keys">' + keys.map(function (k) {
        if (k === 'clear') return '<button class="key key--fn" data-act="key" data-scope="' + scope + '" data-k="clear">' + icon('back', 30) + '</button>';
        if (k === 'ok') return '<button class="key key--ok" data-act="key" data-scope="' + scope + '" data-k="ok">' + t('ok') + '</button>';
        return '<button class="key num" data-act="key" data-scope="' + scope + '" data-k="' + k + '">' + k + '</button>';
      }).join('') + '</div></div>';
  }

  function renderSheet() {
    var el = $('#sheet'), s = ui.sheet;
    if (s && s.kind === 'sensors') return;
    if (!s) { el.className = 'sheet-layer'; el.innerHTML = ''; return; }
    el.className = 'sheet-layer is-on';
    if (s.kind === 'doorInfo') {
      var door = doorReading(), when = new Date(door.changed);
      el.innerHTML = '<section class="sheet" role="dialog" aria-modal="true" aria-labelledby="door-title">' +
        '<h2 id="door-title">' + t('door') + '</h2>' +
        '<b class="door-reading' + (door.closed ? ' is-closed' : '') + '">' + icon(door.icon,44) + door.label + '</b>' +
        (door.changed ? '<p>' + t('lastChange') + ' · ' + dateLine(when) + ' · ' + hm(when) + '</p>' : '') +
        '<button class="btn" data-act="closeSheet">' + t('close') + icon('x',22) + '</button></section>';
      return;
    }
    if (s.kind === 'week') {
      var content = s.loading ? '<p>' + t('loadingWeek') + '</p>' :
        s.days.length ? weekTable(s.days) : '<p>' + t('noWeek') + '</p><button class="btn" data-act="week">' + t('retry') + '</button>';
      el.innerHTML = '<section class="sheet week" role="dialog" aria-modal="true" aria-labelledby="week-title">' +
        '<header><h2 id="week-title">' + t('weekly') + '</h2><button class="btn" data-act="closeSheet">' +
        t('close') + icon('x', 22) + '</button></header>' + content + '</section>';
      return;
    }
    if (s.kind === 'line') {
      var LL = C.transit.lines[s.i];
      var list = lineIssues(LL);
      el.innerHTML = '<div class="sheet sheet--info"><button class="sheet-close" data-act="closeSheet" aria-label="' + t('close') + '">' + icon('x', 32) + '</button>' +
        '<h2>' + t('lineInfo', { l: esc(LL.line) }) + '</h2><div class="issues">' + (list && list.length ? list.map(function (x) {
          return '<div class="issue is-' + x.level + '"><b>' + esc(x.title) + '</b>' + (x.body && x.body !== x.title ? '<p>' + esc(x.body) + '</p>' : '') + '</div>';
        }).join('') : '<p>' + (list ? t('trafficOk') : metroStatus(st(LL.traffic))) + '</p>') + '</div></div>';
      return;
    }
    var body;
    if (s.kind === 'arm' && !s.mode && frameArmMode()) {
      body = '<h2>' + esc(s.error) + '</h2><button class="btn" data-act="arm">' + t('retry') + '</button>';
    } else if (s.kind === 'arm' && !s.mode) {
      body = '<h2>' + (s.error ? esc(s.error) : t('chooseMode')) + '</h2><div class="modes">' + (C.armModes || ['away']).map(function (m) {
        return '<button class="mode" data-act="mode" data-m="' + m + '">' + icon(m === 'night' ? 'moon' : m === 'home' ? 'home' : 'shield', 44) + '<b>' + t('mode_' + m) + '</b></button>';
      }).join('') + '</div>';
    } else if (s.kind === 'arm' && s.busy) {
      body = '<h2>' + t('armedToast') + '</h2>';
    } else {
      body = '<h2>' + (s.kind === 'disarm' ? t('enterCodeToDisarm') : t('enterCodeToArm') + ' · ' + t('mode_' + s.mode)) + '</h2>' + keypad(s, 'sheet');
    }
    var close = s.busy ? '' : '<button class="sheet-close" data-act="closeSheet" aria-label="' + t('close') + '">' + icon('x', 32) + '</button>';
    el.innerHTML = '<div class="sheet">' + close + body + '</div>';
  }

  function renderAmbient() {
    var el = $('#ambient');
    if (!ui.ambient) { el.className = 'ambient'; return; }
    var online = ui.status === 'connected';
    var a = online && st(C.alarm), L = alarmLook(a), d = doorReading(), now = new Date(nowMs());
    var cls = 'ambient is-on' + (isNight() ? ' is-night' : '');
    if (el.className !== cls) el.className = cls;
    setMarkup(el, '<div class="amb-date">' + dateLine(now) + '</div>' +
      '<div class="amb-clock num"></div>' +
      '<div class="amb-row">' +
      '<span class="' + (a && a.state === 'disarmed' ? 'is-clear' : 'is-alert') + '">' + icon(L.icon, 32) + L.label + '</span>' +
      '<span class="' + (d.closed ? 'is-clear' : 'is-alert') + '">' + icon(d.icon, 32) + t('door') + ' · ' + d.label + '</span></div>' +
      ambientWeather() + '<div class="amb-hint">' + t('tapToWake') + '</div>');
    var clock = $('.amb-clock');
    if (clock.textContent !== hm(now)) clock.textContent = hm(now);
  }

  function renderBanner(detail) {
    var el = $('#banner');
    if (ui.status === 'connected') { el.className = 'banner'; el.innerHTML = ''; return; }
    if (ui.status === 'auth_invalid') { el.className = 'banner is-on is-error'; el.innerHTML = icon('wifiOff', 24) + t('authInvalid'); return; }
    if (ui.status === 'connecting' && firstLoad) { el.className = 'banner'; return; }
    el.className = 'banner is-on';
    el.innerHTML = icon('wifiOff', 24) + t('reconnecting');
  }

  function toast(msg, tone) {
    var el = $('#toast');
    el.className = 'toast is-on' + (tone ? ' toast--' + tone : '');
    el.textContent = msg;
    clearTimeout(ui.toastTimer);
    ui.toastTimer = setTimeout(function () { el.className = 'toast'; }, 3000);
  }

  function dateLine(d) { return T.days[d.getDay()] + ' ' + d.getDate() + ' ' + T.months[d.getMonth()]; }
  function isNight() {
    var h = new Date(nowMs()).getHours(), n = C.night || { from: 22, to: 7 };
    return n.from > n.to ? (h >= n.from || h < n.to) : (h >= n.from && h < n.to);
  }

  // ------------------------------------------------------------ clock + countdowns (1 Hz, text only)
  function tick() {
    var now = new Date(nowMs());
    if (now.getMinutes() !== ui.lastMinute) {
      ui.lastMinute = now.getMinutes();
      $('#clock').textContent = hm(now);
      $('#date').textContent = dateLine(now);
      if (ui.ambient) renderAmbient();
      else if (ha) { renderTiles(); renderForecast(); }
    }
    if (!ha) return;
    if (now.getSeconds() % 20 === 0) {
      if (!ui.ambient) renderTransit();
      refreshDisruptedLine(now);
    }
    if (ui.ambient) return;
    var a = st(C.alarm);
    var c1 = document.querySelector('[data-count="alarm"]');
    if (c1 && a) { var r1 = remaining(a); if (r1 != null) c1.textContent = t('leavingIn', { t: mmss(r1) }); }
    var c2 = document.querySelector('[data-count="tk"]');
    if (c2 && a) { var r2 = remaining(a); if (r2 != null) c2.textContent = Math.max(0, Math.ceil(r2)); }
    if (ui.doorbellUntil && ui.doorbellUntil <= nowMs()) { ui.doorbellUntil = 0; renderTakeover(); }
    if (ui.tk.code && Date.now() - ui.tk.lastInput >= 20000) {
      ui.tk.code = '';
      renderTakeover();
    }
    var idle = Date.now() - ui.lastTouch >= (C.idleSeconds || 90) * 1000;
    if (ui.sheet && !ui.sheet.busy && (ui.sheet.lastInput != null ? Date.now() - ui.sheet.lastInput >= 20000 : idle)) {
      ui.sheet = null;
      renderSheet();
    }
    var busy = ui.sheet || (a && (a.state === 'pending' || a.state === 'triggered')) || ui.doorbellUntil;
    if (!busy && idle) { ui.ambient = true; renderAmbient(); }
  }

  function wake() {
    ui.lastTouch = Date.now();
    ui.ambient = false;
  }

  function onTouch(e) {
    ui.lastTouch = Date.now();
    if (ui.ambient) { e.preventDefault(); e.stopPropagation(); wake(); renderAll(); swallowNextClick(); }
  }
  function swallowNextClick() {
    var h = function (e) { e.stopPropagation(); e.preventDefault(); document.removeEventListener('click', h, true); };
    document.addEventListener('click', h, true);
    setTimeout(function () { document.removeEventListener('click', h, true); }, 600);
  }

  // ------------------------------------------------------------ actions
  function frameArmMode() {
    if (!window.frameAuth) return null;
    var modes = C.armModes || ['away'];
    return modes.includes('away') ? 'away' : modes.length === 1 ? modes[0] : null;
  }

  function onClick(e) {
    var b = e.target.closest('[data-act]');
    if (!b) return;
    var act = b.getAttribute('data-act');
    if (ui.sheet?.busy && act !== 'dismiss') return;
    if (act === 'week') openWeek();
    else if (act === 'doorInfo') { ui.sheet = {kind:'doorInfo'}; renderSheet(); }
    else if (act === 'sensors' && !demo) {
      ui.sheet = {kind: 'sensors'};
      window.PanelSensors.open(ha, $('#sheet'), function () {
        ui.sheet = null;
        renderSheet();
      });
    }
    else if (act === 'arm') {
      if (C.armModes?.length === 0) return;
      ui.sheet = { kind: 'arm', mode: frameArmMode(), code: '', error: '', lastInput: Date.now() };
      if (ui.sheet.mode && canArmWithoutCode(st(C.alarm))) submitAlarm(ui.sheet, 'sheet');
      else renderSheet();
    }
    else if (act === 'disarm') { ui.sheet = { kind: 'disarm', code: '', error: '', lastInput: Date.now() }; renderSheet(); }
    else if (act === 'closeSheet') { ui.sheet = null; renderSheet(); }
    else if (act === 'lineInfo') { ui.sheet = { kind: 'line', i: +b.getAttribute('data-i') }; renderSheet(); }
    else if (act === 'mode') {
      if (!ui.sheet || ui.sheet.kind !== 'arm' || ui.sheet.busy || ui.sheet.mode) return;
      ui.sheet.mode = b.getAttribute('data-m');
      ui.sheet.lastInput = Date.now();
      if (canArmWithoutCode(st(C.alarm))) submitAlarm(ui.sheet, 'sheet');
      else renderSheet();
    }
    else if (act === 'key') key(b.getAttribute('data-scope'), b.getAttribute('data-k'));
    else if (act === 'dismiss') { ui.doorbellUntil = 0; renderTakeover(); }
    else if (act === 'vac') runVacuum(b.getAttribute('data-s'));
    else if (act === 'cover') call('cover', b.getAttribute('data-s'), {}, b.getAttribute('data-e'));
    else if (act === 'light') call('light', 'toggle', {}, b.getAttribute('data-e'));
    else if (act === 'demoMenu') toggleDemoMenu();
    else if (act === 'demo') { ha.demo(b.getAttribute('data-d')); toggleDemoMenu(false); if (b.getAttribute('data-d') === 'rain') loadForecast(); }
  }

  async function runVacuum(service) {
    var dock = service === 'return_to_base';
    var v = st(C.vacuum);
    if ((!dock && service !== 'start') || ui.vacuum || ui.status !== 'connected' || bad(v)) return;
    var home = ['returning', 'docked'];
    if (dock && home.includes(v.state)) return;
    var stop = dock && v.state !== 'idle';
    ui.vacuum = stop ? 'v_stopping' : dock ? 'v_docking' : 'v_starting';
    renderTiles();
    try {
      if (stop) {
        // Matter can acknowledge a mode change while the robot is still cleaning.
        var stopped = ['idle', 'paused', ...home];
        var canPause = v.attributes.supported_features & 4; // VacuumEntityFeature.PAUSE
        try {
          await ha.callService('vacuum', 'stop', {}, C.vacuum);
          await waitForVacuum(stopped, canPause ? 3000 : 15000);
        } catch (err) {
          if (!canPause || ui.status !== 'connected' || st(C.vacuum)?.state !== 'cleaning') throw err;
          await ha.callService('vacuum', 'pause', {}, C.vacuum);
          await waitForVacuum(stopped);
        }
        if (home.includes(st(C.vacuum)?.state)) return;
        ui.vacuum = 'v_docking';
        renderTiles();
      }
      await ha.callService('vacuum', service, {}, C.vacuum);
      await waitForVacuum(dock ? home : ['cleaning']);
    } catch (err) {
      toast(t('vacuumFailed') + (err?.message ? ' · ' + err.message : ''), 'error');
    } finally {
      ui.vacuum = null;
      renderTiles();
    }
  }

  function waitForVacuum(states, timeout = 15000) {
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(() => ui.checkVacuum(true), timeout);
      ui.checkVacuum = function (expired) {
        var v = st(C.vacuum);
        if (ui.status !== 'connected' || bad(v) || v.state === 'error') reject();
        else if (states.includes(v.state)) resolve();
        else if (expired) reject();
        else return;
        clearTimeout(timer);
        ui.checkVacuum = null;
      };
      ui.checkVacuum();
    });
  }

  function call(domain, service, data, entity) {
    if (ui.status !== 'connected' || bad(st(entity))) return;
    ha.callService(domain, service, data, entity).catch(function (err) {
      toast(t('deviceFailed') + (err?.message ? ' · ' + err.message : ''), 'error');
    });
  }

  function key(scope, k) {
    var s = scope === 'tk' ? ui.tk : ui.sheet;
    if (!s || s.busy) return;
    s.lastInput = Date.now();
    s.error = '';
    if (k === 'clear') s.code = s.code.slice(0, -1);
    else if (k === 'ok') { if (s.code) return submitAlarm(s, scope); }
    else if (s.code.length < 10) s.code += k;
    if (scope === 'tk') renderTakeover(); else renderSheet();
  }

  function canArmWithoutCode(a) {
    return a && a.state === 'disarmed' && a.attributes?.code_arm_required === false;
  }

  // Alarmo may accept a wrong code silently (it fires an event instead of an error), so success is
  // judged by the alarm state actually changing within a few seconds.
  function submitAlarm(s, scope) {
    var a = st(C.alarm);
    var service = s.kind === 'arm' ? 'alarm_arm_' + s.mode : 'alarm_disarm';
    if (scope === 'tk') service = 'alarm_disarm';
    var noPin = scope === 'sheet' && s.kind === 'arm' && canArmWithoutCode(a);
    if (ui.status !== 'connected' || bad(a) || (!noPin && !s.code) ||
        (s.kind === 'arm' && (a.state !== 'disarmed' || !(C.armModes || ['away']).includes(s.mode))))
      return fail(s, scope, t('failed'));
    var data = noPin ? {} : { code: s.code };
    s.code = '';
    s.busy = true;
    // A reply may arrive after a retry. Only the current attempt owns the keypad.
    var attempt = s.waiting = {};
    function current() { return ui[scope] === s && s.waiting === attempt; }
    s.waitingFrom = a ? a.state : null;
    rerender(scope);
    // Allow the whole five seconds for a state change, even after a service reply.
    setTimeout(function () {
      if (!current()) return;
      if (attempt.replied && st(C.alarm)?.state === s.waitingFrom)
        return fail(s, scope, t(noPin ? 'armFailed' : 'wrongCode'));
      fail(s, scope, t('unconfirmed'));
      toast(t('unconfirmed'), 'error');
      ha.reconnect();
    }, 5000);
    ha.callService('alarm_control_panel', service, data, C.alarm).then(function () {
      attempt.replied = true;
    }, function (err) {
      if (!current()) return;
      var msg = err && (/code/i.test(err.code || '') || /code/i.test(err.message || '')) ? t('wrongCode') : t('failed');
      fail(s, scope, noPin ? t('armFailed') : msg);
    });
  }
  function fail(s, scope, msg) {
    if (s.kind === 'arm' && canArmWithoutCode(st(C.alarm))) s.mode = null;
    s.busy = false; s.waiting = false; s.code = ''; s.error = msg;
    rerender(scope);
  }
  function settleSheet(a) {
    var s = ui.sheet;
    if (a.state === s.waitingFrom || bad(a)) return;
    if (s.kind === 'arm' ? a.state !== 'arming' && a.state !== 'armed_' + s.mode : a.state !== 'disarmed') {
      ui.sheet = null;
      return;
    }
    s.waiting = false;
    var disarmed = a.state === 'disarmed';
    ui.sheet = null;
    toast(disarmed ? t('disarmedToast') : t('armedToast'), disarmed ? '' : 'ok');
  }
  function rerender(scope) { if (scope === 'tk') renderTakeover(); else renderSheet(); }

  // ------------------------------------------------------------ demo menu
  function toggleDemoMenu(force) {
    var el = $('#demoMenu');
    var on = force != null ? force : !el.classList.contains('is-on');
    el.classList.toggle('is-on', on);
    if (on) el.innerHTML = [['door', 'Open / close the door'], ['armed', 'Set armed (away)'], ['trigger', 'Trigger the alarm'], ['ring', 'Ring the doorbell'], ['disrupt', 'Toggle a line B disruption'], ['rain', 'Toggle rain this afternoon'], ['offline', 'Lose connection 4 s']]
      .map(function (x) { return '<button class="btn" data-act="demo" data-d="' + x[0] + '">' + x[1] + '</button>'; }).join('') +
      '<p class="demo-note">Demo code: 1234 · goes dim after ' + (C.idleSeconds || 90) + ' s</p>';
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
