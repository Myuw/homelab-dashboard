"""Render the two shared REST sensor templates without Home Assistant."""
from pathlib import Path
import re
import unittest

from jinja2 import Environment, StrictUndefined


def template(anchor):
    source = Path(__file__).with_name("metro.example.yaml").read_text()
    block = re.search(rf"value_template: &{anchor} >-\n((?: {{10}}.+\n)+)", source)
    return Environment(undefined=StrictUndefined).from_string(block[1])


class MetroTest(unittest.TestCase):
    def test_departures(self):
        count = template("count")
        delivery = []
        feed = {"Siri": {"ServiceDelivery": {"StopMonitoringDelivery": delivery}}}
        for invalid in ({}, {"Siri": None}, feed):
            self.assertEqual(count.render(value_json=invalid).strip(), "unknown")
        delivery.append({})
        self.assertEqual(count.render(value_json=feed).strip(), "unknown")
        for visits, expected in [(None, "unknown"), ({}, "unknown"), ("", "unknown"), ([], "0"), ([{}, {}], "2")]:
            delivery[0]["MonitoredStopVisit"] = visits
            self.assertEqual(count.render(value_json=feed).strip(), expected, visits)

    def test_traffic(self):
        active = template("active")
        for invalid in ({}, {"disruptions": None}, {"disruptions": {}}, {"disruptions": ""}):
            self.assertEqual(active.render(value_json=invalid).strip(), "unknown")
        self.assertEqual(active.render(value_json={"disruptions": []}).strip(), "0")
        issues = [None, {}, {"status": "active"}, {"status": "future"}, {"status": None}]
        self.assertEqual(active.render(value_json={"disruptions": issues}).strip(), "3")


if __name__ == "__main__":
    unittest.main()
