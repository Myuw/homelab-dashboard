const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

async function simulation({frame=false,vacuum=false}={}) {
  const events={}, elements={}, timers=new Set();
  let time=Date.now(), mock;
  const window={PANEL_DEMO:true,innerWidth:1280, innerHeight:800,addEventListener(){}};
  if(frame) window.frameAuth={start:async()=>null};
  const document={
    addEventListener(name,fn,capture){if(name!=='click'||!capture)events[name]=fn;},
    removeEventListener(){},
    body:{classList:{toggle(){}}},
    querySelector(selector){return elements[selector] ||= {style:{},innerHTML:''};}
  };
  const ctx=vm.createContext({window,document,location:{hash:''},setInterval(fn,ms){if(ms===1000)events.tick=fn;},
    Date:class extends Date {static now(){return time;}},
    setTimeout(fn,delay){const timer={fn,at:time+delay}; timers.add(timer);return timer;},
    clearTimeout(timer){timers.delete(timer);}
  });
  for (const file of ['config','icons','i18n','mock','panel'])
    vm.runInContext(fs.readFileSync(__dirname+'/js/'+file+'.js','utf8'),ctx);
  window.HAMock=class extends window.HAMock {constructor(){super(); mock=this;}};
  async function advance(ms) {
    // Let resolved promises settle before advancing to the next simulated timer.
    await new Promise(resolve=>setImmediate(resolve));
    const end=time+ms;
    for (;;) {
      const t=[...timers].sort((a,b)=>a.at-b.at)[0];
      if (!t || t.at>end) break;
      timers.delete(t);time=t.at;t.fn();
      await new Promise(resolve=>setImmediate(resolve));
    }
    time=end;
  }
  if(vacuum) window.PANEL_CONFIG.vacuum='vacuum.test';
  await events.DOMContentLoaded();
  await advance(50);
  const c=window.PANEL_CONFIG;
  const click=(action,attrs={})=>events.click({target:{closest:()=>({
    getAttribute:key=>key==='data-act'?action:attrs[key]})}});
  return {mock,c,advance,click,elements,now:()=>time,alarm:()=>mock.states[c.alarm].state,
    tick:events.tick,ambient:()=>elements['#ambient'].className,
    touch:()=>events.pointerdown({preventDefault(){},stopPropagation(){}}),
    sound:()=>mock.states[c.siren.entity].state,
    html:id=>elements['#'+id].innerHTML,
    key:(scope,k)=>click('key',{'data-k':k,'data-scope':scope}),
    async submit(scope,code) {
      for (const key of [...code,'ok']) this.key(scope,key);
      await advance(250);
    }};
}

test('Dock waits for Stop, ignores repeat taps and never offers Start between commands',async()=>{
  const p=await simulation({vacuum:true});
  const calls=[],send=p.mock.callService.bind(p.mock);
  p.mock.callService=(...args)=>{calls.push(args);return send(...args);};
  p.mock._set(p.c.vacuum,'cleaning');
  assert.match(p.html('tiles'),/Stop & dock/);
  const dock=()=>p.click('vac',{'data-s':'return_to_base'});
  dock();dock();
  assert.match(p.html('tiles'),/Stopping…/);
  assert.deepEqual(calls.map(c=>c[1]),['stop']);
  await p.advance(250);
  assert.equal(p.mock.states[p.c.vacuum].state,'idle');
  assert.match(p.html('tiles'),/Docking…/);
  assert.doesNotMatch(p.html('tiles'),/data-act="vac"/);
  assert.deepEqual(calls.map(([domain,service,,id])=>[domain,service,id]),[
    ['vacuum','stop',p.c.vacuum],['vacuum','return_to_base',p.c.vacuum]
  ]);
  await p.advance(250);
  assert.match(p.html('tiles'),/Going home/);
  await p.advance(6000);
  assert.match(p.html('tiles'),/Docked.*data-s="start"/);
});

test('Dock waits for the vacuum state even when Stop returns immediately',async()=>{
  const p=await simulation({vacuum:true});
  const calls=[];
  p.mock.callService=async(_,service)=>{calls.push(service);};
  p.mock._set(p.c.vacuum,'cleaning',{supported_features:28700});
  p.click('vac',{'data-s':'return_to_base'});
  await p.advance(2000);
  assert.deepEqual(calls,['stop']);
  assert.match(p.html('tiles'),/Stopping…/);
  p.mock._set(p.c.vacuum,'idle');
  await p.advance(0);
  assert.deepEqual(calls,['stop','return_to_base']);
  p.mock._set(p.c.vacuum,'returning');
  await p.advance(15000);
  assert.doesNotMatch(p.html('tiles'),/Stop & dock/);
  assert.deepEqual(calls,['stop','return_to_base']);
});

