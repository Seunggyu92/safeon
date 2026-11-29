"""Read facility records from the actual SafeOn RDF predicates."""

from dataclasses import asdict, dataclass

from rdflib import Graph, Namespace, URIRef
from rdflib.namespace import RDF

from .regions import area_code


SCHEMA = Namespace("https://schema.org/")
DC = Namespace("http://purl.org/dc/elements/1.1/")
SKOS = Namespace("http://www.w3.org/2004/02/skos/core#")
DBO = Namespace("http://dbpedia.org/ontology/")
DCTERMS = Namespace("http://purl.org/dc/terms/")
SAFEON = Namespace("https://example.org/safeon/vocab/")
KOAD = Namespace("http://vocab.datahub.kr/def/administrative-division/")


def value(graph: Graph, subject, predicate) -> str | None:
    node = graph.value(subject, predicate)
    return str(node) if node is not None else None


def decimal_value(graph: Graph, subject, predicate) -> float | None:
    raw = value(graph, subject, predicate)
    if raw is None or raw == "":
        return None
    try:
        return float(raw)
    except ValueError:
        return None


@dataclass(frozen=True, slots=True)
class Facility:
    id: str | None
    kind: str
    rdf_uri: str
    name: str | None
    name_norm: str | None
    road_address: str | None
    parcel_address: str | None
    latitude: float | None
    longitude: float | None
    region_code: str | None
    region_uri: str | None
    category_code: str | None
    category_name: str | None
    phone: str | None
    phone_2: str | None
    capacity: int | None
    status: str | None
    location_type: str | None
    designated_date: str | None
    source_local_government_uri: str | None

    def json(self, distance_m: float | None = None) -> dict:
        result = asdict(self)
        result["distance_m"] = round(distance_m, 2) if distance_m is not None else None
        return result


def _point(graph: Graph, geo) -> tuple[float | None, float | None]:
    if geo is None:
        return None, None
    return decimal_value(graph, geo, SCHEMA.latitude), decimal_value(graph, geo, SCHEMA.longitude)


def read_hospitals(graph: Graph) -> list[Facility]:
    records = []
    for subject in graph.subjects(RDF.type, SCHEMA.MedicalOrganization):
        place = graph.value(subject, SCHEMA.location)
        geo = graph.value(place, SCHEMA.geo) if place else None
        lat, lon = _point(graph, geo)
        region = graph.value(place, SCHEMA.containedInPlace) if place else None
        category = graph.value(subject, DC.type)
        addresses = {}
        for statement in graph.subjects(RDF.subject, subject):
            if graph.value(statement, RDF.predicate) != SCHEMA.address:
                continue
            column = value(graph, statement, DC.identifier)
            address = value(graph, statement, RDF.object)
            if column in ("addr", "parcel_addr"):
                addresses[column] = address
        phones = {}
        for contact in graph.objects(subject, SCHEMA.contactPoint):
            column = value(graph, contact, DC.identifier)
            if column in ("tel", "tel_2"):
                phones[column] = value(graph, contact, SCHEMA.telephone)
        records.append(Facility(
            id=value(graph, subject, DC.identifier), kind="hospital", rdf_uri=str(subject),
            name=value(graph, subject, SCHEMA.name), name_norm=value(graph, subject, SKOS.hiddenLabel),
            road_address=addresses.get("addr"), parcel_address=addresses.get("parcel_addr"),
            latitude=lat, longitude=lon, region_code=area_code(str(region) if region else None),
            region_uri=str(region) if region else None,
            category_code=value(graph, category, SCHEMA.codeValue) if category else None,
            category_name=value(graph, category, SCHEMA.name) if category else None,
            phone=phones.get("tel"), phone_2=phones.get("tel_2"),
            capacity=None, status=None, location_type=None, designated_date=None,
            source_local_government_uri=None,
        ))
    return sorted(records, key=lambda row: row.id or "")


def read_shelters(graph: Graph) -> list[Facility]:
    records = []
    for subject in graph.subjects(RDF.type, SCHEMA.Place):
        # Shelter RDF has Place as the top-level facility class. Geo nodes and
        # PostalAddress nodes have their own, different types.
        if not str(subject).startswith("https://example.org/safeon/shelter/") or "/" in str(subject).removeprefix("https://example.org/safeon/shelter/"):
            continue
        geo = graph.value(subject, SCHEMA.geo)
        lat, lon = _point(graph, geo)
        region = graph.value(subject, SCHEMA.containedInPlace)
        addresses = {}
        for address in graph.objects(subject, SCHEMA.address):
            label = value(graph, address, SCHEMA.description) or ""
            if label == "도로명주소":
                addresses["road"] = value(graph, address, SCHEMA.name)
            elif "지번" in label:
                addresses["parcel"] = value(graph, address, SCHEMA.name)
        location_type = None
        for prop in graph.objects(subject, SCHEMA.additionalProperty):
            if value(graph, prop, SCHEMA.name) == "시설위치(지상/지하)":
                location_type = value(graph, prop, SCHEMA.value)
        capacity_raw = value(graph, subject, SCHEMA.maximumAttendeeCapacity)
        try:
            capacity = int(capacity_raw) if capacity_raw is not None else None
        except ValueError:
            capacity = None
        source_org = graph.value(subject, SAFEON.sourceLocalGovernment)
        records.append(Facility(
            id=value(graph, subject, DC.identifier), kind="shelter", rdf_uri=str(subject),
            name=value(graph, subject, SCHEMA.name), name_norm=value(graph, subject, SKOS.hiddenLabel),
            road_address=addresses.get("road"), parcel_address=addresses.get("parcel"),
            latitude=lat, longitude=lon, region_code=area_code(str(region) if region else None),
            region_uri=str(region) if region else None,
            category_code=None, category_name=value(graph, subject, DC.type),
            phone=None, phone_2=None, capacity=capacity,
            status=value(graph, subject, DBO.status), location_type=location_type,
            designated_date=value(graph, subject, DCTERMS.date),
            source_local_government_uri=str(source_org) if source_org else None,
        ))
    return sorted(records, key=lambda row: row.id or "")
