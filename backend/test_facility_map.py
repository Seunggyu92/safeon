"""Viewport queries include all matching map facilities, not the list page."""
import unittest
from dataclasses import fields
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient

from .api.facilities import router
from .facilities import Facility


def facility(ident, **overrides):
    values = {field.name: None for field in fields(Facility)}
    values.update(id=ident, kind="shelter", rdf_uri="urn:facility:" + ident,
                  name="테스트 " + ident, latitude=37.5, longitude=127.0,
                  region_code="1111010100", status="사용중")
    values.update(overrides)
    return Facility(**values)


class FacilityMapTests(unittest.TestCase):
    def setUp(self):
        self.rows = tuple(facility(str(i)) for i in range(450)) + (
            facility("inactive", status="사용중지"),
            facility("hospital", kind="hospital", status=None),
            facility("far", latitude=36.0, longitude=128.0),
            facility("missing", latitude=None, longitude=None),
        )
        app = FastAPI()
        app.state.rdf_store = SimpleNamespace(facilities=self.rows, region_names={},
                                              by_key={(row.kind, row.id): row for row in self.rows})
        app.include_router(router)
        self.client = TestClient(app)
        self.bounds = {"west": 126.9, "east": 127.1, "south": 37.4, "north": 37.6}

    def get_map(self, **params):
        response = self.client.get("/api/facilities/map", params={**self.bounds, **params})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_all_map_points_survive_list_and_marker_limits(self):
        listing = self.client.get("/api/facilities", params={"limit": 36}).json()
        data = self.get_map()
        self.assertEqual(len(listing["items"]), 36)
        self.assertEqual(data["total"], 452)
        self.assertEqual(len(data["items"]), 452)
        self.assertNotIn("missing", {row["id"] for row in data["items"]})
        self.assertNotIn("far", {row["id"] for row in data["items"]})

    def test_active_shelter_condition_keeps_hospitals(self):
        ids = {row["id"] for row in self.get_map(status="사용중")["items"]}
        self.assertIn("hospital", ids)
        self.assertNotIn("inactive", ids)
        self.assertEqual(len(ids), 451)
        self.assertEqual(self.get_map(kind="hospital", status="사용중")["total"], 1)
        self.assertEqual(self.get_map(kind="shelter", status="사용중")["total"], 450)

    def test_query_region_and_radius_match_visible_facilities(self):
        self.assertEqual(self.get_map(q="테스트 hospital")["total"], 1)
        self.assertEqual(self.get_map(region_code="9999900000")["total"], 0)
        self.assertEqual(self.get_map(lat=37.5, lon=127.0, radius_m=1000)["total"], 452)
        self.assertEqual(self.get_map(lat=36.0, lon=128.0, radius_m=1000)["total"], 0)

    def test_panning_changes_map_without_changing_search(self):
        data = self.get_map(west=127.9, east=128.1, south=35.9, north=36.1)
        self.assertEqual([row["id"] for row in data["items"]], ["far"])

    def test_invalid_bounds_and_partial_origin_are_rejected(self):
        for params in ({"south": 38, "north": 37}, {"west": -181}, {"north": "nan"},
                       {"lat": 37.5}, {"radius_m": 3000}):
            response = self.client.get("/api/facilities/map", params={**self.bounds, **params})
            self.assertEqual(response.status_code, 422, params)


if __name__ == "__main__":
    unittest.main()