test('an ignored Stop falls back to Pause once and waits before docking',async()=>{
  const p=await simulation({vacuum:true});
  const calls=[],send=p.mock.callService.bind(p.mock);
  p.mock.callService=async(...args)=>{
    calls.push(args[1]);
    if(args[1]!=='stop')return send(...args);
  };
  p.mock._set(p.c.vacuum,'cleaning',{supported_features:28700});
  p.click('vac',{'data-s':'return_to_base'});
  await p.advance(3000);
  assert.deepEqual(calls,['stop','pause']);
  await p.advance(250);
  assert.equal(p.mock.states[p.c.vacuum].state,'paused');
  assert.deepEqual(calls,['stop','pause','return_to_base']);
  await p.advance(6500);
  assert.match(p.html('tiles'),/Docked/);
});

test('no late dock after a timeout, lost connection or automatic return',async()=>{
  for(const outcome of ['timeout','offline','returning','docked']) {
    const p=await simulation({vacuum:true});
    const calls=[];
    p.mock.callService=async(domain,service)=>{if(domain==='vacuum')calls.push(service);};
    p.mock._set(p.c.vacuum,'cleaning');
    p.click('vac',{'data-s':'return_to_base'});
    await p.advance(100);
    if(outcome==='offline')p.mock.demo('offline');
    else if(outcome==='timeout')await p.advance(15000);
    else p.mock._set(p.c.vacuum,outcome);
    await p.advance(1);
    assert.doesNotMatch(p.html('tiles'),/Stopping…|Docking…/);
    if(outcome==='timeout'||outcome==='offline')
      assert.match(p.elements['#toast'].textContent,/Vacuum command not confirmed/);
    await p.advance(5000);
    p.mock._set(p.c.vacuum,'idle');
    await p.advance(1);
    assert.deepEqual(calls,['stop']);
  }
});

test('vacuum waits for delayed state updates and reports a failed Stop without sending GoHome',async()=>{
  const p=await simulation({vacuum:true});
  const calls=[];
  p.mock.callService=async(domain,service)=>{
    calls.push(service);
    if(service==='stop') throw Error('Stop rejected');
  };
  p.click('vac',{'data-s':'start'});
  await p.advance(500);
  p.mock._set(p.c.vacuum,'idle');
  assert.match(p.html('tiles'),/Starting…/);
  p.mock._set(p.c.vacuum,'cleaning');
  await p.advance(0);
  assert.match(p.html('tiles'),/Stop & dock/);
  p.mock._set(p.c.vacuum,'paused');
  assert.match(p.html('tiles'),/data-s="return_to_base"/);
  p.click('vac',{'data-s':'return_to_base'});
  await p.advance(1);
  assert.deepEqual(calls,['start','stop']);
  assert.match(p.elements['#toast'].textContent,/Stop rejected/);
  assert.match(p.html('tiles'),/data-s="return_to_base"/);
  p.click('vac',{'data-s':'start'});
  await p.advance(15000);
  assert.match(p.elements['#toast'].textContent,/Vacuum command not confirmed/);
  assert.match(p.html('tiles'),/data-s="start"/);
});

test('90-second idle clock shows weather and colors alarm and door independently',async()=>{
  const p=await simulation();
  const statuses=()=>[...p.html('ambient').matchAll(/<span class="(is-clear|is-alert)">/g)].map(m=>m[1]);
  await p.advance(89949);p.tick();
  assert.doesNotMatch(p.ambient(),/is-on/);
  await p.advance(1);p.tick();
  assert.match(p.ambient(),/is-on/);
  assert.deepEqual(statuses(),['is-clear','is-clear']);
  assert.match(p.html('ambient'),/7°.*Partly cloudy.*Take an umbrella/);
  p.mock._set(p.c.peephole.motion,'on');
  assert.match(p.ambient(),/is-on/);
  assert.deepEqual(statuses(),['is-clear','is-clear']);
  p.mock.demo('door');
  assert.deepEqual(statuses(),['is-clear','is-alert']);
  assert.match(p.html('ambient'),/Front door · Open/);
  p.mock.demo('door');
  p.mock.demo('armed');
  assert.deepEqual(statuses(),['is-alert','is-clear']);
  p.mock._alarm('disarmed');
  p.mock._set(p.c.door,'unavailable');
  assert.deepEqual(statuses(),['is-clear','is-alert']);
  assert.match(p.html('ambient'),/Front door · Unavailable/);
  p.mock._set(p.c.door,'off');
  assert.deepEqual(statuses(),['is-clear','is-clear']);
  p.mock.demo('offline');
  assert.deepEqual(statuses(),['is-alert','is-alert']);
  assert.doesNotMatch(p.html('ambient'),/Disarmed|Closed|7°/);
  p.touch();
  assert.doesNotMatch(p.ambient(),/is-on/);
});

