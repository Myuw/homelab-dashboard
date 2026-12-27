const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('frame sign-in, callback and refresh stay on their configured HTTPS origin', async () => {
  const script = fs.readFileSync(__dirname + '/frame/src/main/assets/frame.js', 'utf8');
  const saved = new Map([['panel.oauth.refresh','legacy']]), calls = [];
  const storage = {
    getItem:key=>saved.get(key), setItem:(key,value)=>saved.set(key,value), removeItem:key=>saved.delete(key)
  };
  function frame(haUrl, search='') {
    const window = {PANEL_CONFIG:{haUrl}};
    const location = {origin:'http://127.0.0.1:8765', search, assign(url){this.url=url;}};
    let card;
    const document = {
      getElementById:()=>({classList:{add(){}},replaceChildren(el){card=el;}}),
      createElement:()=>({children:[],append(...items){this.children.push(...items);}})
    };
    vm.runInNewContext(script, {
      window, document, location, history:{replaceState(){}}, URL, URLSearchParams, AbortSignal,
      localStorage:storage, sessionStorage:storage, crypto:require('node:crypto').webcrypto, btoa, TextEncoder,
      async fetch(url,{body}) {
        calls.push([url,body.get('refresh_token')]);
        return {ok:true,json:async()=>({access_token:'access',refresh_token:'refresh',expires_in:3600})};
      }
    });
    return {auth:window.frameAuth,location,signIn:()=>card.children.find(c=>c.textContent==='Sign in to Home Assistant')};
  }
  const first = frame('https://one.example/');
  assert.equal(await first.auth.start(), undefined);
  assert.equal(saved.has('panel.oauth.refresh'), false);
  await first.signIn().onclick();
  const state = new URL(first.location.url).searchParams.get('state');
  const callback = '?code=dummy&state=' + state;
  assert.equal(await frame('https://two.example',callback).auth.start(), undefined);
  const token = await frame('https://one.example',callback).auth.start();
  assert.equal(await token(),'access');
  assert.equal(await frame('https://two.example').auth.start(), undefined);
  const refresh = await frame('https://ONE.example:443').auth.start();
  assert.deepEqual(await Promise.all([refresh(),refresh()]), ['access','access']);
  for (const url of ['http://one.example','https://user@one.example','https://one.example/path','bad']) {
    const invalid = frame(url);
    assert.equal(await invalid.auth.start(), undefined);
    assert.equal(invalid.signIn(), undefined);
  }
  assert.deepEqual(calls, [
    ['https://one.example/auth/token', null],
    ['https://one.example/auth/token', 'refresh']
  ]);
});

test('startup watchdog retries a blank panel or missing frame script and leaves sign-in alone', () => {
  const watchdog = fs.readFileSync(__dirname + '/index.html','utf8').match(/<script>([\s\S]*?)<\/script>/)[1];
  function reloads({alarm=false,setup=false,frame=false}={}) {
    let count=0;
    const document = {
      getElementById:id=>id==='alarm'?{hasChildNodes:()=>alarm}:{classList:{contains:()=>setup}},
      querySelector:()=>frame
    };
    vm.runInNewContext(watchdog, {window:{ICONS:{},HAClient:{}},document,
      setTimeout:fn=>fn(),location:{reload(){count++;}}});
    return count;
  }
  assert.equal(reloads(),1);
  assert.equal(reloads({alarm:true}),0);
  assert.equal(reloads({setup:true}),0);
  assert.equal(reloads({setup:true,frame:true}),1);
});
