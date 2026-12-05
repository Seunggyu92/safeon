"""Adapt the supplied flat JSON-LD vocabularies to the existing API RDF model.

RDFLib parses @context, typed literals and RDF lists first. Original triples,
resource identifiers and files are retained; these are additional API mappings.
"""
from urllib.parse import quote

from rdflib import BNode, Dataset, Literal, Namespace, URIRef
from rdflib.namespace import RDF, RDFS

from .facilities import DC, DCTERMS, DBO, KOAD, SAFEON, SCHEMA, SKOS
from .regions import AREA_URI_PREFIX, CODE_RE

SCHEMA_HTTP = Namespace("http://schema.org/")
KOSO = Namespace("http://localhost:8000/koso/")
EA = Namespace("https://example.org/emergency-alerts/vocab#")


def parse_jsonld(graph, path):
    # The shelter export has a named @graph. Include all graphs in this file,
    # isolated from the other two files, before building the API source graph.
    document = Dataset(default_union=True)
    document.parse(path, format="json-ld")
    for triple in document.triples((None, None, None)):
        graph.add(triple)


def scalar(graph, subject, *predicates):
    values = {value for predicate in predicates for value in graph.objects(subject, predicate)}
    if len(values) > 1:
        raise ValueError(f"Conflicting JSON-LD values for {subject}: {predicates}")
    return next(iter(values), None)


def schema_value(graph, subject, name):
    return scalar(graph, subject, SCHEMA[name], SCHEMA_HTTP[name])


def add(graph, subject, predicate, value):
    if value is not None:
        graph.add((subject, predicate, value))


def area(graph, code):
    if code is None or not CODE_RE.fullmatch(str(code)):
        raise ValueError(f"JSON-LD legalDongCode must be a 10-digit code: {code}")
    resource = URIRef(AREA_URI_PREFIX + str(code))
    graph.add((resource, RDF.type, SCHEMA.AdministrativeArea))
    graph.add((resource, KOAD.divisionCode, Literal(str(code))))
    return resource


def rdf_list(graph, subject, predicate):
    head = scalar(graph, subject, predicate)
    if head is None:
        return []
    if head == RDF.nil:
        return []
    if (head, RDF.first, None) not in graph:
        raise ValueError(f"Expected a JSON-LD @list for {subject} {predicate}")
    # Reject cyclic or incomplete list cells rather than silently losing targets.
    result = []
    seen = set()
    while head != RDF.nil:
        if head in seen:
            raise ValueError(f"Cyclic JSON-LD list for {subject} {predicate}")
        seen.add(head)
        item = scalar(graph, head, RDF.first)
        rest = scalar(graph, head, RDF.rest)
        if item is None or rest is None:
            raise ValueError(f"Incomplete JSON-LD list for {subject} {predicate}")
        result.append(item)
        head = rest
    return result