test('idle ticks and hidden updates leave markup alone, then wake shows the latest data',async()=>{
  const p=await simulation();
  await p.advance(90000);
  // Exercise transit ticks without crossing midnight or a forecast expiry.
  const start=new Date(p.now());
  p.mock.clockOffset=start.setHours(start.getHours()+4,0,0,0)-p.now();
  p.tick();
  const clock=p.elements['.amb-clock'], previous=clock.textContent;
  const writes=[];
  for (const id of ['ambient','wx','tiles','transit','alarm','sheet','takeover']) {
    let markup=p.html(id);
    Object.defineProperty(p.elements['#'+id],'innerHTML',{
      get(){return markup;},set(html){writes.push(id);markup=html;}
    });
  }
  const dep=p.c.transit.lines[0].departures;
  p.mock._set(p.c.peephole.battery,'42');
  p.mock.demo('disrupt');
  await p.advance(3*60000);p.tick();
  p.mock._set(dep,'3');
  await p.advance(60000);p.tick();
  p.mock._set(dep,'unavailable');
  assert.notEqual(clock.textContent,previous);
  assert.deepEqual(writes,[]);
  p.mock.clockOffset=0;
  p.touch();
  assert.match(p.html('tiles'),/Battery 42%/);
  assert.match(p.html('transit'),/tr-estimate.*Service disrupted/);
  assert.doesNotMatch(p.ambient(),/is-on/);
  p.mock._emit([dep]);
  assert.equal(writes.filter(id=>id==='transit').length,1);
});

test('front door details are live, read-only and yield to entry or idle',async()=>{
  const p=await simulation();
  assert.match(p.html('tiles'),/button[^>]+data-act="doorInfo"/);
  p.mock.callService=()=>assert.fail('read-only door view must not send a command');
  p.click('doorInfo');
  assert.match(p.html('sheet'),/Front door.*Closed.*Last change/);
  p.mock.demo('door');
  assert.match(p.html('sheet'),/Open.*Last change/);
  p.mock._set(p.c.door,'unavailable');
  assert.match(p.html('sheet'),/Unavailable/);
  assert.doesNotMatch(p.html('sheet'),/Last change|Closed|sensors/);
  p.mock._set(p.c.door,'off');
  await p.advance(90000);p.tick();
  assert.equal(p.html('sheet'),'');
  assert.match(p.ambient(),/is-on/);
  p.mock.demo('armed');p.click('doorInfo');p.mock.demo('door');
  assert.equal(p.html('sheet'),'');
  assert.match(p.html('takeover'),/pad-keys/);
});

test('main page has one forecast widget and idle state retains the alarm takeover',async()=>{
  const index=fs.readFileSync(__dirname+'/index.html','utf8');
  assert.doesNotMatch(index,/id="weather"/);
  assert.equal(index.match(/data-act="week"/g).length,1);
  const p=await simulation();
  p.mock.demo('armed');
  await p.advance(90000);p.tick();
  p.mock.demo('door');
  assert.doesNotMatch(p.ambient(),/is-on/);
  assert.match(p.html('takeover'),/data-count="tk">30</);
});

test('weather header separates current readings from the next hours and uses the wet icon on both screens',async()=>{
  const p=await simulation();
  await p.advance(90000);p.tick();
  assert.match(p.html('wx'),/7°.*Partly cloudy.*Take an umbrella.*Rain from/);
  assert.equal(p.html('wx').match(/class="fc-t num"/g).length,12);
  assert.match(p.html('wx'),/80%/);
  assert.match(p.html('ambient'),/amb-rain is-wet/);
  p.mock.rainy=false;
  p.mock.statusListeners.forEach(fn=>fn('connected'));
  await p.advance(250);
  assert.doesNotMatch(p.html('ambient'),/amb-rain is-wet/);
  p.touch();
  assert.match(p.html('wx'),/No umbrella needed/);
  p.mock._set(p.c.weather,'rainy',{temperature:0});
  assert.match(p.html('wx'),/>0°.*Take an umbrella.*Rain now/);
  await p.advance(90000);p.tick();
  assert.match(p.html('ambient'),/amb-rain is-wet/);
});

test('hourly range includes the current temperature at either extreme and needs a forecast',async()=>{
  const p=await simulation();
  await p.advance(250);
  const hour={datetime:new Date(Date.now()+3600000).toISOString(),temperature:9};
  p.mock.callService=async()=>({response:{[p.c.weather]:{forecast:[hour]}}});
  p.mock.statusListeners.forEach(fn=>fn('connected'));
  await new Promise(resolve=>setImmediate(resolve));
  p.mock._set(p.c.weather,'cloudy',{temperature:9.5});
  assert.match(p.html('wx'),/>10°.*9°–10° until \d\d:\d\d/);
  p.mock._set(p.c.weather,'cloudy',{temperature:0});
  assert.match(p.html('wx'),/>0°.*0°–9° until/);
  hour.temperature=null;
  p.mock._emit([p.c.weather]);
  assert.doesNotMatch(p.html('wx'),/° until/);
});

