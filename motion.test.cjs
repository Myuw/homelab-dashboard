const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

async function loadPanel() {
  const events = {}, elements = {}, window = {innerWidth:1280, innerHeight:800, addEventListener() {},
    frameAuth:{async start(){return 'test';}},PanelSensors:{apply(){}}};
  const document = {
    addEventListener(name, fn) {events[name] = fn;},
    body:{classList:{toggle(){}}},
    querySelector(selector) { return elements[selector] ||= {style:{}, classList:{}, innerHTML:''}; }
  };
  const saved = new Map();
  const ctx=vm.createContext({window,document,location:{hash:''},setTimeout,clearTimeout,
    localStorage:{getItem:key=>saved.get(key),setItem:(key,value)=>saved.set(key,value)},
    setInterval(fn,ms){if(ms===1000)events.tick=fn;}});
  for (const file of ['config','icons','i18n','panel']) {
    vm.runInContext(fs.readFileSync(__dirname+'/js/'+file+'.js','utf8'),ctx);
  }
  const C=window.PANEL_CONFIG, id=C.peephole.motion;
  let ha, respond;
  window.HAClient=class {
    states = {};
    onChange(fn){this.changed=fn;}
    onStatus(fn){this.connected=fn;}
    start(ids){
      ha=this;
      assert.ok(ids.includes(id));
      assert.ok(ids.includes(C.weatherFallback));
      assert.ok(!ids.some(key=>key.includes('last_alarm_type')));
      this.states[C.peephole.battery]={state:'85'};
      this.states[id]={state:'off',last_changed:Date.now()};
      this.connected('connected');
      this.changed(ids);
    }
    send(msg){
      this.query=msg;
      return new Promise(resolve=>{respond=resolve;});
    }
    async callService(){return {};}
  };
  await events.DOMContentLoaded();
  return {ha, C, saved, tick:events.tick, tile:()=>elements['#tiles'].innerHTML, metro:()=>elements['#transit'].innerHTML,
    traffic(disruptions) {
      const id=C.transit.lines[0].traffic;
      ha.states[id]={state:String(disruptions?.length || 0),attributes:{disruptions}};
      ha.changed([id]);
    },
    details() {
      events.click({target:{closest:()=>({getAttribute:key=>key==='data-act'?'lineInfo':'0'})}});
      return elements['#sheet'].innerHTML;
    },
    async history(entries){
      respond({[id]:entries});
      await new Promise(resolve=>setImmediate(resolve));
    }, motion(state, ago){
      ha.states[id]={state,last_changed:Date.now()-ago*60000};
      ha.changed([id]);
    }};
}

function notice(title, effect, body='') {
  return {status:'active', severity:{effect}, impacted_objects:[{pt_object:{embedded_type:'line'}}],
    messages:[{text:title, channel:{types:['title']}},{text:body,channel:{types:['web']}}]};
}

test('a saved contact cannot override the alarm door and entrance sensors remain configurable',async()=>{
  const window={};
  const saved={door:'binary_sensor.other',motion:'binary_sensor.custom_motion'};
  const ctx=vm.createContext({window,location:{origin:'test'},localStorage:{getItem:()=>JSON.stringify(saved)}});
  for (const file of ['config','sensors']) vm.runInContext(fs.readFileSync(__dirname+'/js/'+file+'.js','utf8'),ctx);
  window.PanelSensors.apply();
  const {wifiEntry}=await import('./ha/presence.mjs');
  const entry=wifiEntry(['device_tracker.test'],'9'.repeat(18));
  assert.ok(entry.actions.at(-2).value_template.includes(window.PANEL_CONFIG.door));
  assert.equal(window.PANEL_CONFIG.peephole.motion,saved.motion);
  const p=await loadPanel();
  assert.equal(p.tile().match(/data-act="sensors"/g).length,1);
});

test('equipment failures and general information do not affect train status',async()=>{
  const p=await loadPanel();
  p.traffic([
    notice("Panne d’un ascenseur","REDUCED_SERVICE","Station A, niveau 0"),
    notice("Travaux","NO_SERVICE","<p>Escalier mécanique indisponible</p>"),
    notice("Escalator out of order","MODIFIED_SERVICE"),
    notice("Information voyageurs","OTHER_EFFECT"),
    {...notice("Trafic interrompu","NO_SERVICE"),status:"future"}
  ]);
  assert.match(p.metro(),/Traffic normal/);
  assert.doesNotMatch(p.metro(),/lineInfo/);
});

