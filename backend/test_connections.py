import csv
import io
import json
import tempfile
import unittest
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

from .alerts import AlertFilter, AlertIndex, AreaHierarchy
from .api.connections import router
from .connections import ConnectionIndex, code_matches, code_scope, raw_list, recipient_pairs
from .rdf_store import load_store
from . import test_jsonld


class ConnectionTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        context = {"schema": "https://schema.org/", "dcterms": "http://purl.org/dc/terms/",
                   "koso": "http://localhost:8000/koso/", "xsd": "http://www.w3.org/2001/XMLSchema#"}
        def facility(ident, code, lat, hospital=False, status="사용중"):
            row = {"@id": "urn:" + ("hospital:" if hospital else "shelter:") + ident,
                   "dcterms:identifier": ident, "schema:name": "시설 " + ident,
                   "koso:normalizedName": "시설" + ident, "schema:address": "서울 테스트로 1",
                   "schema:latitude": str(lat), "schema:longitude": "127.0", "koso:legalDongCode": code}
            if hospital:
                row["schema:telephone"] = "02-0123-4567"
            else:
                row["koso:operatingStatus"] = status
                row["schema:maximumAttendeeCapacity"] = {"@value": "0120", "@type": "xsd:int"}
            return row
        self.hospitals = [facility("SAME", "1111010100", 37.5, True), facility("H2", "1120010100", 37.5002, True)]
        self.shelters = [facility("SAME", "1111010100", 37.5001), facility("S2", "1120010100", 37.5003),
                         facility("inactive", "1111010100", 37.50015, status="사용중지")]
        alerts = test_jsonld.JSONLDTests().alert_document()
        first = alerts["@graph"][0]
        first["koso:legalDongCode"] = ["1111000000", "1111010100"]
        first["koso:recipientRegionName"] = ["서울특별시 종로구", "서울특별시 종로구 청운동"]
        second = {**first, "@id": "urn:alert:2", "dc:identifier": "2", "schema:dateCreated": "2024-02-01T00:00:00",
                  "koso:legalDongCode": ["1100000000", "1200000000"], "koso:recipientRegionName": ["서울특별시", "전라남도"],
                  "koso:isUsableForMap": True}
        missing = {**first, "@id": "urn:alert:3", "dc:identifier": "3", "koso:legalDongCode": [],
                   "koso:recipientRegionName": [], "koso:recipientRegionId": []}
        missing.pop("schema:dateCreated")
        alerts["@graph"] += [second, missing]
        docs = {"hospitals": {"@context": context, "@graph": self.hospitals},
                "shelters": {"@id": "urn:graph:shelters", "@context": {**context, "schema": "http://schema.org/"}, "@graph": self.shelters},
                "alerts": alerts}
        paths = {}
        for kind, doc in docs.items():
            paths[kind] = Path(self.temp.name) / (kind + ".jsonld")
            paths[kind].write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
        store = load_store(paths)
        hierarchy = AreaHierarchy({"서울특별시": {"1100000000"}, "서울특별시 종로구": {"1111000000"},
            "서울특별시 종로구 청운동": {"1111010100"}, "전라남도": {"1200000000"}})
        self.index = ConnectionIndex(store, AlertIndex(store.graph("alerts"), hierarchy))
        app = FastAPI(); app.state.connection_index = self.index; app.include_router(router)
        self.client = TestClient(app)

    def tearDown(self):
        self.temp.cleanup()

    def test_all_code_levels_and_invalid_codes(self):
        for parent, child in (("4300000000", "4372025021"), ("4311000000", "4311110100"),
                              ("4311100000", "4311110100"), ("4372025000", "4372025021"),
                              ("4372025021", "4372025021")):
            self.assertTrue(code_matches(parent, child), (parent, child))
        self.assertFalse(code_matches("4311100000", "4311210100"))
        self.assertFalse(code_matches("4372025021", "4372025022"))
        self.assertIsNone(code_scope("0000000000"))
        self.assertIsNone(code_scope("190"))

    def test_k1_overlapping_regions_deduplicate_by_kind_and_identifier(self):
        selected = self.index.selection(AlertFilter(), True, "1")
        self.assertEqual({(f.kind, f.id) for f in selected.facilities}, {("hospital", "SAME"), ("shelter", "SAME")})
        self.assertEqual(len(selected.facilities), 2)
        self.assertEqual(len(self.index.selection(AlertFilter(), False, "1").facilities), 3)

    def test_overview_uses_all_messages_and_deduplicates_province_ids(self):
        data = self.index.summary(AlertFilter())
        self.assertEqual(data["summary"]["alerts"], 3)
        self.assertEqual(data["summary"]["unlinked_alerts"], 1)
        self.assertEqual(data["summary"]["missing_dates"], 1)
        counts = {r["code"]: r["alerts"] for r in data["regions"]}
        self.assertEqual(counts, {"1100000000": 2, "1200000000": 1})
        self.assertEqual(self.index.summary(AlertFilter(view="map"))["summary"]["alerts"], 1)

    def test_paging_and_csv_do_not_hide_unloaded_facilities(self):
        response = self.client.get("/api/connections/records", params={"entity": "shelters", "limit": 1})
        self.assertEqual(response.json()["total"], 2)
        self.assertEqual(len(response.json()["items"]), 1)
        csv_response = self.client.get("/api/connections/export.csv")
        rows = list(csv.DictReader(io.StringIO(csv_response.text.lstrip("\ufeff"))))
        targets = {(r["target_kind"], r["target_id"]) for r in rows if r["relation"] == "K1_REGION_FACILITY"}
        self.assertEqual(targets, {("hospital", "SAME"), ("hospital", "H2"), ("shelter", "SAME"), ("shelter", "S2")})
        self.assertTrue(any(r["relation"] == "ALERT_UNLINKED" and r["source_id"] == "3" for r in rows))

    def test_k1_evidence_contains_real_ids_codes_and_inclusion(self):
        data = self.client.get("/api/connections/evidence", params={"kind": "shelter", "facility_id": "SAME", "alert_id": "1"}).json()
        self.assertEqual(data["total"], 2)
        self.assertEqual({r["match"] for r in data["items"]}, {"동일 코드", "수신지역에 포함"})
        self.assertTrue(all(r["alert_id"] == "1" and r["facility_code"] == "1111010100" for r in data["items"]))

    def test_missing_recipient_labels_do_not_drop_code_relations(self):
        self.assertEqual(raw_list({"@value": "1111000000"}), ["1111000000"])
        self.assertEqual(list(recipient_pairs({"koso:legalDongCode": ["1111000000", "1111010100"],
                                             "koso:recipientRegionName": ["종로구"]})),
                         [("1111000000", "종로구"), ("1111010100", "")])
        source = self.index.source_nodes["alerts"]["1"]
        source["koso:recipientRegionName"] = []
        evidence = list(self.index.evidence(self.index.selection(AlertFilter(), True, "1"),
                                            self.index.facilities[("shelter", "SAME")]))
        self.assertEqual(len(evidence), 2)
        csv_rows = list(self.index.csv_rows(AlertFilter(), alert_id="1"))
        self.assertEqual(sum(row[0] == "K1_ALERT_REGION" for row in csv_rows), 2)

    def test_k2_includes_cross_district_targets_and_is_distance_sorted(self):
        data = self.client.get("/api/connections/nearby", params={"kind": "hospital", "facility_id": "SAME", "radius_m": 100}).json()
        self.assertEqual(data["total"], 2)
        self.assertEqual({r["facility"]["id"] for r in data["items"]}, {"SAME", "S2"})
        distances = [r["distance_m"] for r in data["items"]]
        self.assertEqual(distances, sorted(distances))
        reverse = self.client.get("/api/connections/nearby", params={"kind": "shelter", "facility_id": "S2", "radius_m": 100}).json()
        self.assertEqual(reverse["total"], 2)

    def test_type_flow_keeps_actual_recipient_codes_and_map_keeps_all_targets(self):
        summary = self.client.get("/api/connections", params={"alert_id": "1"}).json()
        self.assertEqual({r["code"] for r in summary["recipient_regions"]}, {"1111000000", "1111010100"})
        self.assertTrue(all(r["alerts"] == 1 for r in summary["recipient_regions"]))
        self.assertTrue(all(r["hospitals"] == 1 and r["shelters"] == 1 for r in summary["recipient_regions"]))
        self.assertEqual(summary["summary"]["hospitals"], 1)
        self.assertEqual(summary["summary"]["shelters"], 1)
        for radius in (10000, 20000, 30000):
            params = {"kind": "hospital", "facility_id": "SAME", "radius_m": radius}
            page = self.client.get("/api/connections/nearby", params={**params, "limit": 1}).json()
            result = self.client.get("/api/connections/nearby/map", params=params).json()
            self.assertEqual(len(page["items"]), 1)
            self.assertEqual(len(result["items"]), page["total"])
            self.assertEqual(result["total"], 2)

    def test_source_jsonld_and_literal_types_are_not_reconstructed_or_changed(self):
        data = self.client.get("/api/connections/record/shelter/SAME").json()
        self.assertEqual(data["source"], self.shelters[0])
        self.assertEqual(data["source"]["schema:maximumAttendeeCapacity"]["@value"], "0120")
        self.assertEqual(data["context"]["schema"], "http://schema.org/")
        hospital = self.client.get("/api/connections/record/hospital/SAME").json()
        self.assertEqual(hospital["source"], self.hospitals[0])
        self.assertEqual(hospital["record"]["phone"], "02-0123-4567")

    def test_empty_filters_dates_and_invalid_inputs(self):
        self.assertEqual(self.client.get("/api/connections", params={"q": "no_such_word"}).json()["summary"]["alerts"], 0)
        for endpoint, params in (("", {"start_date": "2025-01-01", "end_date": "2024-01-01"}),
                                 ("/records", {"entity": "invalid"}),
                                 ("/records", {"entity": "alerts", "drill_code": "123"}),
                                 ("/nearby", {"kind": "hospital", "facility_id": "SAME", "radius_m": -1})):
            self.assertEqual(self.client.get("/api/connections" + endpoint, params=params).status_code, 422)
        self.assertEqual(self.client.get("/api/connections/record/hospital/missing").status_code, 404)


if __name__ == "__main__":
    unittest.main()