test('Local rain timing and probability update both umbrella displays without changing the Met.no strip',async()=>{
  const p=await simulation();
  p.mock.rainy=false;
  await p.advance(90000);p.tick();
  const chance=value=>p.mock._set(p.c.rainProbability,value);
  const forecast=()=>p.html('wx').split('class="fc-strip"')[1];
  p.touch();
  assert.match(p.html('wx'),/No umbrella needed.*20% chance/);
  for (const value of ['30','49']) {
    chance(value);
    assert.match(p.html('wx'),/Umbrella optional/);
    await p.advance(90000);p.tick();
    assert.match(p.html('ambient'),/amb-rain is-possible/);
    p.touch();
  }
  chance('50');
  assert.match(p.html('wx'),/Take an umbrella.*50% chance/);
  await p.advance(90000);p.tick();
  assert.match(p.html('ambient'),/amb-rain is-wet/);
  p.touch();
  const met=forecast(), start=p.now();
  p.mock._set(p.c.nextRain,new Date(start+15*60000).toISOString(),{forecast_time_ref:new Date(start).toISOString()});
  chance('0');
  assert.match(p.html('wx'),/Take an umbrella.*Rain from/);
  assert.equal(forecast(),met);
  await p.advance(21*60000);p.tick();
  p.touch();
  assert.match(p.html('wx'),/No umbrella needed.*0% chance/);
  chance('105');
  assert.match(p.html('wx'),/Low rain risk/);
  chance('unavailable');
  p.mock._set(p.c.nextRain,'unavailable');
  p.mock.rainy=true;
  p.mock.statusListeners.forEach(fn=>fn('connected'));
  await p.advance(250);
  assert.match(p.html('wx'),/Take an umbrella.*Rain from/);
});

test('Met.no trace precipitation is optional and the configured threshold is blue',async()=>{
  const p=await simulation();
  await p.advance(250);
  const hour={datetime:new Date(Date.now()+3600000).toISOString(),condition:'cloudy',precipitation:0.1};
  p.mock.callService=async()=>({response:{[p.c.weather]:{forecast:[hour]}}});
  p.mock.statusListeners.forEach(fn=>fn('connected'));
  await p.advance(90000);p.tick();
  assert.match(p.html('ambient'),/Umbrella optional/);
  hour.precipitation=0.3;
  p.mock._emit([p.c.weather]);
  assert.match(p.html('ambient'),/Take an umbrella/);
});

test('a provider outage switches current, hourly, daily and idle weather, then recovers',async()=>{
  const p=await simulation();
  await p.advance(90000);p.tick();
  const {weather,weatherFallback}=p.c;
  const calls=[],call=p.mock.callService.bind(p.mock);
  p.mock.callService=(...args)=>{calls.push([args[2].type,args[3]]);return call(...args);};
  p.mock.states[weatherFallback]={state:'cloudy',attributes:{temperature:9.7}};
  p.mock.rainy=false;
  p.mock._set(weather,'unavailable');
  await p.advance(300);
  p.touch();
  for (const id of ['ambient','wx']) assert.match(p.html(id),/10°.*Cloudy.*No umbrella needed/);
  assert.match(p.html('wx'),/fc-strip/);
  p.click('week');
  await p.advance(300);
  assert.equal(p.html('sheet').match(/scope="row"/g).length,7);
  assert.deepEqual(calls,[['hourly',weatherFallback],['daily',weatherFallback]]);
  p.click('closeSheet');
  p.mock._set(weather,'sunny',{temperature:8});
  await p.advance(300);
  assert.deepEqual(calls.at(-1),['hourly',weather]);
  assert.match(p.html('wx'),/8°.*Sunny/);
});

test('an empty or timed-out Met.no response can still load local rain forecasts',async()=>{
  const p=await simulation();
  await p.advance(300);
  p.mock.states[p.c.weatherFallback]={state:'cloudy',attributes:{temperature:9}};
  for (const failure of [()=>Promise.resolve({}),()=>Promise.reject({code:'timeout'})]) {
    const calls=[];
    p.mock.callService=(_domain,_action,_data,id,_respond,timeoutMs)=>{
      calls.push([id,timeoutMs]);
      if (id===p.c.weather) return failure();
      const hour={datetime:new Date(p.now()+3600000).toISOString(),temperature:6,condition:'rainy'};
      return Promise.resolve({response:{[id]:{forecast:[hour]}}});
    };
    p.mock.statusListeners.forEach(fn=>fn('connected'));
    await p.advance(0);
    assert.deepEqual(calls,[[p.c.weather,7000],[p.c.weatherFallback,7000]]);
    assert.match(p.html('wx'),/Take an umbrella.*6°/);
  }
});

