"""Independent original-XML oracle versus a RUNNING HTTP server, no graph reload.

Run once before restarting the server, then with --after-restart. The original
source supplies expectations; counts in the project README are never assumed.
"""
import argparse
from collections import Counter, defaultdict
import csv
from datetime import datetime, timedelta, timezone
import hashlib
import json
from pathlib import Path
import unicodedata
import xml.etree.ElementTree as ET

import httpx
from .config import PROJECT_ROOT, source_paths

R='{http://www.w3.org/1999/02/22-rdf-syntax-ns#}'
E='{https://example.org/emergency-alerts/vocab#}'
L='{http://www.w3.org/2000/01/rdf-schema#}'
OUT=PROJECT_ROOT/'reports/alerts'
KST=timezone(timedelta(hours=9))


def normalized(value):
    return ''.join(unicodedata.normalize('NFKC',value or '').casefold().split())


def scan(path):
    context=ET.iterparse(path,events=('start','end')); _,root=next(context); depth=1
    for event,node in context:
        if event=='start': depth+=1; continue
        if depth==2:
            yield node
            root.clear()
        depth-=1


def original_oracle():
    report=json.loads((OUT/'uri-normalization.json').read_text(encoding='utf-8'))
    mapping={r['old_uri']:r for r in report['mapping']}
    names=defaultdict(set)
    with (PROJECT_ROOT/'backend/reference/legal-dong.tsv').open(encoding='utf-8',newline='') as f:
        for row in csv.DictReader(f,delimiter='\t'): names[row['법정동명']].add(row['법정동코드'])
    rows=[]; type_names={}; region_names={}; type_counts=Counter()
    for node in scan(PROJECT_ROOT/report['backup']):
        typ=node.find(R+'type'); typ=typ.get(R+'resource') if typ is not None else ''
        type_counts[typ]+=1
        uri=node.get(R+'about')
        if typ.endswith('DisasterType'):
            type_names[node.findtext(E+'code')]=node.findtext(L+'label')
        if typ.endswith('RecipientRegion'): region_names[uri]=node.findtext(L+'label')
        if not typ.endswith('AlertMessage'): continue
        recipients=[n.get(R+'resource') for n in node.findall(E+'recipientRegion')]
        codes={mapping[r]['legal_code'] for r in recipients if r in mapping}
        rollups=set(codes)
        for r in recipients:
            if r not in mapping: continue
            parts=mapping[r]['names'][0].split()
            for i in range(1,len(parts)):
                candidates=names.get(' '.join(parts[:i]),set())
                if len(candidates)==1: rollups.update(candidates)
        raw=node.findtext(E+'createdAt'); dt=datetime.fromisoformat(raw.replace('Z','+00:00')) if raw else None
        if dt and dt.tzinfo: dt=dt.astimezone(KST)
        unlinked=sum(r not in mapping for r in recipients)
        row={'id':node.findtext(E+'serialNumber'),'body':node.findtext(E+'messageContent'),
             'created_at':raw,'day':dt.date().isoformat() if dt else None,
             'month':dt.strftime('%Y-%m') if dt else None,'usable':node.findtext(E+'webUsable') in ('true','1'),
             'type':node.find(E+'disasterType').get(R+'resource').rsplit('/',1)[-1],
             'level':node.find(E+'emergencyLevel').get(R+'resource').rsplit('/',1)[-1],
             'recipients':recipients,'codes':codes,'rollups':rollups,'unlinked':unlinked}
        rows.append(row)
    return rows,mapping,type_names,region_names,type_counts


def filtered(rows,params):
    result=[]
    for r in rows:
        if params.get('view')=='map' and not r['usable']: continue
        if params.get('q') and normalized(params['q']) not in normalized(r['body']): continue
        if params.get('region_code'):
            codes=r['codes'] if params.get('include_children')=='false' else r['rollups']
            if params['region_code'] not in codes: continue
        if params.get('start_date') and (not r['day'] or r['day']<params['start_date']): continue
        if params.get('end_date') and (not r['day'] or r['day']>params['end_date']): continue
        if params.get('disaster_type') and r['type']!=params['disaster_type']: continue
        if params.get('emergency_level') and r['level']!=params['emergency_level']: continue
        result.append(r)
    return result


