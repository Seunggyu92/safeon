"""Shared, in-memory K1/K2 relations over the existing JSON-LD inputs.

The prefix levels follow the supplied visualization's source/core.js. No source
objects or IRIs are rewritten, no address join is made, and no database is used.
"""
import csv
import hashlib
import io
import json
from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import date
from functools import lru_cache

from geographiclib.geodesic import Geodesic

from .alerts import AlertFilter, key
from .regions import CODE_RE


def code_scope(code):
    code = str(code or "")
    if not CODE_RE.fullmatch(code) or code == "0000000000":
        return None
    for suffix, length, level in (("00000000", 2, "시·도"), ("000000", 4, "시·군(하위 구 포함)"),
                                  ("00000", 5, "시·군·구"), ("00", 8, "읍·면·동")):
        if code.endswith(suffix):
            return {"code": code, "prefix": code[:length], "level": level}
    return {"code": code, "prefix": code, "level": "리"}


def code_matches(region, facility):
    scope = code_scope(region)
    return bool(scope and CODE_RE.fullmatch(str(facility or "")) and str(facility).startswith(scope["prefix"]))


def overlaps(a, b):
    return code_matches(a, b) or code_matches(b, a)


def raw_value(value):
    if isinstance(value, dict):
        return value.get("@value", value.get("@list", value.get("@id")))
    return value


def raw_list(value):
    value = raw_value(value)
    if value is None:
        return []
    return [str(raw_value(v)) for v in value] if isinstance(value, list) else [str(value)]


def recipient_pairs(source):
    names = raw_list(source.get("koso:recipientRegionName"))
    for index, code in enumerate(raw_list(source.get("koso:legalDongCode"))):
        yield code, names[index] if index < len(names) else ""


@dataclass
class Selection:
    alerts: tuple
    facilities: tuple
    code_alert_ids: dict


