const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function load(file, globals) {
  const window = {};
  const ctx = vm.createContext({window, ...globals});
  for (const name of ['config', file])
    vm.runInContext(fs.readFileSync(__dirname + '/js/' + name + '.js', 'utf8'), ctx);
  return window;
}

test('with motion disabled the first mapped sensor opens and saves correctly', async () => {
  function createElement() {
    return {children:[], isConnected:true, classList:{add(){}, toggle(){}},
      append(...items){this.children.push(...items);}, replaceChildren(...items){this.children=items;}};
  }
  let saved;
  const {PANEL_CONFIG:c, PanelSensors} = load('sensors', {
    document:{createElement}, location:{origin:'test', reload(){}},
    localStorage:{setItem(key, value){saved=JSON.parse(value);}}
  });
  c.peephole.motion = null;
  const layer = createElement();
  const ha = {send:async()=>[{entity_id:'binary_sensor.motion'}, {entity_id:'sensor.entrance_battery'}]};
  await PanelSensors.open(ha, layer, assert.fail);
  const [, message, tabs, options, footer] = layer.children[0].children;
  assert.ok(message.textContent.startsWith(c.peephole.battery));
  assert.deepEqual(tabs.children.map(t=>t.textContent), ['Entrance battery','Ring helper']);
  const save = footer.children[1];
  assert.ok(save.disabled);
  options.children[0].onclick();
  assert.equal(save.disabled, false);
  save.onclick();
  assert.deepEqual(saved, {battery:'sensor.entrance_battery', doorbell:c.doorbell});

  c.peephole.battery = c.doorbell = null;
  let closed = false;
  await PanelSensors.open({send:assert.fail}, layer, () => { closed = true; });
  assert.ok(closed);
});

test('demo siren restores only a current armed mode, even with optional devices disabled', async () => {
  let expire;
  const {PANEL_CONFIG:c, HAMock} = load('mock', {
    setInterval(){}, clearTimeout(){}, setTimeout(fn, delay){if (delay === 180000) expire = fn; else fn();}
  });
  c.siren = c.peephole = null;
  const ha = new HAMock();
  ha.demo('ring');
  ha.demo('armed');
  ha.demo('trigger');
  expire();
  assert.equal(ha.states[c.alarm].state, 'armed_away');
  await ha.callService('alarm_control_panel', 'alarm_disarm', {code:'1234'});
  ha.demo('trigger');
  expire();
  assert.equal(ha.states[c.alarm].state, 'disarmed');
});
