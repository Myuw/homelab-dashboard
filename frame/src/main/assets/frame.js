// Home Assistant's OAuth flow for the locally bundled panel. The APK holds no account secrets.
(() => {
  'use strict';
  const client = 'http://127.0.0.1:8765/';
  if (location.origin + '/' !== client) return;
  let server = '';
  try {
    const url = new URL(window.PANEL_CONFIG.haUrl);
    if (url.protocol === 'https:' && url.href === url.origin + '/') server = url.origin;
  } catch {}
  window.PANEL_CONFIG.haUrl = server;
  const fr = window.PANEL_CONFIG.lang === 'fr';
  const sessionKey = 'panel.oauth.pending.' + server;
  const refreshKey = 'panel.oauth.refresh.' + server;
  const hasRefreshToken = () => !!localStorage.getItem(refreshKey);
  const encode = bytes => btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const random = () => encode(crypto.getRandomValues(new Uint8Array(32)));

  async function signIn() {
    const state = random();
    const verifier = random();
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    const query = new URLSearchParams({
      response_type: 'code', client_id: client, redirect_uri: client, state,
      code_challenge_method: 'S256', code_challenge: encode(new Uint8Array(digest))
    });
    sessionStorage.setItem(sessionKey, JSON.stringify({ state, verifier }));
    location.assign(server + '/auth/authorize?' + query);
  }

  let current, refreshing;
  async function grant(fields) {
    const response = await fetch(server + '/auth/token', {
      method: 'POST', credentials: 'omit', redirect: 'error',
      signal: AbortSignal.timeout(10000),
      body: new URLSearchParams({ client_id: client, ...fields })
    });
    if (!response.ok) {
      if (response.status === 400 || response.status === 401) localStorage.removeItem(refreshKey);
      throw new Error('Sign-in failed');
    }
    const result = await response.json();
    if (!result.access_token) throw new Error('Missing access token');
    if (result.refresh_token) localStorage.setItem(refreshKey, result.refresh_token);
    current = { value: result.access_token, until: Date.now() + (result.expires_in - 60) * 1000 };
  }

  async function accessToken() {
    if (!current || Date.now() >= current.until) {
      // Reconnecting sockets can overlap the same token request.
      refreshing ??= grant({grant_type: 'refresh_token', refresh_token: localStorage.getItem(refreshKey)})
        .finally(() => { refreshing = null; });
      await refreshing;
    }
    return current.value;
  }

  function setup(failed) {
    const el = document.getElementById('setup');
    const card = document.createElement('div');
    card.className = 'setup-card';
    const title = document.createElement('h1');
    title.textContent = fr ? 'Connecter le cadre' : 'Connect your door panel';
    const info = document.createElement('p');
    info.textContent = !server
      ? (fr ? 'Configurez une origine HTTPS pour Home Assistant.' : 'Configure an HTTPS origin for Home Assistant.')
      : failed
      ? (fr ? 'Connexion impossible. Vérifiez le Wi-Fi et réessayez.' : 'Connection failed. Check Wi-Fi and try again.')
      : (fr ? 'Connectez-vous avec le compte du cadre sur ' : 'Sign in with the panel account at ') + server;
    const button = (text, action) => {
      const b = document.createElement('button');
      b.className = 'btn btn--big';
      b.textContent = text;
      b.onclick = action;
      return b;
    };
    card.append(title, info);
    if (server) card.append(button(fr ? 'Connexion à Home Assistant' : 'Sign in to Home Assistant', () => signIn().catch(() => setup(true))));
    card.append(button(fr ? 'Voir la démo' : 'Preview dashboard', () => location.replace('/?preview=1#demo')));
    el.replaceChildren(card);
    el.classList.add('is-on');
  }

  async function start() {
    const params = new URLSearchParams(location.search);
    if (location.hash === '#demo') {
      const exit = document.createElement('button');
      exit.textContent = fr ? 'Quitter la démo' : 'Exit preview';
      exit.className = 'demo-chip';
      exit.style.right = '130px';
      exit.onclick = () => location.replace('/');
      document.getElementById('stage').append(exit);
      return null;
    }
    history.replaceState(null, '', '/');
    try {
      // Older builds stored no server identity with this token.
      localStorage.removeItem('panel.oauth.refresh');
      if (!server) return setup(false);
      if (params.has('error')) throw new Error('Sign-in cancelled');
      if (params.has('code')) {
        const pending = JSON.parse(sessionStorage.getItem(sessionKey));
        sessionStorage.removeItem(sessionKey);
        if (!pending || params.get('state') !== pending.state) throw new Error('Unexpected callback');
        await grant({ grant_type: 'authorization_code', code: params.get('code'),
          code_verifier: pending.verifier, redirect_uri: client });
      }
      if (!current && !hasRefreshToken()) return setup(false);
      return accessToken;
    } catch (error) {
      setup(true);
    }
  }

  window.frameAuth = {start, hasRefreshToken, rejected() {
    localStorage.removeItem(refreshKey);
    setup(true);
  }};
})();
