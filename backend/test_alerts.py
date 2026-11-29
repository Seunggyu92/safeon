"""Small adversarial fixtures; real-data HTTP checks live in verify_alerts.py."""
import unittest
from datetime import date
from rdflib import Graph, Literal, URIRef
from rdflib.namespace import RDF, RDFS, XSD
from fastapi import FastAPI
from fastapi.testclient import TestClient

from .alerts import AlertIndex, AreaHierarchy, AlertFilter, EA, KST, parsed_time
from .alert_statistics import statistics
from .api.alerts import router
from .api.statistics import router as statistics_router

P='1100000000'; A='1111000000'; B='1111010100'; C='1111010200'
PREFIX='https://example.org/safeon/area/'


class AlertTests(unittest.TestCase):
    def setUp(self):
        graph=Graph()
        self.hierarchy=AreaHierarchy({'서울특별시':{P}, '서울특별시 종로구':{A},
            '서울특별시 종로구 청운동':{B}, '서울특별시 종로구 신교동':{C}})
        for code in (P,A,B,C):
            uri=URIRef(PREFIX+code)
            graph.add((uri,RDF.type,EA.RecipientRegion)); graph.add((uri,RDFS.label,Literal(code)))
        unknown=URIRef('urn:unverified:12')
        graph.add((unknown,RDF.type,EA.RecipientRegion))
        graph.add((unknown,EA.code,Literal('12')))
        for ident,stamp,usable,targets in [
            ('one','2024-01-31T23:59:59',True,[B,C]),
            ('two','2024-02-01T00:00:00',False,[B]),
            ('unknown','2024-03-01T00:00:00',True,[unknown]),
            ('aware','2024-01-31T15:00:00Z',True,[C]),
        ]:
            uri=URIRef('urn:message:'+ident)
            graph.add((uri,RDF.type,EA.AlertMessage)); graph.add((uri,EA.serialNumber,Literal(ident)))
            graph.add((uri,EA.createdAt,Literal(stamp,datatype=XSD.dateTime)))
            graph.add((uri,EA.messageContent,Literal('원문\r\n줄바꿈 '+ident,lang='ko')))
            graph.add((uri,EA.webUsable,Literal(usable)))
            for target in targets:
                graph.add((uri,EA.recipientRegion,target if isinstance(target,URIRef) else URIRef(PREFIX+target)))
        self.graph=graph; self.index=AlertIndex(graph,self.hierarchy)

    def test_unique_parent_and_multiple_recipients(self):
        f=AlertFilter(region_code=A,end_date=date(2024,1,31))
        self.assertEqual([r['id'] for r in self.index.select(f)],['one'])
        s=statistics(self.index,f)
        counts={r['code']:r['count'] for r in s['by_region']}
        self.assertEqual((counts[A],counts[B],counts[C]),(1,1,1))
        self.assertEqual(len(self.index.by_id['one']['recipient_regions']),2)
        self.assertEqual(statistics(self.index,AlertFilter(region_code=A,include_children=False))['total'],0)

    def test_usable_boolean_and_unlinked(self):
        self.assertEqual(len(self.index.select(AlertFilter(view='map'))),3)
        s=statistics(self.index,AlertFilter())
        self.assertEqual((s['unlinked_message_count'],s['unlinked_recipient_entry_count']),(1,1))
        self.assertIn('unknown',{r['id'] for r in self.index.select(AlertFilter())})

    def test_korean_boundary_and_aware_conversion(self):
        jan=self.index.select(AlertFilter(start_date=date(2024,1,31),end_date=date(2024,1,31)))
        feb=self.index.select(AlertFilter(start_date=date(2024,2,1),end_date=date(2024,2,1)))
        self.assertEqual({r['id'] for r in jan},{'one'})
        self.assertEqual({r['id'] for r in feb},{'two','aware'})
        self.assertEqual(parsed_time('2024-01-31T15:00:00Z').date(),date(2024,2,1))

    def test_zero_month_vs_absent_source_month(self):
        s=statistics(self.index,AlertFilter(q='no match'))
        self.assertEqual([m['count'] for m in s['monthly']],[0,0,0])
        self.index.observed_months.remove('2024-02')
        self.assertIsNone(statistics(self.index,AlertFilter())['monthly'][1]['count'])
        self.assertEqual(statistics(self.index,AlertFilter(start_date=date(2025,1,1)))['monthly'],[])

    def test_no_prefix_hierarchy_inference(self):
        self.assertFalse(self.hierarchy.within('1111099999',A))

    def test_literal_preserved_and_missing_values(self):
        self.assertEqual(self.index.by_id['one']['body'],'원문\r\n줄바꿈 one')
        self.assertIsNone(self.index.by_id['one']['emergency_level'])
        self.assertIsNone(self.index.by_id['one']['source_recipient_names'])

    def test_invalid_boolean_and_duplicate_id_fail(self):
        uri=URIRef('urn:message:one')
        self.graph.set((uri,EA.webUsable,Literal('false',datatype=XSD.string)))
        with self.assertRaises(ValueError): AlertIndex(self.graph,self.hierarchy)
        self.graph.set((uri,EA.webUsable,Literal(True)))
        duplicate=URIRef('urn:duplicate')
        self.graph.add((duplicate,RDF.type,EA.AlertMessage)); self.graph.add((duplicate,EA.serialNumber,Literal('one')))
        with self.assertRaises(ValueError): AlertIndex(self.graph,self.hierarchy)

    def test_http_validation_sort_pagination_and_detail(self):
        app=FastAPI(); app.state.alert_index=self.index
        app.include_router(router); app.include_router(statistics_router)
        with TestClient(app) as client:
            for params in ({'region_code':'12'},{'view':'drill'}, {'offset':-1}, {'limit':201},
                           {'start_date':'2024-03-01','end_date':'2024-01-01'}, {'end_date':'bad'}):
                self.assertEqual(client.get('/api/alerts',params=params).status_code,422,params)
            self.assertEqual(client.get('/api/alerts/absent').status_code,404)
            rows=client.get('/api/alerts',params={'limit':1,'offset':1,'sort':'created_asc'}).json()
            self.assertEqual(rows['total'],4); self.assertEqual(rows['items'][0]['id'],'aware')
            for view in ('all','map'):
                params={'view':view,'region_code':A,'start_date':'2024-01-01','end_date':'2024-02-01'}
                listed=client.get('/api/alerts',params=params).json()
                stats=client.get('/api/statistics/alerts',params=params).json()
                self.assertEqual(listed['total'],stats['total'])
                for row in listed['items']:
                    self.assertEqual(row,client.get('/api/alerts/'+row['id']).json())


if __name__=='__main__': unittest.main()
