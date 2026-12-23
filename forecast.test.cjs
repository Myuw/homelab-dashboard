const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

async function panel(daily) {
  const events = {}, elements = {}, requests = [];
  const document = {
    addEventListener(name, fn) { events[name] = fn; },
    body: {classList: {toggle() {}}},
    querySelector(selector) {
      return elements[selector] ||= {style: {}, classList: {}, innerHTML: ''};
    }
  };
  const window = {innerWidth:1280, innerHeight:800, addEventListener() {}, PANEL_DEMO:true};
  const context = vm.createContext({window, document, location: {hash: ''}, setInterval() {}, setTimeout, clearTimeout});
  for (const file of ['config','icons','i18n','panel']) {
    vm.runInContext(fs.readFileSync(__dirname + '/js/' + file + '.js', 'utf8'), context);
  }
  window.HAMock = class {
    states = {};
    onChange() {}
    onStatus(fn) { this.connected = fn; }
    start() { this.connected('connected'); }
    async callService(domain, name, data, target, respond) {
      requests.push([domain, name, data.type, target, respond]);
      return {response: {[target]: {forecast: data.type === 'daily' ? await daily() : []}}};
    }
  };
  await events.DOMContentLoaded();
  return {requests, html: () => elements['#sheet'].innerHTML, async tap(action) {
    events.click({target: {closest: () => ({getAttribute: () => action})}});
    await new Promise(resolve => setImmediate(resolve));
  }};
}

function day(offset) {
  const d = new Date();
  d.setHours(12,0,0,0);
  d.setDate(d.getDate()+offset);
  return {datetime:d.toISOString(),condition:'rainy',temperature:8,templow:0,precipitation:0,wind_speed:13};
}

test('week is requested on tap, filters out old and duplicate days and reuses a fresh result', async () => {
  const app = await panel(() => [day(-1), day(0), day(0), ...Array.from({length:8},(_,i)=>day(i+1))]);
  assert.equal(app.requests.length,1);
  assert.equal(app.requests[0][2], 'hourly');
  await app.tap('week');
  assert.deepEqual(app.requests[1], ['weather','get_forecasts','daily','weather.example_primary',true]);
  assert.equal(app.html().match(/scope="row"/g).length,7);
  assert.match(app.html(), /0 mm/);
  assert.match(app.html(), />0°</);
  assert.match(app.html(), /13 km\/h/);
  await app.tap('closeSheet');
  assert.equal(app.html(),'');
  await app.tap('week');
  assert.equal(app.requests.length,2);
});

test('retry works and partial forecasts do not invent days or values', async () => {
  let tries = 0;
  const app = await panel(() => {
    if (!tries++) throw new Error('offline');
    return [{datetime:'bad'}, {datetime:day(1).datetime,condition:'<img>',temperature:3}];
  });
  await app.tap('week');
  assert.match(app.html(), /Try again/);
  await app.tap('week');
  assert.equal(app.html().match(/scope="row"/g).length,1);
  assert.doesNotMatch(app.html(), /NaN|Infinity|<img>|0 mm/);
  assert.match(app.html(), /&lt;img&gt;/);
});

test('closing the sheet while loading prevents a late response from reopening it', async () => {
  let resolve;
  const app = await panel(() => new Promise(done => {resolve = done;}));
  await app.tap('week');
  await app.tap('closeSheet');
  resolve([day(0)]);
  await new Promise(done => setImmediate(done));
  assert.equal(app.html(),'');
});
