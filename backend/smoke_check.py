"""Exercise the real RDF files through the HTTP API, including a restart."""

import json
from dataclasses import replace

from fastapi.testclient import TestClient

from .main import app


def check_once() -> dict:
    with TestClient(app) as client:
        health = client.get("/api/health")
        assert health.status_code == 200, health.text
        assert health.json()["counts"]["shelters_objects"] == 17246
        assert health.json()["counts"]["hospitals_objects"] == 529

        hospitals = client.get("/api/hospitals", params={"limit": 2}).json()
        shelters = client.get("/api/shelters", params={"limit": 2}).json()
        combined = client.get("/api/facilities", params={"limit": 1}).json()
        assert (hospitals["total"], shelters["total"], combined["total"]) == (529, 17246, 17775)
        hospital = hospitals["items"][0]
        shelter = shelters["items"][0]
        h_detail = client.get(f"/api/hospitals/{hospital['id']}").json()
        s_detail = client.get(f"/api/shelters/{shelter['id']}").json()
        assert h_detail == hospital and s_detail == shelter
        assert hospital["name"] != hospital["name_norm"]
        assert hospital["road_address"] and hospital["parcel_address"]
        assert hospital["phone"] and hospital["phone_2"]
        assert shelter["road_address"] and shelter["parcel_address"]

        name_search = client.get("/api/hospitals", params={"q": hospital["name_norm"], "limit": 200}).json()
        assert any(item["id"] == hospital["id"] for item in name_search["items"])
        district = hospital["region_code"][:5] + "00000"
        regional = client.get("/api/hospitals", params={"region_code": district, "include_children": True,
                                                       "limit": 200}).json()
        assert any(item["id"] == hospital["id"] for item in regional["items"])
        typed = client.get("/api/hospitals", params={"category_code": hospital["category_code"]}).json()
        assert typed["total"] > 0 and all(item["category_code"] == hospital["category_code"] for item in typed["items"])
        status = client.get("/api/shelters", params={"status": shelter["status"]}).json()
        assert status["total"] > 0 and all(item["status"] == shelter["status"] for item in status["items"])
        origin = {"lat": hospital["latitude"], "lon": hospital["longitude"]}
        nearest = client.get("/api/hospitals", params={**origin, "radius_m": 1, "sort": "distance"}).json()
        assert any(item["id"] == hospital["id"] and item["distance_m"] == 0 for item in nearest["items"])
        distances = [item["distance_m"] for item in nearest["items"]]
        assert distances == sorted(distances)
        assert client.get("/api/hospitals", params={"lat": 91, "lon": 127}).status_code == 422
        assert client.get("/api/hospitals", params={"radius_m": 1000}).status_code == 422
        assert client.get("/api/hospitals/no-such-id").status_code == 404

        # This file set has no missing coordinates. A synthetic row confirms
        # the list keeps one while radius search excludes it.
        store = app.state.rdf_store
        missing = replace(store.facilities[0], latitude=None, longitude=None,
                          id="missing-coordinate-smoke", name="좌표결측검증")
        original = store.facilities
        try:
            store.facilities = original + (missing,)
            normal = client.get("/api/shelters", params={"q": "좌표결측검증"}).json()
            nearby = client.get("/api/shelters", params={"q": "좌표결측검증", **origin,
                                                         "radius_m": 1000}).json()
            assert normal["total"] == 1 and normal["without_coordinates"] == 1
            assert nearby["total"] == 0 and nearby["radius_excluded_without_coordinates"] == 1
        finally:
            store.facilities = original
        return {"health": health.json()["counts"], "hospital_id": hospital["id"],
                "hospital_detail": h_detail, "shelter_id": shelter["id"],
                "region_filter_total": regional["total"], "radius_total": nearest["total"],
                "missing_coordinate_test": "synthetic_passed"}


def main() -> None:
    first = check_once()
    second = check_once()
    assert first == second, "Results changed after a full lifespan restart"
    print(json.dumps({"restart_consistent": True, "checks": first}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
