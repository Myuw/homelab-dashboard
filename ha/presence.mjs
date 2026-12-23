// Home Assistant automation definitions only. Keep credentials on the HA host.
// These builders are never served to the panel.
const alarm = 'alarm_control_panel.example';
const door = 'binary_sensor.example_door';
const state = (entity_id, state) => ({condition:'state', entity_id, state});
const check = value_template => ({condition:'template', value_template});
// Replace the sample entities with local health checks and a stationary display.
// The independent internet check is slower and serves as a secondary veto only.
const signals = [
  ['switch.example_wifi', 'on', 100],
  ['sensor.example_wan', 'up', 100],
  ['device_tracker.example_display', 'home', 100],
  ['binary_sensor.example_internet', 'on', 1200]
];

// Anchor the stability period to the phone event, even when rechecking later.
// An outage and recovery during the wait invalidates that event permanently.
export function networkGuard(phones) {
  const recent = (id, seconds) =>
    `0 <= t - as_timestamp(states['${id}'].last_reported) <= ${seconds}`;
  const tests = signals.map(([id, expected, age]) =>
    `is_state('${id}', '${expected}') and ${recent(id, age)}
    and event_time - as_timestamp(states['${id}'].last_changed) >= 300`);
  for (const id of phones) tests.push(`has_value('${id}') and ${recent(id,100)}`);
  return check(`{% set t = as_timestamp(now()) %}
{% set event_time = as_timestamp(trigger.to_state.last_changed) %}
{{ ${tests.join('\n    and ')} }}`);
}

function validatePhones(phones, min) {
  if (!Array.isArray(phones) || phones.length < min || phones.length > 2 ||
      new Set(phones).size !== phones.length || signals.some(([id]) => phones.includes(id)) ||
      !phones.every(p => /^device_tracker\.[a-z0-9_]+$/.test(p)))
    throw Error('Expected distinct confirmed phone trackers');
}

export function wifiEntry(phones, code) {
  validatePhones(phones, 1);
  if (typeof code !== 'string' || !/^[1-9]\d{17}$/.test(code))
    throw Error('Use a dedicated automation credential');
  const eligible = `(is_state('${alarm}', 'armed_away') and is_state('${door}', 'off'))
    or (is_state('${alarm}', 'pending') and state_attr('${alarm}', 'arm_mode') == 'armed_away')`;
  return {
    alias: 'Example - Wi-Fi arrival before or during entry',
    description: 'Away only. A new tracker arrival after five healthy network minutes can disarm at the front door or during its 30-second countdown. Arrivals expire after two minutes if the door stays closed.',
    mode: 'restart', trace: {stored_traces: 0},
    triggers: [{trigger:'state', entity_id:phones, from:'not_home', to:'home'}],
    conditions: [check(`{{ ${eligible} }}`)],
    actions: [
      // Guard against Run actions, which skips the top-level conditions.
      check(`{{ trigger is defined and trigger.platform == 'state'
        and trigger.entity_id in ${JSON.stringify(phones)}
        and trigger.from_state.state == 'not_home' and trigger.to_state.state == 'home'
        and (${eligible}) }}`),
      networkGuard(phones),
      // Already pending proceeds immediately. Otherwise stop waiting on any exit from Away.
      {wait_template:`{{ not is_state('${alarm}', 'armed_away') }}`,
       timeout:'00:02:00', continue_on_timeout:false},
      networkGuard(phones),
      // Alarmo keeps the triggering contact even when the person closes the door.
      check(`{% set arrival = as_timestamp(trigger.to_state.last_changed) %}
{% set entry = states.${alarm} %}
{% set t = as_timestamp(now()) %}
{{ entry is not none and entry.state == 'pending'
   and entry.attributes.get('arm_mode') == 'armed_away'
   and '${door}' in (entry.attributes.get('open_sensors') or {})
   and has_value('${door}') and is_state(trigger.entity_id, 'home')
   and states[trigger.entity_id].last_changed == trigger.to_state.last_changed
   and as_timestamp(entry.last_changed) - 120 <= arrival <= t
   and 0 <= t - as_timestamp(entry.last_changed) < 30 }}`),
      {action:'alarm_control_panel.alarm_disarm', target:{entity_id:alarm}, data:{code}}
    ]
  };
}

// Alarmo allows arming without a PIN. Keep the disarm credential out of this rule.
export function bothAway(phones) {
  validatePhones(phones, 2);
  return {
    alias:'Example - both phones away',
    mode:'single', trace:{stored_traces:0},
    triggers:[{trigger:'state', entity_id:phones, from:'home', to:'not_home'}],
    actions:[
      check(`{{ trigger is defined and trigger.platform == 'state'
        and trigger.entity_id in ${JSON.stringify(phones)}
        and trigger.from_state.state == 'home' and trigger.to_state.state == 'not_home'
        and states.${alarm}.last_changed <= trigger.to_state.last_changed }}`),
      networkGuard(phones),
      state(alarm,'disarmed'), state(door,'off'),
      ...phones.map(p=>state(p,'not_home')),
      {action:'alarmo.arm', data:{entity_id:alarm, mode:'away', skip_delay:true}}
    ]
  };
}
