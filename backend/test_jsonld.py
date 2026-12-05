"""JSON-LD input regressions. Run: python -m backend.test_jsonld"""
import json
import tempfile
import unittest
from pathlib import Path

from rdflib import Graph, URIRef

from .alerts import AlertFilter, AlertIndex, AreaHierarchy
from .alert_statistics import statistics
from .facilities import read_hospitals, read_shelters
from .jsonld_sources import adapt_jsonld, parse_jsonld


def load(document, kind):
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "source.jsonld"
        path.write_text(json.dumps(document, ensure_ascii=False), encoding="utf-8")
        graph = Graph()
        parse_jsonld(graph, path)
    adapt_jsonld(graph, kind)
    return graph


class JSONLDTests(unittest.TestCase):
    def test_named_shelter_graph_http_schema_and_typed_values(self):
        source_id = "http://127.0.0.1:3333/5013"
        graph = load({"@id": "http://127.0.0.1:3333", "@context": {
            "schema": "http://schema.org/", "dcterms": "http://purl.org/dc/terms/",
            "koso": "http://localhost:8000/koso/", "xsd": "http://www.w3.org/2001/XMLSchema#",
        }, "@graph": [{"@id": source_id, "dcterms:identifier": "S1",
            "schema:name": "테스트 대피소", "koso:normalizedName": "테스트대피소",
            "schema:address": "서울특별시 종로구 테스트로 1",
            "schema:latitude": {"@value": "37.5", "@type": "xsd:decimal"},
            "schema:longitude": {"@value": "127.0", "@type": "xsd:decimal"},
            "schema:maximumAttendeeCapacity": {"@value": "120", "@type": "xsd:int"},
            "koso:legalDongCode": "1111010100", "koso:operatingStatus": "사용중",
            "koso:locationType": "지하", "koso:designatedDate": {"@value": "2024-01-01", "@type": "xsd:date"},
        }]}, "shelters")
        row, = read_shelters(graph)
        self.assertEqual((row.id, row.rdf_uri, row.capacity), ("S1", source_id, 120))
        self.assertEqual((row.latitude, row.longitude), (37.5, 127.0))
        self.assertEqual(row.region_code, "1111010100")
        self.assertEqual(row.region_uri, "https://example.org/safeon/area/1111010100")
        self.assertEqual((row.status, row.location_type, row.designated_date), ("사용중", "지하", "2024-01-01"))
        self.assertIsNone(row.category_name)
        self.assertIsNone(row.parcel_address)

    def test_flat_hospital_without_type_or_nested_place(self):
        graph = load({"@context": {"schema": "https://schema.org/",
            "dcterms": "http://purl.org/dc/terms/", "koso": "http://localhost:8000/koso/"},
            "@graph": [{"@id": "urn:hospital:H1", "dcterms:identifier": "H1",
                "schema:name": "병원", "koso:normalizedName": "병원", "schema:address": "서울 테스트로 2",
                "schema:latitude": "37.5", "schema:longitude": "127.0",
                "koso:legalDongCode": "1111010100", "schema:telephone": "02-123-4567"}]}, "hospitals")
        row, = read_hospitals(graph)
        self.assertEqual((row.id, row.phone, row.latitude), ("H1", "02-123-4567", 37.5))
        self.assertEqual(row.road_address, "서울 테스트로 2")
        self.assertIsNone(row.phone_2)
        self.assertIsNone(row.category_code)
        self.assertIsNone(row.parcel_address)

    def alert_document(self):
        context = {"schema": "https://schema.org/", "dc": "http://purl.org/dc/elements/1.1/",
                   "koso": "http://localhost:8000/koso/", "xsd": "http://www.w3.org/2001/XMLSchema#"}
        for name in ("legalDongCode", "recipientRegionName", "recipientRegionId"):
            context["koso:" + name] = {"@id": "koso:" + name, "@container": "@list", "@type": "xsd:string"}
        context["koso:isUsableForMap"] = {"@id": "koso:isUsableForMap", "@type": "xsd:boolean"}
        context["schema:dateCreated"] = {"@id": "schema:dateCreated", "@type": "xsd:dateTime"}
        row = {"@id": "urn:alert:1", "dc:identifier": "1", "schema:text": "호우\n원문",
               "schema:dateCreated": "2024-01-31T23:59:59", "koso:isUsableForMap": False,
               "koso:legalDongCode": ["1111010100", "1111010200"],
               "koso:recipientRegionName": ["서울특별시 종로구 청운동", "서울특별시 종로구 신교동"],
               "koso:recipientRegionId": ["a", "b"], "koso:disasterTypeId": "3", "koso:disasterTypeName": "호우",
               "koso:emergencyLevelId": "4372", "koso:emergencyLevelName": "안전안내"}
        return {"@context": context, "@graph": [row]}

    def test_ordered_recipient_lists_boolean_and_unique_rollup(self):
        graph = load(self.alert_document(), "alerts")
        hierarchy = AreaHierarchy({"서울특별시": {"1100000000"}, "서울특별시 종로구": {"1111000000"},
            "서울특별시 종로구 청운동": {"1111010100"}, "서울특별시 종로구 신교동": {"1111010200"}})
        index = AlertIndex(graph, hierarchy)
        row = index.by_id["1"]
        self.assertEqual((row["rdf_uri"], row["body"]), ("urn:alert:1", "호우\n원문"))
        self.assertFalse(row["map_usable"])
        self.assertEqual(len(index.select(AlertFilter(view="map"))), 0)
        self.assertEqual(row["source_recipient_ids"], "a, b")
        self.assertEqual(len(row["recipient_regions"]), 2)
        counts = {r["code"]: r["count"] for r in statistics(index, AlertFilter())["by_region"]}
        self.assertEqual(counts["1111000000"], 1)
        self.assertEqual(row["disaster_type"]["name"], "호우")

    def test_recipient_length_mismatch_is_rejected(self):
        document = self.alert_document()
        document["@graph"][0]["koso:recipientRegionId"] = ["a"]
        with self.assertRaisesRegex(ValueError, "lengths differ"):
            load(document, "alerts")

    def test_invalid_legal_code_is_rejected(self):
        document = self.alert_document()
        document["@graph"][0]["koso:legalDongCode"][0] = "123"
        with self.assertRaisesRegex(ValueError, "10-digit"):
            load(document, "alerts")


if __name__ == "__main__":
    unittest.main()