test('keep actual train impacts in order and exclude elevators from totals and details',async()=>{
  const p=await loadPanel();
  p.traffic([
    notice('Ascenseur indisponible','NO_SERVICE'),
    notice('Retards','SIGNIFICANT_DELAYS'),
    notice('Travaux','OTHER_EFFECT','La station est fermée, ascenseur inaccessible.'),
    notice('Interruption du trafic','NO_SERVICE','Reprise estimée à 17h.')
  ]);
  assert.match(p.metro(),/Service suspended/);
  assert.match(p.metro(),/\+2</);
  const html=p.details();
  assert.doesNotMatch(html,/Ascenseur indisponible/);
  assert.match(html,/Interruption du trafic.*17h.*Retards.*station est fermée/);
  p.traffic([notice('Trafic perturbé','UNKNOWN_EFFECT')]);
  assert.match(p.metro(),/Service disrupted/);
  p.traffic(undefined);
  assert.doesNotMatch(p.metro(),/Traffic normal/);
  assert.doesNotMatch(p.details(),/Traffic normal/);
});

test('Line B refreshes a short northbound feed once during partial disruption',async()=>{
  const p=await loadPanel(), {departures,traffic}=p.C.transit.lines[1];
  const now=new Date().setHours(19,15,0,0), calls=[];
  p.ha.clockOffset=now-Date.now();
  p.ha.callService=async (domain,service,data,id)=>calls.push([domain,service,id]);
  function train(seconds,dest='North Terminal',status='onTime'){
    return {MonitoredVehicleJourney:{DestinationName:[{value:dest}],MonitoredCall:{
      ExpectedDepartureTime:new Date(now+seconds*1000).toISOString(),DepartureStatus:status}}};
  }
  const visits=[train(-6),train(30,undefined,'cancelled'),train(260,'South Park'),train(71)];
  p.ha.states[departures]={state:'4',last_updated:now-177000,attributes:{MonitoredStopVisit:visits}};
  p.ha.states[traffic]={state:'0',attributes:{disruptions:[]}};
  p.tick();
  assert.equal(calls.length,0);
  p.ha.states[traffic].attributes.disruptions.push(notice('Trafic interrompu entre South Park et South Terminal','NO_SERVICE'));
  visits.push(train(230));
  p.tick();
  assert.equal(calls.length,0);
  visits.pop();
  p.tick();p.tick();
  assert.match(p.metro(),/tr-next num">1<small> min.*Service disrupted/);
  assert.doesNotMatch(p.metro(),/Service suspended|>Now<|>4 min</);
  assert.deepEqual(calls,[['homeassistant','update_entity',departures]]);
  visits.pop();
  p.saved.set('transitRefresh',JSON.stringify({day:new Date(now).setHours(0,0,0,0),count:72}));
  p.tick();
  assert.match(p.metro(),/No prediction/);
  assert.equal(calls.length,1);
});

test('The motion tile uses the latest on time even after motion cleared',async()=>{
  const p=await loadPanel();
  assert.equal(p.ha.query.type,'history/history_during_period');
  assert.equal(p.ha.query.entity_ids.join(),p.C.peephole.motion);
  const now=Date.now()/1000;
  await p.history([{s:'on',lu:now-1200},{s:'off',lu:now-1150},{s:'on',lc:now-420,lu:now-360},{s:'off',lu:now-60}]);
  assert.match(p.tile(),/7 min ago/);
  assert.match(p.tile(),/Battery 85%/);
  p.motion('on',2);
  assert.match(p.tile(),/Motion now/);
  p.motion('off',0);
  assert.match(p.tile(),/2 min ago/);
});

test('Live motion wins over older history and lost connection never sets a new detection',async()=>{
  const p=await loadPanel();
  p.motion('on',3);
  p.motion('off',1);
  await p.history([{s:'on',lu:Date.now()/1000-1800}]);
  p.motion('unavailable',0);
  assert.match(p.tile(),/3 min ago/);
  assert.match(p.tile(),/Unavailable/);
});

test('motion history reconnect covers the gap without repeatedly loading a week', async () => {
  const p = await loadPanel();
  assert.ok(Date.parse(p.ha.query.start_time) <= Date.now() - 7 * 86400000);
  await p.history([]);
  p.ha.connected('disconnected');
  p.ha.clockOffset = 10 * 60000;
  p.ha.connected('connected');
  const start = Date.parse(p.ha.query.start_time);
  assert.ok(start >= Date.now() - 61000 && start <= Date.now() - 60000);
  await p.history([{s:'on',lc:Date.now()/1000 + 300}]);
  assert.match(p.tile(), /5 min ago/);
});

test('empty history preserves battery and metro statuses distinguish missing, unknown and unavailable',async()=>{
  const p=await loadPanel();
  await p.history([]);
  assert.match(p.tile(),/No motion recorded/);
  assert.match(p.tile(),/Battery 85%/);
  const line=p.C.transit.lines[0];
  p.ha.states[line.departures]={state:'unknown'};
  p.ha.states[line.traffic]={state:'unavailable'};
  p.ha.changed([line.departures,line.traffic]);
  assert.doesNotMatch(p.metro(),/Check sensors|metroCheck/);
  assert.equal(p.metro().match(/Sensor missing/g).length,4);
  assert.match(p.metro(),/Unknown/);
  assert.match(p.metro(),/Unavailable/);
});
