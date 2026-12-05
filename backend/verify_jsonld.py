"""Compare the running API with independent counts from current JSON-LD files.

Start the API, then run: python -m backend.verify_jsonld
"""
import argparse
import csv
import hashlib
import json
import unicodedata
from collections import Counter, defaultdict
from datetime import datetime

import httpx

from .config import PROJECT_ROOT, source_paths


def search_key(value):
    return "".join(unicodedata.normalize("NFKC", value).casefold().split())


def source_ancestors():
    names = defaultdict(set)
    with (PROJECT_ROOT / "backend/reference/legal-dong.tsv").open(encoding="utf-8-sig") as stream:
        for row in csv.DictReader(stream, delimiter="\t"):
            names[row["법정동명"]].add(row["법정동코드"])
    possibilities = defaultdict(list)
    for name, codes in names.items():
        parents = set()
        parts = name.split()
        for i in range(1, len(parts)):
            candidates = names.get(" ".join(parts[:i]), set())
            if len(candidates) == 1:
                parents.update(candidates)
        for code in codes:
            possibilities[code].append(parents | {code})
    return {code: set.intersection(*groups) for code, groups in possibilities.items()}


def verify(base_url):
    paths = source_paths()
    documents = {kind: json.loads(path.read_text(encoding="utf-8-sig"))["@graph"] for kind, path in paths.items()}
    alerts = documents["alerts"]
    ancestors = source_ancestors()
    cases = [{}, {"view": "map"}, {"region_code": "4311000000"},
             {"region_code": "4311000000", "view": "map"},
             {"start_date": "2023-09-01", "end_date": "2023-09-01"},
             {"region_code": "4311000000", "view": "map", "disaster_type": "3",
              "emergency_level": "4372", "start_date": "2024-07-01", "end_date": "2024-07-31"},
             {"q": "호우", "start_date": "2024-07-01", "end_date": "2024-07-31"},
             {"q": "__safeon_no_result_8371__"}]

    def expected(params):
        selected = []
        for row in alerts:
            if params.get("view") == "map" and row["koso:isUsableForMap"] is not True:
                continue
            if params.get("q") and search_key(params["q"]) not in search_key(row["schema:text"]):
                continue
            if params.get("disaster_type") and row["koso:disasterTypeId"] != params["disaster_type"]:
                continue
            if params.get("emergency_level") and row["koso:emergencyLevelId"] != params["emergency_level"]:
                continue
            day = row["schema:dateCreated"][:10]
            if params.get("start_date") and day < params["start_date"]:
                continue
            if params.get("end_date") and day > params["end_date"]:
                continue
            region = params.get("region_code")
            if region and not any(region in ancestors.get(code, {code}) for code in row["koso:legalDongCode"]):
                continue
            selected.append(row)
        return selected

    report = {"sources": {kind: {"path": str(path), "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
                                  "records": len(documents[kind])} for kind, path in paths.items()}, "cases": []}
    with httpx.Client(base_url=base_url, timeout=60) as client:
        def get(path, params=None):
            response = client.get(path, params=params)
            response.raise_for_status()
            return response.json()

        health = get("/api/health")
        for kind in ("shelters", "hospitals"):
            assert health["counts"][kind + "_objects"] == len(documents[kind])
            listing = get("/api/" + kind, {"limit": 1})
            assert listing["total"] == len(documents[kind])
            by_id = {row["dcterms:identifier"]: row for row in documents[kind]}
            for ident in [listing["items"][0]["id"], *list(by_id)[:3], list(by_id)[-1]]:
                raw = by_id[ident]
                detail = get("/api/" + kind + "/" + ident)
                assert detail["rdf_uri"] == raw["@id"]
                assert detail["name"] == raw["schema:name"]
                assert detail["region_code"] == raw["koso:legalDongCode"]
                assert detail["road_address"] == raw["schema:address"]
                for key in ("latitude", "longitude"):
                    value = raw["schema:" + key]
                    assert detail[key] == float(value["@value"] if isinstance(value, dict) else value)
                assert detail["parcel_address"] is None and detail["category_name"] is None
                if kind == "hospitals":
                    assert detail["phone"] == raw["schema:telephone"] and detail["phone_2"] is None
            if kind == "shelters":
                count = sum(row["koso:operatingStatus"] == "사용중" for row in documents[kind])
                assert get("/api/shelters", {"status": "사용중", "limit": 1})["total"] == count
                report["active_shelters"] = count

        # Compare the unpaginated viewport API with coordinates in the raw files.
        map_checks = []
        world = {"west": -180, "south": -90, "east": 180, "north": 90}
        for params in ({}, {"status": "사용중"}, {"kind": "hospital", "status": "사용중"},
                       {"q": "금천동"},
                       {"west": 127.47, "south": 36.62, "east": 127.51, "north": 36.66, "status": "사용중"}):
            query = {**world, **params}
            expected_ids = set()
            for kind in ("hospitals", "shelters"):
                singular = "hospital" if kind == "hospitals" else "shelter"
                if query.get("kind") and query["kind"] != singular:
                    continue
                for row in documents[kind]:
                    if kind == "shelters" and query.get("status") and row["koso:operatingStatus"] != query["status"]:
                        continue
                    if query.get("q") and search_key(query["q"]) not in search_key(" ".join(
                            row[key] for key in ("schema:name", "koso:normalizedName", "schema:address"))):
                        continue
                    coords = []
                    for key in ("latitude", "longitude"):
                        value = row["schema:" + key]
                        coords.append(float(value["@value"] if isinstance(value, dict) else value))
                    lat, lon = coords
                    if query["south"] <= lat <= query["north"] and query["west"] <= lon <= query["east"]:
                        expected_ids.add((singular, row["dcterms:identifier"]))
            data = get("/api/facilities/map", query)
            assert data["total"] == len(expected_ids)
            assert {(row["kind"], row["id"]) for row in data["items"]} == expected_ids
            map_checks.append({"params": params, "expected": len(expected_ids), "returned": data["total"], "all_ids_match": True})
        report["facility_map_checks"] = map_checks

        metadata = get("/api/alerts/metadata")
        assert metadata["total"] == len(alerts)
        assert metadata["map_usable_total"] == sum(row["koso:isUsableForMap"] for row in alerts)
        for params in cases:
            rows = expected(params)
            listing = get("/api/alerts", {**params, "limit": 36})
            stats = get("/api/statistics/alerts", params)
            assert listing["total"] == stats["total"] == len(rows), params
            ordered = sorted(rows, key=lambda row: (datetime.fromisoformat(row["schema:dateCreated"]), row["dc:identifier"]), reverse=True)
            assert [row["id"] for row in listing["items"]] == [row["dc:identifier"] for row in ordered[:36]]
            buckets = defaultdict(set)
            for row in rows:
                targets = set().union(*(ancestors.get(code, {code}) for code in row["koso:legalDongCode"]))
                for code in targets:
                    buckets[code].add(row["dc:identifier"])
            for bucket in stats["by_region"]:
                assert bucket["count"] == len(buckets[bucket["code"]]), (params, bucket)
            months = Counter(row["schema:dateCreated"][:7] for row in rows)
            for bucket in stats["monthly"]:
                if bucket["has_source_records"]:
                    assert bucket["count"] == months[bucket["month"]]
            report["cases"].append({"params": params, "expected": len(rows), "list": listing["total"],
                                    "statistics": stats["total"], "all_region_buckets_match": True})
        for row in [alerts[0], max(alerts, key=lambda row: len(row["koso:legalDongCode"]))]:
            detail = get("/api/alerts/" + row["dc:identifier"])
            assert detail["rdf_uri"] == row["@id"] and detail["body"] == row["schema:text"]
            assert detail["map_usable"] is row["koso:isUsableForMap"]
            assert {r["legal_code"] for r in detail["recipient_regions"]} == set(row["koso:legalDongCode"])
            assert detail["source_recipient_names"] == ", ".join(row["koso:recipientRegionName"])
        report["maximum_recipients_preserved"] = max(len(row["koso:legalDongCode"]) for row in alerts)
        report["health_counts"] = health["counts"]
        report["passed"] = True
    destination = PROJECT_ROOT / "reports/jsonld/verification.json"
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"report": str(destination), "passed": True, "cases": report["cases"],
                      "active_shelters": report["active_shelters"], "maximum_recipients_preserved": report["maximum_recipients_preserved"]}, ensure_ascii=False, indent=2))
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:8001")
    verify(parser.parse_args().base_url)
