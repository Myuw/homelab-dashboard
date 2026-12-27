// Minimal Home Assistant WebSocket client (no dependencies, Chrome 106 safe).
// Subscribes to a fixed list of entities with `subscribe_entities` and calls services.
(function () {
  'use strict';

  function HA(baseUrl, token) {
    this.base = (baseUrl || location.origin).replace(/\/$/, '');
    this.token = token;
    this.ws = null;
    this.id = 1;
    this.pending = {};
    this.subs = {};
    this.states = {};
    this.entityIds = [];
    this.listeners = [];
    this.statusListeners = [];
    this.status = 'connecting';
    this.retry = 0;
    this.stopped = false;
    this.pingTimer = null;
    this.clockOffset = 0;    // ms to add to Date.now() to get HA's time
    this.clockTimer = null;
  }

  // HA (aiohttp) sends a Date header on every response. Same origin, so the page can read it.
  // Resolution is 1 s: enough for countdowns and train minutes, and it needs no NTP on the frame.
  HA.prototype.syncClock = function () {
    var self = this, t0 = Date.now();
    return fetch(this.base + '/local/homelab/index.html', {
      method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(10000)
    }).then(function (r) {
      var d = Date.parse(r.headers.get('Date') || '');
      if (isNaN(d)) return;
      var t1 = Date.now();
      self.clockOffset = d + 500 + (t1 - t0) / 2 - t1; // +500: the header is truncated to the second
    }).catch(function () {});
  };

  HA.prototype.onChange = function (fn) { this.listeners.push(fn); };
  HA.prototype.onStatus = function (fn) { this.statusListeners.push(fn); };
  HA.prototype._setStatus = function (s, detail) {
    this.status = s;
    this.statusListeners.forEach(function (fn) { fn(s, detail); });
  };
  HA.prototype._emit = function (ids) { this.listeners.forEach(function (fn) { fn(ids); }); };

  HA.prototype.url = function (path) {
    if (!path) return '';
    if (/^(data:|https?:)/.test(path)) return path;
    return this.base + path;
  };

  HA.prototype.start = function (entityIds) {
    this.entityIds = entityIds;
    this._connect();
  };

  HA.prototype._connect = function () {
    var self = this;
    var wsUrl = this.base.replace(/^http/, 'ws') + '/api/websocket';
    var ws;
    try { ws = new WebSocket(wsUrl); } catch (e) { return this._scheduleReconnect(); }
    this.ws = ws;
    // Pongs alone do not confirm that the panel is receiving entity updates.
    this.connectTimer = setTimeout(function () {
      if (self.ws === ws && self.status === 'connecting') self.reconnect();
    }, 15000);
    this._setStatus('connecting');

    ws.onmessage = function (ev) {
      var m;
      try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (m.type === 'auth_required') {
        function authenticate(value) {
          if (self.ws === ws && ws.readyState === 1) {
            ws.send(JSON.stringify({ type: 'auth', access_token: value }));
          }
        }
        if (typeof self.token === 'function') {
          self.token().then(authenticate, function () {
            if (self.ws !== ws) return;
            if (!window.frameAuth.hasRefreshToken()) {
              self.stopped = true;
              self._setStatus('auth_invalid');
            }
            self.reconnect();
          });
        } else authenticate(self.token);
      } else if (m.type === 'auth_ok') {
        if (!window.frameAuth) {
          self.syncClock();
          clearInterval(self.clockTimer);
          self.clockTimer = setInterval(function () { self.syncClock(); }, 30 * 60 * 1000);
        }
        self._subscribe();
        self._startPing();
      } else if (m.type === 'auth_invalid') {
        self.stopped = true;
        self._setStatus('auth_invalid', m.message);
        self.reconnect();
      } else if (m.type === 'result' || m.type === 'pong') {
        var p = self.pending[m.id];
        if (!p) return;
        delete self.pending[m.id];
        clearTimeout(p.timer);
        if (m.type === 'pong' || m.success) p.resolve(m.result);
        else p.reject(m.error || { code: 'unknown', message: 'Failed' });
      } else if (m.type === 'event') {
        var h = self.subs[m.id];
        if (h) h(m.event);
      }
    };
    ws.onclose = function () { self.reconnect(); };
  };

  // A silent network loss can stall the WebSocket close handshake.
  HA.prototype.reconnect = function () {
    var ws = this.ws;
    if (!ws) return;
    this.ws = null;
    ws.onmessage = ws.onclose = null;
    if (ws.readyState < 2) ws.close();
    clearTimeout(this.connectTimer);
    clearInterval(this.pingTimer);
    clearInterval(this.clockTimer);
    for (var p of Object.values(this.pending)) {
      clearTimeout(p.timer);
      p.reject({code:'disconnected', message:'Connection lost'});
    }
    this.pending = {};
    this.subs = {};
    var removed = Object.keys(this.states);
    this.states = {};
    if (removed.length) this._emit(removed);
    if (this.stopped) return;
    this._setStatus('disconnected');
    this._scheduleReconnect();
  };

  HA.prototype._scheduleReconnect = function () {
    var self = this;
    var waits = [1, 2, 5, 10, 20, 30];
    var w = waits[Math.min(this.retry, waits.length - 1)];
    this.retry++;
    setTimeout(function () { if (!self.stopped) self._connect(); }, w * 1000);
  };

  HA.prototype._startPing = function () {
    var self = this;
    clearInterval(this.pingTimer);
    this.pingTimer = setInterval(function () {
      var ws = self.ws;
      self.send({ type: 'ping' }, 5000).catch(function () {
        if (self.ws === ws) self.reconnect();
      });
    }, 10000);
  };

  HA.prototype.send = function (msg, timeoutMs = 30000) {
    var self = this;
    return new Promise(function (resolve, reject) {
      if (!self.ws || self.ws.readyState !== 1) return reject({ code: 'disconnected', message: 'Not connected' });
      var id = msg.id = self.id++;
      self.ws.send(JSON.stringify(msg));
      // Pongs can still arrive while an individual service call never answers.
      var timer = setTimeout(function () {
        delete self.pending[id];
        reject({code:'timeout', message:'No response from Home Assistant'});
      }, timeoutMs);
      self.pending[id] = { resolve, reject, timer };
    });
  };

  // subscribe_entities sends compressed states:
  //   a: { id: { s, a, lc, lu } } full states,  c: { id: { '+': {...}, '-': { a: [names] } } } diffs,
  //   r: [ids] removed. Times are Unix seconds.
  HA.prototype._subscribe = function () {
    var self = this;
    var msg = { type: 'subscribe_entities', entity_ids: this.entityIds };
    msg.id = this.id++;
    this.subs[msg.id] = function (ev) { self._apply(ev); };
    this.pending[msg.id] = { timer: this.connectTimer,
      resolve: function () { self.retry = 0; self._setStatus('connected'); },
      reject: function () { self.reconnect(); } };
    this.ws.send(JSON.stringify(msg));
  };

  HA.prototype._apply = function (ev) {
    var self = this, changed = [];
    if (ev.a) Object.keys(ev.a).forEach(function (id) {
      var x = ev.a[id];
      var lu = (x.lu || x.lc || 0) * 1000;
      self.states[id] = { entity_id: id, state: x.s, attributes: x.a || {}, last_changed: (x.lc || x.lu || 0) * 1000, last_updated: lu };
      changed.push(id);
    });
    if (ev.c) Object.keys(ev.c).forEach(function (id) {
      var cur = self.states[id];
      if (!cur) return;
      var d = ev.c[id], add = d['+'], rem = d['-'];
      var next = { entity_id: id, state: cur.state, attributes: Object.assign({}, cur.attributes), last_changed: cur.last_changed, last_updated: cur.last_updated };
      if (add) {
        if (add.s !== undefined) next.state = add.s;
        if (add.a) Object.assign(next.attributes, add.a);
        if (add.lc) { next.last_changed = next.last_updated = add.lc * 1000; }
        else if (add.lu) next.last_updated = add.lu * 1000;
      }
      if (rem && rem.a) rem.a.forEach(function (k) { delete next.attributes[k]; });
      self.states[id] = next;
      changed.push(id);
    });
    if (ev.r) ev.r.forEach(function (id) { delete self.states[id]; changed.push(id); });
    if (changed.length) this._emit(changed);
  };

  HA.prototype.callService = function (domain, service, data, entityId, returnResponse, timeoutMs) {
    var msg = { type: 'call_service', domain: domain, service: service, service_data: data || {} };
    if (entityId) msg.target = { entity_id: entityId };
    if (returnResponse) msg.return_response = true;
    return this.send(msg, timeoutMs);
  };

  window.HAClient = HA;
})();
