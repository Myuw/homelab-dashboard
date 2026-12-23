"""Render the actual final arrival condition offline. No HA connection or services."""
from pathlib import Path
from subprocess import check_output
import unittest

from jinja2 import Environment, StrictUndefined


class ArrivalTest(unittest.TestCase):
    def test_entry(self):
        source = check_output([
            "node", "--input-type=module", "-e",
            """import {wifiEntry} from './presence.mjs';
            const rule = wifiEntry(['device_tracker.test'], '9'.repeat(18));
            console.log(rule.actions.at(-2).value_template);"""
        ], cwd=Path(__file__).parent, text=True)
        template = Environment(undefined=StrictUndefined).from_string(source)
        door = "binary_sensor.example_door"
        phone = "device_tracker.test"
        opened = 1000

        def allowed(arrival, elapsed, contact=door, home=True, mode="armed_away"):
            event = {"last_changed": opened + arrival}
            entry = {"state": "pending", "last_changed": opened,
                     "attributes": {"arm_mode": mode, "open_sensors": [contact]}}
            return template.render(
                states={"alarm_control_panel": {"example": entry}, phone: event},
                trigger={"entity_id": phone, "to_state": event},
                as_timestamp=float, now=lambda: opened + elapsed,
                has_value=lambda key: key == door,
                is_state=lambda key, value: key == phone and value == "home" and home,
            ).strip()

        self.assertEqual(allowed(5, 5), "True")
        self.assertEqual(allowed(-119, 0), "True")
        self.assertEqual(allowed(-121, 0), "False")
        self.assertEqual(allowed(29, 29), "True")
        self.assertEqual(allowed(5, 30), "False")
        self.assertEqual(allowed(5, 6, contact="binary_sensor.other"), "False")
        self.assertEqual(allowed(5, 6, home=False), "False")
        self.assertEqual(allowed(5, 6, mode="armed_home"), "False")


if __name__ == "__main__":
    unittest.main()
