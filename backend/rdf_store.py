"""One in-memory RDFLib Dataset shared by all API routers."""

from collections import Counter, defaultdict
from dataclasses import dataclass
from pathlib import Path

from rdflib import Dataset, Namespace, URIRef
from rdflib.namespace import RDF

from .config import PROJECT_ROOT, source_paths
from .facilities import Facility, KOAD, SCHEMA, read_hospitals, read_shelters
from .jsonld_sources import adapt_jsonld, parse_jsonld
from .regions import AREA_URI_PREFIX, area_code, load_region_names


EA = Namespace("https://example.org/emergency-alerts/vocab#")
GRAPH_IDS = {kind: URIRef(f"urn:safeon:source:{kind}") for kind in ("shelters", "hospitals", "alerts")}


def report_path(path: Path) -> str:
    try:
        return str(path.relative_to(PROJECT_ROOT))
    except ValueError:
        return str(path)


@dataclass(slots=True)
class RDFStore:
    dataset: Dataset
    graphs: dict[str, object]
    paths: dict[str, Path]
    facilities: tuple[Facility, ...]
    by_key: dict[tuple[str, str], Facility]
    region_names: dict[str, str]
    validation: dict

    def graph(self, source: str):
        """Named source graph for a teammate's future alert/statistics modules."""
        return self.graphs[source]


def _validate(store: RDFStore) -> dict:
    findings = []
    counts = Counter()

    def issue(kind: str, source: str, target: str, detail: str):
        counts[kind] += 1
        if len(findings) < 250:
            findings.append({"kind": kind, "source_file": report_path(store.paths[source]),
                             "target": target, "detail": detail})

    areas_by_code = defaultdict(set)
    for source in ("shelters", "hospitals"):
        graph = store.graph(source)
        declared = set(graph.subjects(RDF.type, SCHEMA.AdministrativeArea))
        for area in declared:
            code = area_code(str(area))
            if code:
                areas_by_code[code].add(str(area))
            else:
                issue("invalid_area_uri", source, str(area), "Expected the common 10-digit area URI")
            stored_code = graph.value(area, KOAD.divisionCode)
            if code and str(stored_code) != code:
                issue("area_code_mismatch", source, str(area), f"divisionCode={stored_code}")
        rows = [row for row in store.facilities if row.kind == ("shelter" if source == "shelters" else "hospital")]
        seen_ids = {}
        for row in rows:
            target = row.rdf_uri
            if not row.id:
                issue("missing_identifier", source, target, "dc:identifier missing")
            elif row.id in seen_ids:
                issue("duplicate_identifier", source, target, f"also at {seen_ids[row.id]}")
            else:
                seen_ids[row.id] = target
            if not row.name:
                issue("missing_name", source, target, "schema:name missing")
            if not row.name_norm:
                counts["missing_name_norm"] += 1
            if not row.road_address:
                counts["missing_road_address"] += 1
            if not row.parcel_address:
                counts["missing_parcel_address"] += 1
            if not row.category_name:
                counts["missing_category"] += 1
            if source == "hospitals":
                if not row.phone:
                    counts["missing_phone"] += 1
                if not row.phone_2:
                    counts["missing_phone_2"] += 1
            if not row.region_uri:
                issue("missing_area_link", source, target, "schema:containedInPlace missing")
            elif row.region_code is None:
                issue("invalid_area_link", source, target, row.region_uri)
            elif URIRef(row.region_uri) not in declared:
                issue("undeclared_area_link", source, target, row.region_uri)
            if row.latitude is None and row.longitude is None:
                counts["missing_coordinates"] += 1
            elif row.latitude is None or row.longitude is None:
                issue("incomplete_coordinates", source, target, f"{row.latitude}, {row.longitude}")
            elif not (-90 <= row.latitude <= 90 and -180 <= row.longitude <= 180):
                issue("invalid_coordinates", source, target, f"{row.latitude}, {row.longitude}")
        counts[f"{source}_objects"] = len(rows)
        counts[f"{source}_declared_areas"] = len(declared)

    for code, uris in areas_by_code.items():
        if len(uris) > 1:
            issue("conflicting_area_uri", "hospitals", code, ", ".join(sorted(uris)))

    alert_graph = store.graph("alerts")
    alert_subjects = set(alert_graph.subjects(RDF.type, EA.AlertMessage))
    alert_regions = {str(region) for region in alert_graph.objects(None, EA.recipientRegion)}
    counts["alerts_objects"] = len(alert_subjects)
    counts["alert_region_uris"] = len(alert_regions)
    counts["alert_region_uris_outside_safeon_scheme"] = sum(
        not uri.startswith(AREA_URI_PREFIX) for uri in alert_regions)

    for metric in ("missing_coordinates", "missing_name_norm", "missing_road_address",
                   "missing_parcel_address", "missing_category", "missing_phone",
                   "missing_phone_2", "missing_identifier", "duplicate_identifier",
                   "missing_name", "missing_area_link", "invalid_area_link",
                   "undeclared_area_link", "incomplete_coordinates", "invalid_coordinates",
                   "invalid_area_uri", "area_code_mismatch", "conflicting_area_uri"):
        counts.setdefault(metric, 0)

    return {
        "source_files": {kind: report_path(path) for kind, path in store.paths.items()},
        "triples": {kind: len(graph) for kind, graph in store.graphs.items()},
        "counts": dict(counts),
        "issues": findings,
        "issues_truncated": sum(counts[k] for k in (
            "missing_identifier", "duplicate_identifier", "missing_name", "missing_area_link",
            "invalid_area_link", "undeclared_area_link", "incomplete_coordinates",
            "invalid_coordinates", "invalid_area_uri", "area_code_mismatch",
            "conflicting_area_uri")) > len(findings),
        "area_uri_rule": AREA_URI_PREFIX + "{10-digit-code}",
        "alert_region_uri_note": "JSON-LD koso:legalDongCode is used directly for the common area URI; recipient names and source IDs are retained.",
    }


def load_store(paths: dict[str, Path] | None = None) -> RDFStore:
    paths = paths or source_paths()
    dataset = Dataset(store="default")
    graphs = {}
    for kind in ("shelters", "hospitals", "alerts"):
        path = paths[kind].resolve()
        if not path.is_file():
            raise FileNotFoundError(f"{kind} data file missing: {path}")
        if path.suffix.lower() not in {".jsonld", ".json-ld", ".json"}:
            raise ValueError(f"Expected a JSON-LD source file: {path}")
        graph = dataset.graph(GRAPH_IDS[kind])
        try:
            parse_jsonld(graph, path)
            adapt_jsonld(graph, kind)
        except Exception as exc:
            raise ValueError(f"JSON-LD loading failed for {kind}: {path}: {exc}") from exc
        graphs[kind] = graph
        paths[kind] = path
    facilities = tuple(read_shelters(graphs["shelters"]) + read_hospitals(graphs["hospitals"]))
    by_key = {(row.kind, row.id): row for row in facilities if row.id}
    store = RDFStore(dataset, graphs, paths, facilities, by_key, load_region_names(), {})
    store.validation = _validate(store)
    return store