def signature(value):
    return hashlib.sha256(json.dumps(value,ensure_ascii=False,sort_keys=True).encode()).hexdigest()


def main():
    parser=argparse.ArgumentParser(); parser.add_argument('--base-url',default='http://127.0.0.1:8001')
    parser.add_argument('--after-restart',action='store_true'); args=parser.parse_args()
    OUT.mkdir(parents=True,exist_ok=True)
    rows,mapping,type_names,region_names,type_counts=original_oracle()
    by_id={r['id']:r for r in rows}; assert len(rows)==len(by_id)
    earliest=min(r['day'] for r in rows if r['day'])
    unresolved=next(r for r in rows if r['unlinked'])
    multiple=max(rows,key=lambda r:len(r['recipients']))
    cases=[{}, {'view':'map'}, {'region_code':'4311000000'},
        {'region_code':'4311000000','include_children':'false'},
        {'region_code':'4311000000','view':'map','start_date':'2024-07-01','end_date':'2024-07-31','disaster_type':'3','emergency_level':'4372'},
        {'q':'호우','region_code':'1100000000','start_date':'2024-01-01','end_date':'2024-12-31'},
        {'start_date':earliest,'end_date':earliest},
        {'q':unresolved['body']}, {'start_date':'2100-01-01'},
        {'q':'존재하지않는검색조건123xyz','view':'map'}]
    results=[]; snapshots=[]
    with httpx.Client(base_url=args.base_url,timeout=60) as client:
        def get(path,params=None,status=200):
            response=client.get(path,params=params)
            assert response.status_code==status,(path,response.status_code,response.text[:300])
            return response.json()
        meta=get('/api/alerts/metadata')
        assert meta['total']==len(rows)
        assert meta['map_usable_total']==sum(r['usable'] for r in rows)
        for params in cases:
            expected=filtered(rows,params); expected_ids={r['id'] for r in expected}
            listing=get('/api/alerts',{**params,'limit':200})
            stats=get('/api/statistics/alerts',params)
            assert listing['total']==stats['total']==len(expected_ids),(params,len(expected_ids),listing['total'],stats['total'])
            assert {r['id'] for r in listing['items']} <= expected_ids
            assert len(listing['items'])==len({r['id'] for r in listing['items']})
            assert stats['unlinked_message_count']==sum(bool(r['unlinked']) or not r['recipients'] for r in expected)
            assert stats['unlinked_recipient_entry_count']==sum(r['unlinked'] for r in expected)
            month_counts=Counter(r['month'] for r in expected)
            for bucket in stats['monthly']:
                assert bucket['count']==month_counts[bucket['month']]
            type_counts_expected=Counter(r['type'] for r in expected)
            assert {b['code']:b['count'] for b in stats['by_disaster_type']}==dict(type_counts_expected)
            region_counts=Counter()
            for r in expected: region_counts.update(r['rollups'])
            for bucket in stats['by_region']:
                assert bucket['count']==region_counts[bucket['code']],(params,bucket)
            for row in listing['items'][:3]:
                assert row==get('/api/alerts/'+row['id'])
                original=by_id[row['id']]
                assert row['body']==original['body'] and row['created_at']==original['created_at']
            results.append({'params':params,'expected_unique_messages':len(expected_ids),
                            'list_total':listing['total'],'statistics_total':stats['total'],
                            'unlinked_messages':stats['unlinked_message_count'], 'passed':True})
            snapshots.append({'params':params,'list':listing,'stats':stats})
        for source in (multiple,unresolved):
            detail=get('/api/alerts/'+source['id'])
            expected_uris={mapping[r]['new_uri'] if r in mapping else r for r in source['recipients']}
            assert {r['rdf_uri'] for r in detail['recipient_regions']}==expected_uris
            assert len(detail['recipient_regions'])==len(source['recipients'])
            assert detail['body']==source['body']
        assert unresolved['id'] in {r['id'] for r in get('/api/alerts',{'q':unresolved['body'],'limit':200})['items']}
        # Verify stable ascending ordering and nonoverlapping pagination.
        page1=get('/api/alerts',{'limit':17,'sort':'created_asc'})
        page2=get('/api/alerts',{'limit':17,'offset':17,'sort':'created_asc'})
        ordered=sorted(rows,key=lambda r:(r['created_at'],r['id']))
        assert [r['id'] for r in page1['items']+page2['items']]==[r['id'] for r in ordered[:34]]
        for params in ({'start_date':'2024-07-31','end_date':'2024-07-01'}, {'region_code':'123'}, {'limit':0}, {'view':'false'}):
            get('/api/alerts',params,status=422)
        get('/api/alerts/no-such-message',status=404)
        facility_counts={}; shared=set()
        for kind,endpoint,typ in [('hospitals','hospitals','MedicalOrganization'),('shelters','shelters','Place')]:
            count=0; actual_types=Counter()
            for node in scan(source_paths()[kind]):
                types=[n.get(R+'resource') for n in node.findall(R+'type')]
                if node.tag != R+'Description' and node.tag.startswith('{'):
                    ns,local=node.tag[1:].split('}',1)
                    types.append(ns+local)
                actual_types.update(types)
                # Both supplied facility readers use these domain classes.
                if any(t.rsplit('/',1)[-1].rsplit('#',1)[-1]==typ for t in types): count+=1
                uri=node.get(R+'about','')
                if uri.startswith('https://example.org/safeon/area/'): shared.add(uri)
            listed=get('/api/'+endpoint,{'limit':1})
            assert listed['total']==count,(kind,count,listed['total'],actual_types)
            item=listed['items'][0]; assert item==get('/api/'+endpoint+'/'+item['id'])
            origin={'lat':item['latitude'],'lon':item['longitude']}
            nearest=get('/api/'+endpoint,{**origin,'radius_m':1,'sort':'distance','limit':200})
            assert any(r['id']==item['id'] and r['distance_m']==0 for r in nearest['items'])
            facility_counts[kind]=count
        common=shared & {r['new_uri'] for r in mapping.values()}
        assert common
        health=get('/api/health')
        snapshots.append({'health':health,'facilities':facility_counts})
        sample=get('/api/alerts',{'region_code':'4311000000','view':'map','limit':1})
        (OUT/'api-examples.json').write_text(json.dumps({'request':'GET /api/alerts?region_code=4311000000&view=map&limit=1','response':sample,'detail_request':'GET /api/alerts/'+sample['items'][0]['id'],
            'detail_response':get('/api/alerts/'+sample['items'][0]['id']), 'statistics_request':'GET /api/statistics/alerts?region_code=4311000000&view=map',
            'statistics_response':get('/api/statistics/alerts',{'region_code':'4311000000','view':'map'})},ensure_ascii=False,indent=2),encoding='utf-8')
    report={'expected_from_original_xml':True,'cases':results,'unique_messages':len(rows),
            'map_usable_messages':sum(r['usable'] for r in rows),
            'recipient_links':sum(len(r['recipients']) for r in rows),
            'maximum_recipient_example':{'id':multiple['id'],'recipients':len(multiple['recipients'])},
            'shared_facility_alert_area_uris':len(common),'shared_uri_examples':sorted(common)[:10],
            'facility_counts':facility_counts,'snapshot_sha256':signature(snapshots),
            'restart_consistent':False,'timezone_source_confirmation':'not established; explicit project KST policy tested',
            'unit_test_command':'python -m backend.test_alerts'}
    before=OUT/'live-before-restart.json'
    if args.after_restart:
        first=json.loads(before.read_text(encoding='utf-8'))
        assert first['snapshot_sha256']==report['snapshot_sha256'],'API changed after actual process restart'
        report['restart_consistent']=True
    output=OUT/('live-after-restart.json' if args.after_restart else 'live-before-restart.json')
    output.write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps(report,ensure_ascii=False,indent=2))


if __name__=='__main__': main()