test('a missed Line A poll only shows a labelled future estimate for under four minutes',async()=>{
  const p=await simulation();
  const id=p.c.transit.lines[0].departures;
  await p.advance(150000);
  p.mock._set(id,'unavailable');
  assert.match(p.html('transit'),/≈ 6 min.*updated/);
  assert.doesNotMatch(p.html('transit'),/Check sensors/);
  await p.advance(90000);
  p.mock._emit([id]);
  assert.doesNotMatch(p.html('transit'),/tr-estimate/);
  assert.match(p.html('transit'),/Unavailable/);
  p.mock._set(id,'8');
  assert.doesNotMatch(p.html('transit'),/Unavailable|tr-estimate/);
});

test('invalid PRIM responses cannot block the entry keypad',async()=>{
  const p=await simulation();
  const line=p.c.transit.lines[0];
  p.mock.demo('armed');
  p.mock.states[line.departures].attributes.MonitoredStopVisit={};
  p.mock.states[line.traffic].attributes.disruptions=[{messages:{}}];
  p.mock.demo('door');
  p.mock._emit([line.departures,line.traffic]);
  assert.match(p.html('takeover'),/pad-keys/);
  assert.match(p.html('transit'),/Unavailable.*Unavailable/);
  p.mock._set(line.departures,'2',{MonitoredStopVisit:[null,{}]});
  p.mock._set(line.traffic,'1',{disruptions:[null,{messages:[null,{text:'Trafic perturbé',channel:{types:{}}}]}]});
  assert.match(p.html('transit'),/Service disrupted/);
  await p.submit('tk','1234');
  assert.equal(p.alarm(),'disarmed');
});

test('metro line details close at the normal idle deadline',async()=>{
  const p=await simulation();
  p.mock.demo('disrupt');
  p.click('lineInfo',{'data-i':'1'});
  assert.match(p.html('sheet'),/Trafic|trafic/);
  await p.advance(90000);p.tick();
  assert.equal(p.html('sheet'),'');
  assert.match(p.ambient(),/is-on/);
});

test('only recent, newer doorbell timestamps wake the panel',async()=>{
  const p=await simulation();
  const ring=s=>p.mock._set(p.c.doorbell,s);
  const now=Date.now();
  for (const value of ['unknown','unavailable','bad',new Date(now-46000).toISOString(),new Date(now+10000).toISOString()]) {
    ring(value);
    assert.equal(p.html('takeover'),'');
  }
  const stamp=new Date(now-1000).toISOString();
  ring(stamp);
  assert.match(p.html('takeover'),/Someone is at the door/);
  p.click('dismiss');
  ring('unavailable');ring(stamp);
  assert.equal(p.html('takeover'),'');
  await p.advance(90000);p.tick();
  assert.match(p.ambient(),/is-on/);
  p.mock.demo('ring');
  assert.doesNotMatch(p.ambient(),/is-on/);
  assert.match(p.html('takeover'),/Someone is at the door/);
  await p.advance(45000);p.tick();
  assert.equal(p.html('takeover'),'');
});

test('expired dry forecasts disappear on both screens and a fresh rain warning still works',async()=>{
  const p=await simulation();
  p.mock.rainy=false;
  await p.advance(90000);p.tick();
  assert.match(p.html('ambient'),/No umbrella needed/);
  p.mock.callService=async()=>{throw Error('offline');};
  p.mock.reconnect();
  await p.advance(4001);
  p.touch();
  assert.match(p.html('wx'),/No umbrella needed/);
  await p.advance(3600000);p.tick();
  p.mock._emit([p.c.weather]);
  p.touch();
  assert.doesNotMatch(p.html('wx'),/fc-strip|No umbrella needed/);
  assert.doesNotMatch(p.html('ambient'),/No umbrella needed/);
  p.mock._set(p.c.weather,'unavailable');
  await p.advance(90000);p.tick();
  for (const id of ['wx','ambient']) assert.match(p.html(id),/Rain risk unknown/);
  const ref=new Date(p.now()).toISOString();
  p.mock._set(p.c.nextRain,ref,{forecast_time_ref:ref});
  p.touch();
  for(const id of ['wx','ambient']) assert.match(p.html(id),/Take an umbrella/);
  let refreshed=false;
  p.mock.callService=async()=>{refreshed=true;return {};};
  p.mock._set(p.c.weather,'cloudy',{temperature:8});
  assert.ok(refreshed);
});

test('both rain feeds default to blue at 50 percent',async()=>{
  const p=await simulation();
  delete p.c.rainChance;
  p.mock.rainy=false;
  await p.advance(250);
  p.mock._set(p.c.rainProbability,'50');
  assert.match(p.html('wx'),/Take an umbrella.*50%/);
  p.mock._set(p.c.rainProbability,'unknown');
  const hour={datetime:new Date(Date.now()+3600000).toISOString(),precipitation_probability:50};
  p.mock.callService=async()=>({response:{[p.c.weather]:{forecast:[hour]}}});
  p.mock.statusListeners.forEach(fn=>fn('connected'));
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(p.html('wx'),/Take an umbrella.*fc is-wet/);
});

