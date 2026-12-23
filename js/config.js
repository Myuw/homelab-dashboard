// Fictional examples only. Do not put credentials in web assets.
window.PANEL_CONFIG = {
  lang: 'en',                 // 'en' or 'fr'
  haUrl: '',                  // Leave empty for web. Set the HTTPS origin in the private Android config.

  // --- security ---------------------------------------------------------
  alarm: 'alarm_control_panel.example',
  armModes: ['away', 'home'],
  entryDelayFallback: 30,               // Display only. Alarmo runs the entry timer.
  door: 'binary_sensor.example_door',
  siren: { entity: 'switch.demo_siren' }, // Demo only. Configure the live siren in Home Assistant.

  transit: {
    title: 'Transit',
    lines: [
      { line: 'A', color: '#B65F24', station: 'Park', alight: 'Central',
        towards: 'Harbor', destinations: 'Harbor',
        departures: 'sensor.metro_a_departures', traffic: 'sensor.metro_a_traffic' },
      { line: 'B', color: '#8D4181', station: 'Central', alight: 'Market',
        towards: 'North Terminal', destinations: 'North Terminal', refreshOnDisruption: true,
        departures: 'sensor.metro_b_departures', traffic: 'sensor.metro_b_traffic' },
      { line: 'C', color: '#117256', station: 'Market', alight: 'Library',
        towards: 'Lakeside', destinations: 'Lakeside',
        departures: 'sensor.metro_c_departures', traffic: 'sensor.metro_c_traffic' }
    ]
  },

  peephole: {
    image: null,                           // no cameras on the panel. A camera entity here shows its image on ring
    motion: 'binary_sensor.example_entrance_motion',
    battery: 'sensor.example_entrance_battery'
  },
  // An input_button that an HA automation presses when the doorbell rings (see README).
  // The panel wakes up and shows "Someone is at the door" full screen.
  doorbell: 'input_button.example_ring',
  doorbellSeconds: 45,

  // --- home -------------------------------------------------------------
  weather: 'weather.example_primary',
  weatherFallback: 'weather.example_backup',
  nextRain: 'sensor.example_next_rain',
  rainProbability: 'sensor.example_rain_probability',
  // Forecast + umbrella check, from weather.get_forecasts (hourly). Look this far ahead (hours):
  umbrellaHours: 14,
  rainMm: 0.3,          // an hour with at least this much rain counts as wet
  rainChance: 50,       // ... or at least this precipitation probability (%), if the provider gives one
  vacuum: null,
  covers: [
    // { entity: 'cover.living_room_shutter', name: 'Living room' },
  ],
  lights: [
    // { entity: 'light.hallway', name: 'Hallway' },
  ],

  // --- screen -----------------------------------------------------------
  idleSeconds: 90,          // go to the dim clock screen after this long without a touch
  night: { from: 22, to: 7 } // the dim screen is darker in these hours
};
