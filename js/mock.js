// Demo mode: a fake Home Assistant with the same interface as HAClient.
// Used with #demo, so the panel can be tried in any browser.
// Demo code for every user: 1234.
(function () {
  'use strict';
  var C = window.PANEL_CONFIG;

  function svgShot() {
    var body = '<rect width="640" height="360" fill="#1d2228"/><ellipse cx="320" cy="180" rx="300" ry="190" fill="#2b323a"/>' +
        '<rect x="250" y="60" width="140" height="300" rx="6" fill="#4a3b2f"/><circle cx="372" cy="210" r="7" fill="#c9a74a"/>' +
        '<rect x="60" y="250" width="520" height="110" fill="#22282f"/><text x="24" y="40" fill="#9fb0bf" font-family="monospace" font-size="18">Entrance · last event</text>';
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360">' + body + '</svg>');
  }

  // SIRI Lite shaped departures at the station, both directions, relative to now
  var FAKE = {
    'A': [[2.4, 'Harbor'], [7.9, 'Harbor'], [3.5, 'Valley'], [13.2, 'Harbor'], [9, 'Valley'], [19.6, 'Harbor']],
    'B': [[0.6, 'North Terminal'], [4.8, 'North Terminal'], [1.5, 'South Terminal'], [9.1, 'North Terminal']],
    'C': [[3.2, 'Lakeside'], [2.2, 'Museum'], [8.7, 'Lakeside'], [14, 'Lakeside']]
  };
  function fakeVisits(line) {
    var now = Date.now(), out = [];
    (FAKE[line] || []).forEach(function (x) {
      var at = new Date(now + x[0] * 60000).toISOString();
      out.push({ MonitoredVehicleJourney: { DirectionName: [{ value: x[1] }], DestinationName: [{ value: x[1] }],
        MonitoredCall: { StopPointName: [{ value: 'Park' }], VehicleAtStop: false, DestinationDisplay: [{ value: x[1] }], ExpectedArrivalTime: at, ExpectedDepartureTime: at } } });
    });
    return out;
  }
  function fakeWeek() {
    return ['partlycloudy', 'rainy', 'cloudy', 'sunny', 'sunny', 'rainy', 'cloudy'].map(function (condition, i) {
      var d = new Date();
      d.setHours(12, 0, 0, 0);
      d.setDate(d.getDate() + i);
      return {datetime: d.toISOString(), condition: condition, temperature: 10 + i, templow: 4 + i % 4,
        precipitation: condition === 'rainy' ? 3.2 : 0, wind_speed: 12 + i};
    });
  }
  function fakeForecast(rainy) {
    var out = [], d = new Date(); d.setMinutes(0, 0, 0);
    for (var i = 0; i < 24; i++) {
      var h = new Date(+d + i * 3600000), hr = h.getHours();
      var wet = rainy && i >= 3 && i <= 6;
      out.push({ datetime: h.toISOString(), condition: wet ? 'rainy' : hr >= 20 || hr < 7 ? 'clear-night' : i % 5 === 0 ? 'cloudy' : 'partlycloudy',
        temperature: Math.round(7 + 3 * Math.sin((hr - 9) / 24 * 2 * Math.PI)), precipitation: wet ? 1.2 : 0, precipitation_probability: wet ? 80 : 5 });
    }
    return out;
  }
  var DISRUPTION = { status: 'active', severity: { effect: 'SIGNIFICANT_DELAYS', name: 'perturbation' },
    impacted_objects: [{ pt_object: { embedded_type: 'line', id: 'line:IDFM:C00002' } }],
    messages: [{ text: 'Métro B : trafic perturbé', channel: { types: ['title'] } },
      { text: '<p>Le trafic est perturbé entre Central et North Terminal en raison d’un incident technique. Reprise estimée : 23:00.</p>', channel: { types: ['web'] } }] };

  function Mock() {
    var now = Date.now();
    var self = this;
    this.status = 'connected';
    this.listeners = [];
    this.statusListeners = [];
    this.states = {};
    this.timers = {};
    function put(id, state, attrs, ago) {
      if (!id) return;
      self.states[id] = { entity_id: id, state: state, attributes: attrs || {}, last_changed: now - (ago || 0) * 60000, last_updated: now - (ago || 0) * 60000 };
    }
    put(C.alarm, 'disarmed', { friendly_name: 'Alarm', code_arm_required: false, code_format: 'number', changed_by: 'Keypad' }, 95);
    put(C.door, 'off', { friendly_name: 'Front door', device_class: 'door' }, 95);
    if (C.siren) put(C.siren.entity, 'off', { friendly_name: 'Siren' }, 300);
    var lines = (C.transit && C.transit.lines) || [];
    lines.forEach(function (L) {
      put(L.departures, '0', { MonitoredStopVisit: fakeVisits(L.line) }, 0);
      put(L.traffic, '0', { disruptions: [] }, 0);
    });
    this.rainy = true;
    if (C.peephole) {
      put(C.peephole.image, 'idle', { entity_picture: svgShot() }, 40);
      put(C.peephole.motion, 'off', {device_class: 'motion'}, 39);
      this.motionAt = now - 40 * 60000;
      put(C.peephole.battery, '78', { unit_of_measurement: '%' }, 60);
    }
    put(C.doorbell, new Date(now - 40 * 60000).toISOString(), {}, 40);
    put(C.weather, 'partlycloudy', { temperature: 7, temperature_unit: '°C', humidity: 81, wind_speed: 14, wind_speed_unit: 'km/h' }, 10);
    put(C.nextRain, 'unknown', {forecast_time_ref:new Date(now).toISOString()});
    put(C.rainProbability, '20', {unit_of_measurement:'%'});
    put(C.vacuum, 'docked', { friendly_name: 'Vacuum', battery_level: 100 }, 180);
    (C.covers || []).forEach(function (c) { put(c.entity, 'closed', { current_position: 0 }, 60); });
    (C.lights || []).forEach(function (c) { put(c.entity, 'off', {}, 60); });

    setInterval(function () { lines.forEach(function (L) { self._set(L.departures, null, { MonitoredStopVisit: fakeVisits(L.line) }); }); }, 60000);
  }

  Mock.prototype.onChange = function (fn) { this.listeners.push(fn); };
  Mock.prototype.reconnect = function () { this.demo('offline'); };
  Mock.prototype.onStatus = function (fn) { this.statusListeners.push(fn); };
  Mock.prototype.start = function () { var s = this; setTimeout(function () { s.statusListeners.forEach(function (fn) { fn('connected'); }); s._emit(Object.keys(s.states)); }, 50); };
  Mock.prototype.url = function (p) { return p; };
  Mock.prototype._emit = function (ids) { this.listeners.forEach(function (fn) { fn(ids); }); };
  Mock.prototype._set = function (id, state, attrs) {
    var cur = this.states[id];
    if (!cur) return;
    var t = Date.now();
    var next = { entity_id: id, state: cur.state, attributes: Object.assign({}, cur.attributes, attrs || {}), last_changed: cur.last_changed, last_updated: t };
    if (state !== null && state !== undefined && state !== cur.state) { next.state = state; next.last_changed = t; }
    this.states[id] = next;
    this._emit([id]);
  };

  Mock.prototype._alarm = function (state, attrs) {
    clearTimeout(this.timers.alarm);
    var a = { delay: null, expiration: null };
    Object.assign(a, attrs || {});
    if (state === 'disarmed') a.arm_mode = null;
    this._set(C.alarm, state, a);
  };

  Mock.prototype.callService = function (domain, service, data, entityId) {
    var self = this;
    return new Promise(function (resolve, reject) {
      setTimeout(function () {
        if (domain === 'alarm_control_panel') {
          var code = data && data.code;
          var needsCode = service === 'alarm_disarm' || self.states[C.alarm].attributes.code_arm_required;
          if (needsCode && code !== '1234') return reject({ code: 'invalid_code', message: 'Invalid code' });
          if (service === 'alarm_disarm') { self._alarm('disarmed', { changed_by: 'Keypad' }); if (C.siren) self._set(C.siren.entity, 'off'); return resolve(); }
          var mode = service.replace('alarm_arm_', '');
          if (mode === 'home') { self._alarm('armed_home', {arm_mode:'armed_home', changed_by:null}); return resolve(); }
          var exp = new Date(Date.now() + 30000).toISOString();
          self._alarm('arming', { arm_mode: 'armed_' + mode, delay: 30, expiration: exp, changed_by: null });
          self.timers.alarm = setTimeout(function () { self._alarm('armed_' + mode, { arm_mode: 'armed_' + mode }); }, 30000);
          return resolve();
        }
        if (domain === 'weather' && service === 'get_forecasts') {
          var r = {}; r[entityId] = { forecast: data.type === 'daily' ? fakeWeek() : fakeForecast(self.rainy) };
          return resolve({ context: {}, response: r });
        }
        if (domain === 'vacuum') {
          clearTimeout(self.timers.dock);
          self._set(entityId, {start:'cleaning', stop:'idle', pause:'paused', return_to_base:'returning'}[service]);
          if (service === 'return_to_base') self.timers.dock = setTimeout(function () { self._set(entityId, 'docked'); }, 6000);
          return resolve();
        }
        if (domain === 'cover') {
          var pos = service === 'open_cover' ? 100 : service === 'close_cover' ? 0 : 50;
          self._set(entityId, pos === 0 ? 'closed' : 'open', { current_position: pos });
          return resolve();
        }
        if (domain === 'light' || domain === 'homeassistant') {
          self._set(entityId, self.states[entityId].state === 'on' ? 'off' : 'on');
          return resolve();
        }
        resolve();
      }, 250);
    });
  };

  // demo actions (from the Demo menu)
  Mock.prototype.demo = function (what) {
    var self = this, a = this.states[C.alarm];
    if (what === 'door') {
      var open = this.states[C.door].state !== 'on';
      this._set(C.door, open ? 'on' : 'off');
      if (open && /^armed_/.test(a.state)) {
        var d = C.entryDelayFallback || 30;
        this._alarm('pending', { delay: d, expiration: new Date(Date.now() + d * 1000).toISOString() });
        this.timers.alarm = setTimeout(function () { self.demo('trigger'); }, d * 1000);
      }
    } else if (what === 'trigger') {
      this._alarm('triggered');
      this._set(C.siren?.entity, 'on');
      this.timers.alarm = setTimeout(function () {
        self._set(C.siren?.entity, 'off');
        self._alarm(a.attributes.arm_mode || 'disarmed');
      }, 180000);
    } else if (what === 'ring') {
      this._set(C.peephole?.image, null, { entity_picture: svgShot() });
      this._set(C.doorbell, new Date(Date.now()).toISOString());
    } else if (what === 'disrupt') {
      var disruptedLine = C.transit?.lines?.[1];
      if (!disruptedLine) return;
      var on = !(this.states[disruptedLine.traffic].attributes.disruptions || []).length;
      this._set(disruptedLine.traffic, on ? '1' : '0', { disruptions: on ? [DISRUPTION] : [] });
    } else if (what === 'rain') {
      this.rainy = !this.rainy;
    } else if (what === 'offline') {
      var ls = this.statusListeners;
      ls.forEach(function (fn) { fn('disconnected'); });
      setTimeout(function () { ls.forEach(function (fn) { fn('connected'); }); }, 4000);
    } else if (what === 'armed') {
      this._alarm('armed_away', { arm_mode: 'armed_away', changed_by: 'Keypad' });
    }
  };

  window.HAMock = Mock;
})();