test('unanswered disarm reconnects once, never retries a PIN and ignores a late reply',async()=>{
  const p=await simulation();
  p.mock.demo('armed');p.mock.demo('door');
  const requests=[],call=p.mock.callService.bind(p.mock);
  p.mock.callService=(...args)=>args[0]==='alarm_control_panel'
    ? new Promise((resolve,reject)=>requests.push({resolve,reject})) : call(...args);
  await p.submit('tk','0000');
  await p.advance(4749);
  assert.match(p.html('takeover'),/is-busy/);
  await p.advance(1);
  assert.match(p.html('banner'),/Reconnecting/);
  assert.doesNotMatch(p.html('takeover'),/is-busy/);
  await p.advance(4001);
  assert.equal(requests.length,1);
  await p.submit('tk','1234');
  requests[0].reject({code:'invalid_code'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(p.html('takeover'),/is-busy/);
  assert.doesNotMatch(p.html('takeover'),/Wrong code/);
  requests[1].resolve();
  p.mock._alarm('disarmed');
  await p.advance(6000);
  assert.equal(requests.length,2);
  assert.equal(p.html('takeover'),'');
  assert.equal(p.html('banner'),'');
});

test('one frame tap arms Away without a code, counts down 30 seconds, then requires a PIN to disarm',async()=>{
  const p=await simulation({frame:true});
  assert.equal(p.c.alarm,'alarm_control_panel.example');
  const calls=[],call=p.mock.callService.bind(p.mock);
  p.mock.callService=(...args)=>{calls.push(args);return call(...args);};
  p.click('arm');
  assert.doesNotMatch(p.html('sheet'),/data-act="mode"|pad-keys/);
  assert.equal(calls.length,1);
  p.click('arm');
  assert.equal(calls.length,1);
  assert.equal(calls[0][1],'alarm_arm_away');
  assert.equal('code' in calls[0][2],false);
  await p.advance(250);
  assert.equal(p.html('sheet'),'');
  assert.match(p.html('alarm'),/0:30/);
  await p.advance(29999);
  assert.equal(p.alarm(),'arming');
  await p.advance(1);
  assert.equal(p.alarm(),'armed_away');
  p.click('disarm');
  await p.submit('sheet','5555');
  assert.equal(p.alarm(),'armed_away');
  await p.submit('sheet','1234');
  assert.equal(p.alarm(),'disarmed');
  assert.match(p.html('alarm'),/by code/);
  assert.doesNotMatch(p.html('alarm'),/Keypad|1234/i);
  p.mock._set(p.c.alarm,null,{changed_by:'Wi-Fi arrival'});
  assert.match(p.html('alarm'),/by Wi-Fi arrival/);
});

test('failed frame arming offers a retry without a mode picker',async()=>{
  const p=await simulation({frame:true});
  const call=p.mock.callService;
  p.mock.callService=()=>Promise.reject(new Error('door open'));
  p.click('arm');
  await p.advance(0);
  assert.match(p.html('sheet'),/Could not arm/);
  assert.doesNotMatch(p.html('sheet'),/data-act="mode"|pad-keys/);
  assert.match(p.html('sheet'),/data-act="arm"/);
  p.mock.callService=call;
  p.click('arm');
  await p.advance(250);
  assert.equal(p.alarm(),'arming');
});

test('Cancel requires a PIN even with ten seconds left',async()=>{
  const p=await simulation({frame:true});
  p.click('arm');
  await p.advance(20250);
  assert.match(p.html('alarm'),/Cancel/);
  p.click('disarm');
  assert.match(p.html('sheet'),/pad-keys/);
  await p.submit('sheet','');
  await p.submit('sheet','9999');
  assert.equal(p.alarm(),'arming');
  await p.submit('sheet','1234');
  await p.advance(11000);
  assert.equal(p.alarm(),'disarmed');
  assert.equal(p.sound(),'off');
});

test('missing or enabled arm PIN requirement still opens keypad',async()=>{
  const p=await simulation({frame:true});
  delete p.mock.states[p.c.alarm].attributes.code_arm_required;
  p.click('arm');
  assert.match(p.html('sheet'),/pad-keys/);
  await p.submit('sheet','');
  assert.equal(p.alarm(),'disarmed');
  p.mock.states[p.c.alarm].attributes.code_arm_required=true;
  await p.submit('sheet','9999');
  assert.match(p.html('sheet'),/Wrong code/);
  assert.equal(p.alarm(),'disarmed');
  await p.submit('sheet','1234');
  assert.equal(p.alarm(),'arming');
  await p.advance(30000);
  assert.equal(p.alarm(),'armed_away');
  p.click('disarm');
  await p.submit('sheet','1234');
  assert.equal(p.alarm(),'disarmed');
});

test('Home entry accepts the demo PIN before the 30s deadline and cancels the siren',async()=>{
  const p=await simulation();
  p.click('arm');
  assert.match(p.html('sheet'),/data-m="away"/);
  assert.match(p.html('sheet'),/data-m="home"/);
  assert.doesNotMatch(p.html('sheet'),/data-m="night"/);
  p.click('mode',{'data-m':'home'});
  assert.doesNotMatch(p.html('sheet'),/pad-keys/);
  await p.advance(250);
  assert.equal(p.alarm(),'armed_home');
  p.mock.demo('door');
  assert.match(p.html('takeover'),/data-count="tk">30</);
  await p.advance(29000);
  await p.submit('tk','1234');
  await p.advance(5000);
  assert.equal(p.alarm(),'disarmed');
  assert.equal(p.sound(),'off');
  assert.equal(p.html('takeover'),'');
});

test('wrong code cannot postpone entry, correct PIN stops a triggered mock siren',async()=>{
  const p=await simulation();
  p.mock.demo('armed');p.mock.demo('door');
  await p.submit('tk','5555');
  assert.match(p.html('takeover'),/Wrong code/);
  await p.advance(29749);
  assert.equal(p.sound(),'off');
  p.key('tk','1');
  await p.advance(1);
  assert.equal(p.alarm(),'triggered');
  assert.equal(p.sound(),'on');
  await p.submit('tk','234');
  assert.equal(p.alarm(),'disarmed');
  assert.equal(p.sound(),'off');
});

test('unanswered entry runs the mock siren for 180s',async()=>{
  const p=await simulation();
  p.mock.demo('armed');p.mock.demo('door');p.mock.demo('door');
  await p.advance(30000+179999);
  assert.equal(p.sound(),'on');
  await p.advance(1);
  assert.equal(p.sound(),'off');
});

test('automatic arming has no extra delay when the router reports the second phone away',async()=>{
  const {wifiEntry,bothAway,networkGuard}=await import('./ha/presence.mjs');
  const one='device_tracker.first',two='device_tracker.second',code='9'.repeat(18);
  for(const ids of [[],[one],[one,one],[one,'unknown']]) assert.throws(()=>bothAway(ids));
  const away=bothAway([one,two]);
  assert.deepEqual(away.triggers,[{trigger:'state',entity_id:[one,two],from:'home',to:'not_home'}]);
  assert.deepEqual(wifiEntry([one,two],code).triggers[0].entity_id,[one,two]);
  assert.deepEqual(away.actions.slice(-3,-1),[one,two].map(entity_id=>({condition:'state',entity_id,state:'not_home'})));
  assert.deepEqual(away.actions.at(-1),{action:'alarmo.arm',
    data:{entity_id:'alarm_control_panel.example',mode:'away',skip_delay:true}});
  const phoneChecks=away.actions.filter(a=>a.condition==='state' && [one,two].includes(a.entity_id));
  const bothAbsent=(first,second)=>phoneChecks.every(a=>({[one]:first,[two]:second})[a.entity_id]===a.state);
  assert.equal(bothAbsent('not_home','home'),false);
  assert.equal(bothAbsent('home','not_home'),false);
  assert.equal(bothAbsent('not_home','unavailable'),false);
  assert.equal(bothAbsent('not_home','not_home'),true);
  const entry=wifiEntry([one],code);
  assert.equal(entry.triggers[0].from,'not_home');
  assert.equal(entry.triggers[0].to,'home');
  assert.deepEqual(away.actions[1],networkGuard([one,two]));
  assert.deepEqual(entry.actions[1],networkGuard([one]));
  assert.equal(entry.actions[2].timeout,'00:02:00');
  assert.equal(entry.actions[2].continue_on_timeout,false);
  assert.deepEqual(entry.actions[3],networkGuard([one]));
  assert.throws(()=>wifiEntry(['device_tracker.example_display'],code));
  assert.deepEqual(entry.triggers.map(t=>t.entity_id),[[one]]);
  assert.equal(entry.actions.at(-1).action,'alarm_control_panel.alarm_disarm');
  assert.throws(()=>wifiEntry([one],'1234'));
});

test('an acknowledged alarm command still times out when the entity goes missing', async () => {
  for (const state of ['unavailable', 'unknown', null]) {
    const p = await simulation({frame:true});
    const calls = [];
    p.mock.callService = async (domain, service) => { if (domain === 'alarm_control_panel') calls.push(service); };
    p.click('arm');
    p.click('closeSheet');
    p.click('arm');
    assert.doesNotMatch(p.html('sheet'), /closeSheet/);
    await p.advance(50);
    if (state) p.mock._alarm(state);
    else { delete p.mock.states[p.c.alarm]; p.mock._emit([p.c.alarm]); }
    await p.advance(4950);
    assert.equal(p.html('sheet'), '');
    assert.match(p.elements['#toast'].textContent, /No confirmation/);
    assert.match(p.html('banner'), /Reconnecting/);
    await p.advance(4001);
    assert.deepEqual(calls, ['alarm_arm_away']);
  }
});

test('busy disarm cannot be dismissed or repeated and a state update confirms it', async () => {
  const p = await simulation();
  p.mock.demo('armed');
  let calls = 0;
  p.mock.callService = async () => { calls++; };
  p.click('disarm');
  await p.submit('sheet', '1234');
  await p.advance(3000);
  assert.match(p.html('sheet'), /is-busy/);
  p.click('closeSheet');
  p.click('disarm');
  await p.submit('sheet', '1234');
  assert.match(p.html('sheet'), /is-busy/);
  assert.equal(calls, 1);
  p.mock._alarm('disarmed');
  await p.advance(5500);
  assert.equal(p.html('sheet'), '');
  assert.equal(p.html('banner'), '');
});

test('small doorbell clock skew wakes once and refreshes the hidden alarm card', async () => {
  const p = await simulation();
  await p.advance(90000); p.tick();
  p.mock.demo('armed');
  const stamp = new Date(p.now() + 150).toISOString();
  p.mock._set(p.c.doorbell, stamp);
  assert.doesNotMatch(p.ambient(), /is-on/);
  assert.match(p.html('takeover'), /Someone is at the door/);
  p.click('dismiss');
  assert.match(p.html('alarm'), /Disarm/);
  await p.advance(500);
  p.mock._emit([p.c.doorbell]);
  assert.equal(p.html('takeover'), '');
});

test('automatic wakes never extend the 20 second PIN lifetime on either keypad', async () => {
  for (const scope of ['tk', 'sheet']) {
    const p = await simulation();
    p.mock.demo('armed');
    if (scope === 'tk') p.mock.demo('door');
    else p.click('disarm');
    p.key(scope, '1');
    await p.advance(19000);
    p.mock.demo('ring');
    p.mock._emit([p.c.alarm]);
    const id = scope === 'tk' ? 'takeover' : 'sheet';
    assert.match(p.html(id), /<i class="is-on"/);
    await p.advance(1000); p.tick();
    assert.doesNotMatch(p.html(id), /<i class="is-on"/);
  }
});

test('malformed alarm metadata cannot hide entry and sensor updates preserve pressed buttons', async () => {
  const p = await simulation();
  p.mock._alarm('arming', {arm_mode:42, changed_by:123});
  p.click('disarm');
  function unchanged(id) {
    const el = p.elements['#'+id];
    assert.match(el.innerHTML, /pad-keys/);
    let writes = 0, html = el.innerHTML;
    Object.defineProperty(el, 'innerHTML', {get:()=>html, set(value){writes++; html=value;}});
    p.mock._emit([p.c.peephole.battery, p.c.weather]);
    assert.equal(writes, 0);
  }
  unchanged('sheet');
  p.mock._alarm('pending', {changed_by:123, delay:30});
  unchanged('takeover');
  await p.submit('tk','1234');
  assert.equal(p.alarm(), 'disarmed');
});

test('frame respects Home only, multiple non-Away modes and disabled arming', async () => {
  const p = await simulation({frame:true});
  p.c.armModes = ['home'];
  p.click('arm');
  await p.advance(250);
  assert.equal(p.alarm(), 'armed_home');
  p.mock._alarm('disarmed');
  p.c.armModes = ['home','night'];
  p.click('arm');
  assert.match(p.html('sheet'), /data-m="home".*data-m="night"/);
  assert.doesNotMatch(p.html('sheet'), /data-m="away"/);
  p.click('closeSheet');
  p.c.armModes = [];
  p.mock._emit([p.c.alarm]);
  assert.doesNotMatch(p.html('alarm'), /data-act="arm"/);
});

test('unavailable lights stay disabled and device failures never blame the alarm', async () => {
  const p = await simulation();
  const id = 'light.test', cover = 'cover.test';
  p.c.lights = [{entity:id, name:'Test'}];
  p.c.covers = [{entity:cover, name:'Cover'}];
  p.mock.states[id] = {state:'unavailable',attributes:{}};
  p.mock.states[cover] = {state:'open',attributes:{}};
  p.mock._emit([id,cover]);
  assert.match(p.html('tiles'), /data-act="light"[^>]+disabled/);
  const calls = [];
  p.mock.callService = async (domain) => { calls.push(domain); throw Error('rejected'); };
  p.click('light', {'data-e':id});
  assert.equal(calls.length, 0);
  p.mock._set(id,'on');
  p.click('light', {'data-e':id});
  p.click('cover', {'data-e':cover,'data-s':'close_cover'});
  await p.advance(0);
  assert.deepEqual(calls, ['light','cover']);
  assert.match(p.elements['#toast'].textContent, /Device command failed.*rejected/);
});
