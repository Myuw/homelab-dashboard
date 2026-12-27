// Pick from entities visible to the signed-in HA account. Persist only the chosen IDs.
window.PanelSensors = (function () {
  'use strict';
  const config = window.PANEL_CONFIG;
  const fr = config.lang === 'fr';
  const key = 'hs.sensors.' + (config.haUrl || location.origin);
  const fields = {
    motion: [fr ? 'Mouvement à l’entrée' : 'Entrance motion', 'binary_sensor', /motion|mouvement/],
    battery: [fr ? 'Batterie' : 'Entrance battery', 'sensor', /entrance|peephole|judas|battery_level|niveau.*batterie/],
    doorbell: [fr ? 'Sonnette' : 'Ring helper', 'input_button', /door|bell|sonn|entrance/]
  };
  function fieldObject(field) {
    return field === 'doorbell' ? config : config.peephole;
  }
  function stored() {
    try { return JSON.parse(localStorage.getItem(key)) || {}; }
    catch (e) { return {}; }
  }
  function apply() {
    const ids = stored();
    for (const [field, [, domain]] of Object.entries(fields)) {
      const obj = fieldObject(field);
      if (obj && obj[field] && typeof ids[field] === 'string' && ids[field].startsWith(domain + '.'))
        obj[field] = ids[field];
    }
  }
  function list(states) {
    return states.filter(s => /^(binary_sensor|sensor|input_button)\./.test(s.entity_id)).map(s => {
      const a = s.attributes || {};
      const label = a.friendly_name || s.entity_id;
      const search = [s.entity_id, label, a.device_class].join(' ').toLowerCase()
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      return {id: s.entity_id, label, search, state: s.state};
    });
  }
  function choices(rows, field) {
    const [, domain, match] = fields[field];
    const current = fieldObject(field)[field];
    return rows.filter(r => r.id.startsWith(domain + '.') && (r.id === current || match.test(r.search)))
      .sort((a,b) => score(b) - score(a) || a.label.localeCompare(b.label));
    function score(r) {
      let n = /entrance|peephole|judas|front_door|porte.*entree/.test(r.search) ? 5 : 0;
      if (field === 'motion' && /entrance/.test(r.search)) n += 10;
      if (field === 'battery' && /battery|batterie/.test(r.search)) n += 10;
      return n;
    }
  }
  async function open(ha, layer, close) {
    const original = {};
    for (const name of Object.keys(fields)) {
      const obj = fieldObject(name);
      if (obj && obj[name]) original[name] = obj[name];
    }
    const enabled = Object.keys(original);
    if (!enabled.length) return close();
    let field = enabled[0];
    const selected = {...original};
    const box = document.createElement('section');
    box.className = 'sheet sensor-picker';
    layer.replaceChildren(box);
    layer.classList.add('is-on');
    function element(tag, text, action) {
      const item = document.createElement(tag);
      item.textContent = text;
      if (action) item.onclick = action;
      return item;
    }
    const cancel = element('button', fr ? 'Fermer' : 'Close', close);
    const header = element('header', '');
    header.append(element('h2', fr ? 'Capteurs de l’entrée' : 'Entrance sensors'), cancel);
    const message = element('p', fr ? 'Chargement…' : 'Loading…');
    box.append(header, message);
    let rows;
    try { rows = list(await ha.send({type:'get_states'})); }
    catch (error) {
      message.textContent = fr ? 'Connexion à Home Assistant impossible' : 'Could not load Home Assistant entities';
      return;
    }
    if (!box.isConnected) return;
    const tabs = element('div', '');
    tabs.className = 'sensor-tabs';
    const options = element('div', '');
    options.className = 'sensor-list';
    const footer = element('footer', '');
    const save = element('button', fr ? 'Enregistrer' : 'Save changes', () => {
      try { localStorage.setItem(key, JSON.stringify(selected)); }
      catch (e) { message.textContent = fr ? 'Stockage indisponible' : 'Storage unavailable'; return; }
      location.reload();
    });
    const status = element('span','');
    footer.append(status,save);
    box.append(tabs, options, footer);
    function redraw() {
      tabs.replaceChildren();
      for (const name of enabled) {
        const tab = element('button',fields[name][0], () => {field = name; redraw();});
        tab.classList.toggle('selected', name === field);
        tabs.append(tab);
      }
      const current = rows.find(row => row.id === selected[field]);
      message.textContent = selected[field] + ' · ' + (current ? current.state : fr ? 'introuvable' : 'missing');
      const matches = choices(rows, field);
      options.replaceChildren();
      for (const row of matches) {
        const button = element('button','', () => { selected[field] = row.id; redraw(); });
        button.classList.toggle('selected', selected[field] === row.id);
        button.append(element('b', row.label), element('span',row.id), element('strong',row.state));
        options.append(button);
      }
      if (!matches.length) options.append(element('p', fr ? 'Aucun capteur correspondant' : 'No matching entities'));
      options.scrollTop = 0;
      status.textContent = matches.length + (fr ? ' résultats' : ' matches');
      save.disabled = enabled.every(name => selected[name] === original[name]);
    }
    redraw();
  }
  return {apply, open};
})();
