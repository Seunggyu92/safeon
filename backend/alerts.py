"""Immutable alert index over the existing shared startup RDF graph."""
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone
from functools import lru_cache
from collections import defaultdict
import unicodedata

from rdflib import Namespace
from rdflib.namespace import RDF, RDFS, XSD

from .normalize_alert_areas import legal_reference
from .regions import AREA_URI_PREFIX, area_code

EA = Namespace('https://example.org/emergency-alerts/vocab#')
KST = timezone(timedelta(hours=9), 'Asia/Seoul')
TIME_POLICY = {'filter_timezone':'Asia/Seoul', 'source_timezone_confirmed':False,
               'naive_time_policy':'Project policy: interpret source wall time in Korea; original literal retained.',
               'provider_reference':'https://www.safetydata.go.kr/disaster-data/view?dataSn=228'}


def key(value):
    return ''.join(unicodedata.normalize('NFKC',value or '').casefold().split())


def one(graph, subject, predicate):
    values=set(graph.objects(subject,predicate))
    if len(values)>1: raise ValueError(f'Conflicting scalar values: {subject} {predicate}')
    return next(iter(values),None)


def text(graph, subject, predicate):
    value=one(graph,subject,predicate)
    return str(value) if value is not None else None


def parsed_time(value):
    if not value: return None
    try:
        dt=datetime.fromisoformat(value.replace('Z','+00:00'))
    except ValueError: return None
    return dt.astimezone(KST) if dt.tzinfo else dt.replace(tzinfo=KST)


@dataclass(frozen=True)
class AlertFilter:
    q: str = ''
    region_code: str | None = None
    include_children: bool = True
    start_date: date | None = None
    end_date: date | None = None
    disaster_type: str | None = None
    emergency_level: str | None = None
    view: str = 'all'


class AreaHierarchy:
    def __init__(self, reference=None):
        self.by_name=reference if reference is not None else legal_reference()
        code_names=defaultdict(set)
        for name,codes in self.by_name.items():
            for code in codes: code_names[code].add(name)
        self.names={code:sorted(names)[0] for code,names in code_names.items()}
        self.ancestors={}
        for code,names in code_names.items():
            possibilities=[]
            for name in names:
                parts=name.split(); parents={code}
                for i in range(1,len(parts)):
                    candidates=self.by_name.get(' '.join(parts[:i]),set())
                    if len(candidates)==1: parents.update(candidates)
                possibilities.append(parents)
            # Never bridge historical/name ambiguity through a numeric prefix.
            self.ancestors[code]=set.intersection(*possibilities)

    def within(self, child, parent, include_children=True):
        return bool(child and (child==parent or (include_children and parent in self.ancestors.get(child,{child}))))


