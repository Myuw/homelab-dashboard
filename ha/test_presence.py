"""Render the generated presence conditions offline. No HA connection or services."""
import json
from pathlib import Path
from subprocess import check_output
import unittest

from jinja2 import Environment, StrictUndefined


class PresenceTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        source = check_output([
            "node", "--input-type=module", "-e",
            """import {wifiEntry, bothAway} from './presence.mjs';
            const phones = ['device_tracker.first', 'device_tracker.second'];
            const entry = wifiEntry(phones, '9'.repeat(18));
            const away = bothAway(phones);
            const checks = [...entry.actions.slice(0, -1), ...away.actions.slice(0, 2)];
            console.log(JSON.stringify(checks.map(a => a.value_template ?? a.wait_template)));"""
        ], cwd=Path(__file__).parent, text=True)
        env = Environment(undefined=StrictUndefined)
        (cls.arrival, cls.network, cls.wait, cls.recheck, cls.disarm,
         cls.departure, cls.away_network) = map(env.from_string, json.loads(source))

    def setUp(self):
        self.now = 1000
        self.door = "binary_sensor.example_door"
        self.phones = ("device_tracker.first", "device_tracker.second")
        self.alarm = {"state": "pending", "last_changed": 1000,
                      "attributes": {"arm_mode": "armed_away", "open_sensors": [self.door]}}
        self.states = {
            "alarm_control_panel": {"example": self.alarm},
            "alarm_control_panel.example": self.alarm,
            self.door: {"state": "off"},
            **{p: {"state": "home", "last_changed": 1000, "last_reported": 1000}
               for p in self.phones},
        }
        for key, state in [("switch.example_wifi", "on"), ("sensor.example_wan", "up"),
                           ("device_tracker.example_display", "home"), ("binary_sensor.example_internet", "on")]:
            self.states[key] = {"state": state, "last_changed": 700, "last_reported": 1000}
        self.trigger = {"platform": "state", "entity_id": self.phones[0],
                        "from_state": {"state": "not_home"}, "to_state": {"state": "home", "last_changed": 1000}}

    def render(self, template):
        return template.render(
            states=self.states, trigger=self.trigger, now=lambda: self.now, as_timestamp=float,
            is_state=lambda key, value: self.states[key]["state"] == value,
            state_attr=lambda key, attr: self.states[key]["attributes"].get(attr),
            has_value=lambda key: self.states[key]["state"] not in ("unknown", "unavailable"),
        ).strip()

    def test_entry_window(self):
        for arrival, elapsed, allowed in [(5, 5, True), (-120, 0, True), (-121, 0, False),
                                          (29, 29, True), (5, 30, False), (6, 5, False)]:
            self.now = 1000 + elapsed
            self.trigger["to_state"]["last_changed"] = 1000 + arrival
            self.states[self.phones[0]]["last_changed"] = 1000 + arrival
            self.assertEqual(self.render(self.disarm), str(allowed), (arrival, elapsed))

    def test_simultaneous_arrivals_require_the_current_phone_event(self):
        for phone in self.phones:
            self.trigger["entity_id"] = phone
            self.assertEqual(self.render(self.arrival), "True")
            self.assertEqual(self.render(self.disarm), "True")
            self.states[phone]["state"] = "not_home"
            self.assertEqual(self.render(self.disarm), "False")
            self.now += 1
            self.states[phone].update(state="home", last_changed=self.now)
            self.assertEqual(self.render(self.disarm), "False")

    def test_entry_requires_away_and_the_monitored_contact(self):
        for field, value in [("open_sensors", ["binary_sensor.other"]), ("arm_mode", "armed_home")]:
            original = self.alarm["attributes"][field]
            self.alarm["attributes"][field] = value
            self.assertEqual(self.render(self.disarm), "False")
            self.alarm["attributes"][field] = original
        self.states[self.door]["state"] = "unavailable"
        self.assertEqual(self.render(self.disarm), "False")

    def test_network_must_be_stable_at_arrival_and_stay_healthy(self):
        self.assertEqual(self.render(self.network), "True")
        self.now += 60
        wan = self.states["sensor.example_wan"]
        for changed, expected in [(700, True), (701, False), (1030, False)]:
            wan["last_changed"] = changed
            self.assertEqual(self.render(self.recheck), str(expected), changed)

    def test_stale_or_missing_tracker_blocks_both_rules(self):
        for guard in (self.network, self.recheck, self.away_network):
            for phone in self.phones:
                tracker = self.states[phone]
                for reported, allowed in [(900, True), (899, False), (1001, False)]:
                    tracker["last_reported"] = reported
                    self.assertEqual(self.render(guard), str(allowed), (phone, reported))
                tracker.update(last_reported=1000, state="unavailable")
                self.assertEqual(self.render(guard), "False")
                tracker["state"] = "home"

    def test_manual_alarm_change_stops_arrival_and_stale_departure(self):
        self.alarm["state"] = "armed_away"
        self.assertEqual(self.render(self.arrival), "True")
        self.assertEqual(self.render(self.wait), "False")
        self.alarm["state"] = "disarmed"
        self.assertEqual(self.render(self.wait), "True")
        self.assertEqual(self.render(self.disarm), "False")
        self.trigger["from_state"]["state"] = "home"
        self.trigger["to_state"]["state"] = "not_home"
        self.assertEqual(self.render(self.departure), "True")
        self.now += 1
        self.alarm["last_changed"] = self.now
        self.assertEqual(self.render(self.departure), "False")

    def test_running_actions_without_a_trigger_is_rejected(self):
        for guard in (self.arrival, self.departure):
            self.assertEqual(guard.render().strip(), "False")


if __name__ == "__main__":
    unittest.main()