def adapt_facilities(graph, kind):
    subjects = list(graph.subjects(DCTERMS.identifier, None))
    if not subjects:
        raise ValueError(f"No {kind} records with dcterms:identifier in JSON-LD")
    for subject in subjects:
        graph.add((subject, RDF.type, SCHEMA.Place if kind == "shelters" else SCHEMA.MedicalOrganization))
        if kind == "shelters":
            graph.add((subject, RDF.type, SAFEON.Shelter))
        add(graph, subject, DC.identifier, scalar(graph, subject, DCTERMS.identifier))
        add(graph, subject, SCHEMA.name, schema_value(graph, subject, "name"))
        add(graph, subject, SKOS.hiddenLabel, scalar(graph, subject, KOSO.normalizedName))
        geo = BNode()
        graph.add((geo, RDF.type, SCHEMA.GeoCoordinates))
        add(graph, geo, SCHEMA.latitude, schema_value(graph, subject, "latitude"))
        add(graph, geo, SCHEMA.longitude, schema_value(graph, subject, "longitude"))
        region = area(graph, scalar(graph, subject, KOSO.legalDongCode))
        address = schema_value(graph, subject, "address")
        if kind == "shelters":
            graph.add((subject, SCHEMA.geo, geo))
            graph.add((subject, SCHEMA.containedInPlace, region))
            if address is not None:
                node = BNode()
                graph.add((subject, SCHEMA.address, node))
                graph.add((node, RDF.type, SCHEMA.PostalAddress))
                graph.add((node, SCHEMA.description, Literal("도로명주소")))
                graph.add((node, SCHEMA.name, address))
            add(graph, subject, SCHEMA.maximumAttendeeCapacity, schema_value(graph, subject, "maximumAttendeeCapacity"))
            add(graph, subject, DBO.status, scalar(graph, subject, KOSO.operatingStatus))
            add(graph, subject, DCTERMS.date, scalar(graph, subject, KOSO.designatedDate))
            location = scalar(graph, subject, KOSO.locationType)
            if location is not None:
                prop = BNode()
                graph.add((subject, SCHEMA.additionalProperty, prop))
                graph.add((prop, SCHEMA.name, Literal("시설위치(지상/지하)")))
                graph.add((prop, SCHEMA.value, location))
        else:
            place = BNode()
            graph.add((subject, SCHEMA.location, place))
            graph.add((place, SCHEMA.geo, geo))
            graph.add((place, SCHEMA.containedInPlace, region))
            if address is not None:
                statement = BNode()
                for predicate, value in ((RDF.type, RDF.Statement), (RDF.subject, subject),
                                         (RDF.predicate, SCHEMA.address), (RDF.object, address),
                                         (DC.identifier, Literal("addr"))):
                    graph.add((statement, predicate, value))
            phone = schema_value(graph, subject, "telephone")
            if phone is not None:
                contact = BNode()
                graph.add((subject, SCHEMA.contactPoint, contact))
                graph.add((contact, DC.identifier, Literal("tel")))
                graph.add((contact, SCHEMA.telephone, phone))


def vocabulary(graph, code, name, kind):
    if code is None and name is None:
        return None
    resource = URIRef("https://example.org/safeon/vocabulary/" + kind + "/" + quote(str(code or name), safe=""))
    graph.add((resource, RDF.type, EA.DisasterType if kind == "disaster" else EA.EmergencyLevel))
    add(graph, resource, EA.code, code)
    add(graph, resource, RDFS.label, name)
    return resource


def adapt_alerts(graph):
    subjects = list(graph.subjects(DC.identifier, None))
    if not subjects:
        raise ValueError("No alert records with dc:identifier in JSON-LD")
    for subject in subjects:
        graph.add((subject, RDF.type, EA.AlertMessage))
        add(graph, subject, EA.serialNumber, scalar(graph, subject, DC.identifier))
        add(graph, subject, EA.messageContent, schema_value(graph, subject, "text"))
        created = schema_value(graph, subject, "dateCreated")
        add(graph, subject, EA.createdAt, created)
        add(graph, subject, EA.sourceCreatedAt, created)
        add(graph, subject, EA.webUsable, scalar(graph, subject, KOSO.isUsableForMap))
        for predicate, code_key, name_key, kind in (
            (EA.disasterType, KOSO.disasterTypeId, KOSO.disasterTypeName, "disaster"),
            (EA.emergencyLevel, KOSO.emergencyLevelId, KOSO.emergencyLevelName, "level"),
        ):
            add(graph, subject, predicate, vocabulary(graph, scalar(graph, subject, code_key),
                                                     scalar(graph, subject, name_key), kind))
        codes = rdf_list(graph, subject, KOSO.legalDongCode)
        names = rdf_list(graph, subject, KOSO.recipientRegionName)
        ids = rdf_list(graph, subject, KOSO.recipientRegionId)
        if not len(codes) == len(names) == len(ids):
            raise ValueError(f"Recipient code/name/ID list lengths differ for {subject}")
        add(graph, subject, EA.sourceRecipientRegionName, Literal(", ".join(map(str, names))))
        add(graph, subject, EA.sourceRecipientRegionId, Literal(", ".join(map(str, ids))))
        for code, name, ident in zip(codes, names, ids):
            region = area(graph, code)
            graph.add((region, RDF.type, EA.RecipientRegion))
            add(graph, region, RDFS.label, name)
            add(graph, region, EA.code, ident)
            graph.add((subject, EA.recipientRegion, region))


def adapt_jsonld(graph, kind):
    if kind == "alerts":
        adapt_alerts(graph)
    else:
        adapt_facilities(graph, kind)