class AlertIndex:
    def __init__(self, graph, hierarchy=None):
        self.hierarchy=hierarchy or AreaHierarchy()
        self.regions={}
        for uri in graph.subjects(RDF.type,EA.RecipientRegion):
            code=area_code(str(uri)); names=sorted(map(str,graph.objects(uri,RDFS.label)))
            self.regions[str(uri)]={'rdf_uri':str(uri), 'legal_code':code,
                'source_ids':sorted(map(str,graph.objects(uri,EA.code))), 'names':names,
                'connection_status':'linked' if code else 'unverified'}
        self.types=self._vocabulary(graph,EA.DisasterType)
        self.levels=self._vocabulary(graph,EA.EmergencyLevel)
        rows={}; self.times={}; self.search={}; self.legal_codes={}
        for uri in sorted(graph.subjects(RDF.type,EA.AlertMessage),key=str):
            ident=text(graph,uri,EA.serialNumber)
            if ident is None: raise ValueError(f'Alert ID missing: {uri}')
            usable=one(graph,uri,EA.webUsable)
            if usable is not None and (usable.datatype!=XSD.boolean or str(usable) not in ('true','false','1','0')):
                raise ValueError(f'Invalid ea:webUsable boolean: {uri} {usable}')
            def vocabulary(predicate):
                target=one(graph,uri,predicate)
                return {'code':text(graph,target,EA.code),'name':text(graph,target,RDFS.label),
                        'rdf_uri':str(target)} if target is not None else None
            recipients=[self.regions.get(str(r), {'rdf_uri':str(r),'legal_code':None,
                         'source_ids':[], 'names':[], 'connection_status':'undeclared'})
                        for r in sorted(graph.objects(uri,EA.recipientRegion),key=str)]
            row={'id':ident, 'rdf_uri':str(uri), 'body':text(graph,uri,EA.messageContent),
                 'created_at':text(graph,uri,EA.createdAt),
                 'source_created_at':text(graph,uri,EA.sourceCreatedAt),
                 'disaster_type':vocabulary(EA.disasterType), 'emergency_level':vocabulary(EA.emergencyLevel),
                 'map_usable':bool(usable.toPython()) if usable is not None else None,
                 'source_recipient_names':text(graph,uri,EA.sourceRecipientRegionName),
                 'source_recipient_ids':text(graph,uri,EA.sourceRecipientRegionId),
                 'recipient_regions':recipients}
            if ident in rows:
                raise ValueError(f'Duplicate alert ID requires reconciliation: {ident}')
            rows[ident]=row; self.times[ident]=parsed_time(row['created_at'])
            self.search[ident]=key(row['body'])
            self.legal_codes[ident]={r['legal_code'] for r in recipients if r['legal_code']}
        self.by_id=rows
        self.rows=tuple(sorted(rows.values(),key=lambda r:(self.times[r['id']] is not None,
                        self.times[r['id']] or datetime.min.replace(tzinfo=KST),r['id']),reverse=True))
        dates=[t.date() for t in self.times.values() if t]
        self.start=min(dates) if dates else None; self.end=max(dates) if dates else None
        self.observed_months={d.strftime('%Y-%m') for d in dates}
        used_codes=set().union(*self.legal_codes.values()) if rows else set()
        self.available_codes=set().union(*(self.hierarchy.ancestors.get(c,{c}) for c in used_codes)) if used_codes else set()

    @staticmethod
    def _vocabulary(graph,kind):
        return sorted([{'code':text(graph,u,EA.code),'name':text(graph,u,RDFS.label),'rdf_uri':str(u)}
                       for u in graph.subjects(RDF.type,kind)],key=lambda r:r['code'] or '')

    @lru_cache(maxsize=32)
    def select(self, filters):
        needle=key(filters.q)
        def match(row):
            ident=row['id']; dt=self.times[ident]
            if filters.view=='map' and row['map_usable'] is not True: return False
            if needle and needle not in self.search[ident]: return False
            if filters.start_date and (dt is None or dt.date()<filters.start_date): return False
            if filters.end_date and (dt is None or dt.date()>filters.end_date): return False
            if filters.disaster_type and (row['disaster_type'] or {}).get('code')!=filters.disaster_type: return False
            if filters.emergency_level and (row['emergency_level'] or {}).get('code')!=filters.emergency_level: return False
            if filters.region_code and not any(self.hierarchy.within(c,filters.region_code,filters.include_children)
                                               for c in self.legal_codes[ident]): return False
            return True
        return tuple(r for r in self.rows if match(r))

    def metadata(self):
        return {'total':len(self.rows),'map_usable_total':sum(r['map_usable'] is True for r in self.rows),
                'disaster_types':self.types,'emergency_levels':self.levels,
                'regions':[{'code':c,'name':self.hierarchy.names.get(c),'rdf_uri':AREA_URI_PREFIX+c}
                           for c in sorted(self.available_codes)],
                'observed_start':str(self.start) if self.start else None,
                'observed_end':str(self.end) if self.end else None,
                'coverage_complete':False, 'time_policy':TIME_POLICY}
