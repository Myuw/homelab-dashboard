const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

test('live status requires subscription and stale alarm state clears on disconnect', () => {
  const window = {};
  class Socket {
    readyState = 1;
    send(data) { this.last = JSON.parse(data); }
    receive(msg) { this.onmessage({data: JSON.stringify(msg)}); }
  }
  vm.runInNewContext(fs.readFileSync(__dirname + '/js/ha.js', 'utf8'), {
    window, AbortSignal, WebSocket: Socket, fetch: async () => ({headers: new Map()}),
    setInterval() {}, clearInterval() {}, setTimeout() {}, clearTimeout() {}
  });
  const client = new window.HAClient('https://ha.example', 'fake');
  const alarm = 'alarm_control_panel.alarmo';
  client.start([alarm]);
  const ws = client.ws;
  ws.receive({type:'auth_required'});
  assert.equal(ws.last.access_token, 'fake');
  ws.receive({type:'auth_ok'});
  assert.equal(ws.last.type, 'subscribe_entities');
  assert.equal(client.status, 'connecting');
  const id = ws.last.id;
  ws.receive({type:'result', id, success:true});
  assert.equal(client.status, 'connected');
  ws.receive({type:'event', id, event:{a:{[alarm]:{s:'disarmed'}}}});
  assert.equal(client.states[alarm].state, 'disarmed');
  ws.readyState = 3;
  ws.onclose();
  assert.equal(client.status, 'disconnected');
  assert.equal(client.states[alarm], undefined);
});

test('subscription updates, doorbell events, and reconnect use the current session', async () => {
  const window = {};
  const sockets = [];
  let retry, ping, deadline;
  class Socket {
    constructor(url) {
      assert.equal(url, 'wss://ha.example/api/websocket');
      sockets.push(this);
    }
    readyState = 1;
    send(data) { this.last = JSON.parse(data); }
    receive(msg) { this.onmessage({data: JSON.stringify(msg)}); }
    close() { this.readyState = 3; this.onclose?.(); }
  }
  vm.runInNewContext(fs.readFileSync(__dirname + '/js/ha.js', 'utf8'), {
    window, AbortSignal, WebSocket: Socket, fetch: async () => ({headers: new Map()}),
    setInterval(fn,ms) {if(ms===10000) ping=fn;}, clearInterval() {},
    setTimeout(fn,ms) {if(ms===5000) deadline=fn; else if(ms===1000) retry=fn;}, clearTimeout() {}
  });
  const client = new window.HAClient('https://ha.example', 'fake');
  const alarm = 'alarm_control_panel.alarmo';
  const bell = 'input_button.example_ring';
  client.start([alarm, bell]);
  function subscribe(ws) {
    ws.receive({type:'auth_required'});
    assert.equal(ws.last.type, 'auth');
    ws.receive({type:'auth_ok'});
    assert.deepEqual(ws.last.entity_ids, [alarm, bell]);
    const id = ws.last.id;
    ws.receive({type:'result', id, success:true});
    return event => ws.receive({type:'event', id, event});
  }
  const update = subscribe(sockets[0]);
  update({a:{[alarm]:{s:'armed_away'}, [bell]:{s:'unknown'}}});
  update({c:{[alarm]:{'+':{s:'pending',lc:123,a:{delay:45}}}}});
  assert.equal(client.states[alarm].state, 'pending');
  assert.equal(client.states[alarm].attributes.delay, 45);
  for (const stamp of ['2000-01-01T12:00:00Z','2000-01-01T12:00:05Z']) {
    update({c:{[bell]:{'+':{s:stamp}}}});
    assert.equal(client.states[bell].state, stamp);
  }
  sockets[0].close();
  assert.equal(client.states[alarm], undefined);
  retry();
  const fresh = subscribe(sockets[1]);
  fresh({a:{[alarm]:{s:'disarmed'}}});
  assert.equal(client.states[alarm].state, 'disarmed');
  assert.equal(client.states[bell], undefined);
  // A silent socket must not leave the old state up for the 30s entry delay.
  ping();
  assert.equal(sockets[1].last.type,'ping');
  sockets[1].close=()=>{};
  deadline();
  await Promise.resolve();
  assert.equal(client.status,'disconnected');
  assert.equal(client.states[alarm],undefined);
  retry();
  subscribe(sockets[2]);
  deadline();
  await Promise.resolve();
  assert.equal(client.status,'connected');
});