class ConnectionIndex:
    def __init__(self, store, alert_index):
        self.store = store
        self.alerts = alert_index
        self.prefixes = defaultdict(list)
        self.facilities = dict(store.by_key)
        for facility in store.facilities:
            if code_scope(facility.region_code):
                for length in (2, 4, 5, 8, 10):
                    self.prefixes[facility.region_code[:length]].append(facility)
        self.region_names = {**alert_index.hierarchy.names, **store.region_names}
        self.source_nodes = {}
        self.contexts = {}
        self.sources = []
        for kind, path in store.paths.items():
            content = path.read_bytes()
            doc = json.loads(content.decode("utf-8-sig"))
            self.contexts[kind] = doc.get("@context", {})
            predicate = "dc:identifier" if kind == "alerts" else "dcterms:identifier"
            records = doc["@graph"]
            self.source_nodes[kind] = {str(raw_value(row[predicate])): row for row in records}
            if len(self.source_nodes[kind]) != len(records):
                raise ValueError(f"Duplicate identifiers in {path}")
            self.sources.append({"kind": kind, "name": path.name, "records": len(records),
                                 "sha256": hashlib.sha256(content).hexdigest()})
        # Names retain the labels supplied with the codes; no historic-code remap.
        for row in self.source_nodes["alerts"].values():
            for code, name in recipient_pairs(row):
                if name:
                    self.region_names.setdefault(code, name)
        self.search_facilities = {k: key(" ".join(filter(None, (f.id, f.name, f.name_norm, f.road_address))))
                                  for k, f in self.facilities.items()}

    def metadata(self):
        return {"sources": self.sources, "counts": {
            "hospitals": sum(f.kind == "hospital" for f in self.store.facilities),
            "shelters": sum(f.kind == "shelter" for f in self.store.facilities),
            "active_shelters": sum(f.kind == "shelter" and f.status == "사용중" for f in self.store.facilities),
            "alerts": len(self.alerts.rows),
            "usable_alerts": sum(r["map_usable"] is True for r in self.alerts.rows)},
            "regions": [{"code": c, "name": self.region_names.get(c, c)} for c in sorted(self.alerts.available_codes)],
            "observed_start": str(self.alerts.start), "observed_end": str(self.alerts.end)}

    def match_facilities(self, codes, active_only):
        found = {}
        for code in set(codes):
            scope = code_scope(code)
            if not scope:
                continue
            for facility in self.prefixes.get(scope["prefix"], ()):
                if active_only and facility.kind == "shelter" and facility.status != "사용중":
                    continue
                found[(facility.kind, facility.id)] = facility
        return tuple(sorted(found.values(), key=lambda f: (f.kind, f.name or "", f.id or "")))

    @lru_cache(maxsize=4)
    def selection(self, filters, active_only=True, alert_id=None):
        rows = self.alerts.select(filters)
        if alert_id:
            rows = tuple(r for r in rows if r["id"] == alert_id)
        codes = defaultdict(set)
        for row in rows:
            for code in self.alerts.legal_codes[row["id"]]:
                codes[code].add(row["id"])
        return Selection(rows, self.match_facilities(codes, active_only), dict(codes))

    def members(self, selection, entity, drill_code=None):
        if entity == "alerts":
            if not drill_code:
                return selection.alerts
            ids = set().union(*(ids for code, ids in selection.code_alert_ids.items() if overlaps(code, drill_code)))
            return tuple(row for row in selection.alerts if row["id"] in ids)
        kind = "hospital" if entity == "hospitals" else "shelter"
        return tuple(f for f in selection.facilities if f.kind == kind and
                     (not drill_code or code_matches(drill_code, f.region_code)))

    def summary(self, filters, active_only=True, alert_id=None):
        selection = self.selection(filters, active_only, alert_id)
        provinces = defaultdict(set)
        for code, ids in selection.code_alert_ids.items():
            if code_scope(code):
                provinces[code[:2] + "00000000"].update(ids)
        hospitals = Counter(); shelters = Counter()
        for facility in selection.facilities:
            target = hospitals if facility.kind == "hospital" else shelters
            target[facility.region_code[:2] + "00000000"] += 1
        monthly = Counter(self.alerts.times[r["id"]].strftime("%Y-%m") for r in selection.alerts
                          if self.alerts.times[r["id"]])
        months = []
        start = max(self.alerts.start, filters.start_date or self.alerts.start) if self.alerts.start else None
        end = min(self.alerts.end, filters.end_date or self.alerts.end) if self.alerts.end else None
        if start and end and start <= end:
            cursor = start.replace(day=1)
            while cursor <= end:
                month = cursor.strftime("%Y-%m")
                months.append({"month": month, "count": monthly[month] if month in self.alerts.observed_months else None})
                cursor = date(cursor.year + (cursor.month == 12), cursor.month % 12 + 1, 1)
        recipient_regions = []
        for code, ids in sorted(selection.code_alert_ids.items(), key=lambda pair: (-len(pair[1]), pair[0])):
            connected = self.match_facilities((code,), active_only)
            scope = code_scope(code)
            recipient_regions.append({"code": code, "name": self.region_names.get(code, code), "alerts": len(ids),
                                      "level": scope["level"] if scope else "미확인", "prefix": scope["prefix"] if scope else None,
                                      "hospitals": sum(f.kind == "hospital" for f in connected),
                                      "shelters": sum(f.kind == "shelter" for f in connected)})
        return {"summary": {"alerts": len(selection.alerts), "hospitals": sum(hospitals.values()),
                            "shelters": sum(shelters.values()), "recipient_codes": len(selection.code_alert_ids),
                            "usable_alerts": sum(r["map_usable"] is True for r in selection.alerts),
                            "unlinked_alerts": sum(not self.alerts.legal_codes[r["id"]] for r in selection.alerts),
                            "missing_dates": sum(self.alerts.times[r["id"]] is None for r in selection.alerts)},
                "regions": [{"code": code, "name": self.region_names.get(code, code), "alerts": len(ids),
                             "hospitals": hospitals[code], "shelters": shelters[code]} for code, ids in sorted(provinces.items())],
                "recipient_regions": recipient_regions,
                "monthly": months, "selected_alert": self.alerts.by_id.get(alert_id) if alert_id and selection.alerts else None,
                "basis": "K1 recipient ranges → facilities; distinct message IDs and kind+facility ID; K4 time filter; K5 type filter"}

    def evidence(self, selection, facility):
        allowed = {r["id"] for r in selection.alerts}
        matching = {code: ids for code, ids in selection.code_alert_ids.items() if code_matches(code, facility.region_code)}
        ids = set().union(*matching.values()) if matching else set()
        for row in selection.alerts:
            if row["id"] not in ids or row["id"] not in allowed:
                continue
            source = self.source_nodes["alerts"][row["id"]]
            for code, name in recipient_pairs(source):
                if code not in matching:
                    continue
                yield {"rule": "K1", "alert_id": row["id"], "recipient_name": name, "recipient_code": code,
                       "recipient_level": code_scope(code)["level"], "facility_kind": facility.kind,
                       "facility_id": facility.id, "facility_name": facility.name, "facility_code": facility.region_code,
                       "match": "동일 코드" if code == facility.region_code else "수신지역에 포함",
                       "key": "koso:legalDongCode"}

    @lru_cache(maxsize=24)
    def nearby(self, kind, ident, radius_m, active_only):
        source = self.facilities.get((kind, ident))
        if source is None:
            raise KeyError("시설 ID가 없습니다.")
        valid = lambda f: (f.latitude is not None and f.longitude is not None and
                           -90 <= f.latitude <= 90 and -180 <= f.longitude <= 180)
        rows = []
        missing = 0
        if valid(source):
            for target in self.store.facilities:
                if target.kind == source.kind or (active_only and target.kind == "shelter" and target.status != "사용중"):
                    continue
                if not valid(target):
                    missing += 1
                    continue
                meters = Geodesic.WGS84.Inverse(source.latitude, source.longitude, target.latitude, target.longitude)["s12"]
                if meters <= radius_m:
                    rows.append((target, meters))
        rows.sort(key=lambda pair: (pair[1], pair[0].kind, pair[0].id))
        return source, tuple(rows), valid(source), missing

    def record(self, kind, ident):
        source_kind = {"alert": "alerts", "hospital": "hospitals", "shelter": "shelters"}[kind]
        source = self.source_nodes[source_kind].get(ident)
        if source is None:
            raise KeyError("기록이 없습니다.")
        record = self.alerts.by_id[ident] if kind == "alert" else self.facilities[(kind, ident)].json()
        return {"kind": kind, "record": record, "source_file": next(s["name"] for s in self.sources if s["kind"] == source_kind),
                "source": source, "context": self.contexts[source_kind]}

    def csv_rows(self, filters, active_only=True, alert_id=None):
        selection = self.selection(filters, active_only, alert_id)
        yield ["relation", "source_kind", "source_id", "source_name", "recipient_code", "target_kind", "target_id", "target_name", "target_code", "evidence"]
        # A lossless factorization of the complete graph avoids an alert×facility
        # Cartesian export. Joining the two relation types recovers every K1 path.
        for row in selection.alerts:
            source = self.source_nodes["alerts"][row["id"]]
            seen = set()
            if not raw_list(source.get("koso:legalDongCode")):
                yield ["ALERT_UNLINKED", "alert", row["id"], "", "", "", "", "", "", "수신지역 코드 없음; 원문은 개별 기록에서 확인"]
            for code, name in recipient_pairs(source):
                if code in seen:
                    continue
                seen.add(code)
                yield ["K1_ALERT_REGION", "alert", row["id"], row["disaster_type"]["name"] if row["disaster_type"] else "", code,
                       "region", code, name, code, "원본 koso:legalDongCode 수신지역"]
        for code in sorted(selection.code_alert_ids):
            for facility in self.match_facilities((code,), active_only):
                yield ["K1_REGION_FACILITY", "region", code, self.region_names.get(code, code), code,
                       facility.kind, facility.id, facility.name, facility.region_code,
                       "동일 코드" if code == facility.region_code else "수신지역에 포함"]


def csv_stream(rows):
    yield "\ufeff"
    stream = io.StringIO(newline="")
    writer = csv.writer(stream)
    for row in rows:
        writer.writerow([("'" + str(v)) if isinstance(v, str) and v[:1] in ("=", "+", "-", "@") else v for v in row])
        if stream.tell() >= 65536:
            yield stream.getvalue()
            stream.seek(0); stream.truncate(0)
    if stream.tell():
        yield stream.getvalue()