test('connection deadline covers authentication and subscription even when pongs arrive', () => {
  const window = {frameAuth:{}}, timers = new Map();
  let ping;
  class Socket {
    readyState = 1;
    send(data) { this.id = JSON.parse(data).id; }
    receive(msg) { this.onmessage({data:JSON.stringify(msg)}); }
    close() {} // A silent socket may never complete the close handshake.
  }
  vm.runInNewContext(fs.readFileSync(__dirname + '/js/ha.js', 'utf8'), {
    window, WebSocket: Socket, clearInterval() {},
    setInterval(fn,ms) { if (ms === 10000) ping=fn; },
    setTimeout(fn,ms) { timers.set(ms,fn); return ms; },
    clearTimeout(ms) { timers.delete(ms); }
  });
  const client = new window.HAClient('https://ha.example', 'fake');
  client.start([]);
  timers.get(15000)();
  assert.equal(client.status, 'disconnected');
  timers.get(1000)();
  const stalled = client.ws;
  stalled.receive({type:'auth_ok'});
  ping();
  stalled.receive({type:'pong',id:stalled.id});
  timers.get(15000)();
  assert.equal(client.status, 'disconnected');
  assert.deepEqual(Object.keys(client.pending), []);
  timers.get(2000)();
  client.ws.receive({type:'auth_ok'});
  client.ws.receive({type:'result',id:client.ws.id,success:true});
  assert.equal(timers.has(15000), false);
  assert.equal(client.status, 'connected');
});

test('unanswered commands expire independently and leave no callbacks after disconnect', async () => {
  const window = {frameAuth:{}}, timers = new Map();
  class Socket {
    readyState = 1;
    send(data) { this.id = JSON.parse(data).id; }
    reply(id) { this.onmessage({data:JSON.stringify({type:'result',id,success:true})}); }
  }
  vm.runInNewContext(fs.readFileSync(__dirname + '/js/ha.js', 'utf8'), {
    window, WebSocket: Socket, setInterval() {}, clearInterval() {},
    setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
    clearTimeout(fn) { timers.delete(fn); }
  });
  const client = new window.HAClient('https://ha.example', 'fake');
  client.start([]);
  const ws = client.ws;
  ws.onmessage({data:'{"type":"auth_ok"}'});
  ws.reply(ws.id);
  const forecast = client.callService('weather','get_forecasts',{},'weather.example',true,7000);
  const stale = ws.id;
  const other = client.send({type:'get_states'});
  const [expire] = timers.keys();
  assert.equal(timers.get(expire),7000);
  timers.delete(expire);
  expire();
  await assert.rejects(forecast, {code:'timeout'});
  assert.equal(client.pending[stale],undefined);
  ws.reply(stale);
  ws.reply(ws.id);
  await other;
  assert.equal(timers.size,0);
  ws.send = () => { throw new Error('socket failure'); };
  await assert.rejects(client.send({type:'ping'}), /socket failure/);
  assert.deepEqual(Object.keys(client.pending),[]);
  ws.send = Socket.prototype.send;
  const pending = client.send({type:'get_states'});
  client.stopped = true;
  ws.readyState = 3;
  ws.onclose();
  await assert.rejects(pending, {code:'disconnected'});
  assert.equal(timers.size,0);
});

test('repeated frame reconnects release the old socket, timers and requests', async () => {
  const window = {frameAuth:{}}, timers = new Set();
  class Socket {
    readyState = 1;
    send(data) { this.id = JSON.parse(data).id; }
    receive(msg) { this.onmessage({data:JSON.stringify(msg)}); }
    close() { this.readyState = 3; }
  }
  function schedule(fn) { timers.add(fn); return fn; }
  function cancel(fn) { timers.delete(fn); }
  vm.runInNewContext(fs.readFileSync(__dirname + '/js/ha.js', 'utf8'), {
    window, WebSocket:Socket, setTimeout:schedule, clearTimeout:cancel,
    setInterval:schedule, clearInterval:cancel
  });
  const client = new window.HAClient('https://ha.example', 'fake');
  client.start(['sensor.example']);
  for (let i=0; i<100; i++) {
    const ws = client.ws;
    ws.receive({type:'auth_ok'});
    ws.receive({type:'result',id:ws.id,success:true});
    ws.receive({type:'event',id:ws.id,event:{a:{'sensor.example':{s:'on'}}}});
    assert.equal(timers.size, 1); // Only the heartbeat runs on the frame.
    const pending = client.send({type:'get_states'});
    client.reconnect();
    await assert.rejects(pending, {code:'disconnected'});
    assert.equal(ws.onmessage, null);
    assert.equal(ws.onclose, null);
    for (const map of [client.subs, client.pending, client.states]) assert.deepEqual(Object.keys(map), []);
    assert.equal(timers.size, 1);
    const [retry] = timers;
    timers.delete(retry);
    retry();
  }
});
