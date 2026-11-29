"""Offline, reproducible alert-only URI normalization. Never runs in request loading.

Only an exact full-name match with ONE code across the supplied legal-dong
reference (including abolished rows) qualifies. No positional ID/name matching.
"""
import argparse
import csv
import hashlib
import json
import os
import re
import shutil
import tempfile
from collections import Counter, defaultdict
from pathlib import Path

from rdflib import Graph, Namespace, URIRef
from rdflib.namespace import RDF, RDFS

from .config import PROJECT_ROOT, source_paths
from .regions import AREA_URI_PREFIX, CODE_RE

EA = Namespace('https://example.org/emergency-alerts/vocab#')
REFERENCE = PROJECT_ROOT / 'backend/reference/legal-dong.tsv'
REPORT_DIR = PROJECT_ROOT / 'reports/alerts'


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def legal_reference(path=REFERENCE):
    by_name = defaultdict(set)
    with path.open(encoding='utf-8-sig', newline='') as f:
        for row in csv.DictReader(f, delimiter='\t'):
            code = row['법정동코드']
            if not CODE_RE.fullmatch(code):
                raise ValueError(f'Invalid reference legal code: {code}')
            by_name[row['법정동명']].add(code)
    return dict(by_name)


def normalize(path, reference=REFERENCE):
    REPORT_DIR.mkdir(parents=True, exist_ok=True)
    backup = PROJECT_ROOT / 'backups/alert-rdf-originals' / path.name
    backup.parent.mkdir(parents=True, exist_ok=True)
    if not backup.exists():
        shutil.copy2(path, backup)
    # Always regenerate from the immutable original, so reruns remain identical.
    graph = Graph().parse(backup, format='xml')
    names = legal_reference(reference)
    mapping = {}; correspondence = []; unresolved = []
    areas = set(graph.subjects(RDF.type, EA.RecipientRegion))
    for area in sorted(areas, key=str):
        labels = sorted(str(v) for v in graph.objects(area, RDFS.label))
        codes = set().union(*(names.get(name, set()) for name in labels))
        old = str(area)
        row = {'old_uri': old, 'source_ids': sorted(map(str, graph.objects(area, EA.code))),
               'names': labels, 'candidate_codes': sorted(codes)}
        if len(labels) == 1 and len(codes) == 1:
            code = next(iter(codes)); new = AREA_URI_PREFIX + code
            mapping[area] = URIRef(new)
            correspondence.append({**row, 'new_uri': new, 'legal_code': code,
                                   'evidence': 'exact_full_name_unique_across_all_reference_rows'})
        else:
            unresolved.append({**row, 'reason': 'ambiguous_code_or_labels' if codes else 'no_exact_legal_name'})
    # Compare complete RDF sets under the permitted resource relabeling. This
    # proves literals (including language/datatype), classifications and links.
    expected = Graph()
    for s, p, o in graph:
        expected.add((mapping.get(s, s), mapping.get(p, p), mapping.get(o, o)))
    before = {'triples': len(graph), 'messages': len(set(graph.subjects(RDF.type, EA.AlertMessage))),
              'recipient_objects': len(areas), 'recipient_links': len(list(graph.triples((None, EA.recipientRegion, None))))}
    del graph
    content = backup.read_bytes()
    # Resolve namespace prefixes instead of assuming that RDF uses "rdf".
    import xml.etree.ElementTree as ET
    prefixes = {prefix for _, (prefix, ns) in ET.iterparse(backup, events=('start-ns',))
                if ns == str(RDF)}
    qnames = b'|'.join(re.escape((prefix + ':').encode()) for prefix in prefixes if prefix)
    if not qnames:
        raise ValueError('No prefixed RDF namespace found; refusing an unsafe rewrite')
    attr = re.compile(rb'(?P<start>(?:' + qnames + rb')(?:about|resource)\s*=\s*)(?P<quote>[\x22\x27])(?P<uri>[^\x22\x27]*)(?P=quote)')
    byte_map = {str(a).encode():str(b).encode() for a,b in mapping.items() if a != b}
    changes = Counter()
    def rewrite(match):
        old = match['uri']
        if old not in byte_map: return match[0]
        changes[old.decode()] += 1
        return match['start'] + match['quote'] + byte_map[old] + match['quote']
    updated = attr.sub(rewrite, content)
    with tempfile.NamedTemporaryFile(dir=path.parent, suffix='.xml', delete=False) as f:
        f.write(updated); candidate = Path(f.name)
    try:
        actual = Graph().parse(candidate, format='xml')
        if len(actual) != len(expected) or any(t not in actual for t in expected):
            raise ValueError('RDF preservation validation failed; source was NOT replaced')
        declared = set(actual.subjects(RDF.type, EA.RecipientRegion))
        dangling = set(actual.objects(None, EA.recipientRegion)) - declared
        assert not dangling, f'Dangling regions: {dangling}'
        after = {'triples':len(actual), 'messages':len(set(actual.subjects(RDF.type, EA.AlertMessage))),
                 'recipient_objects':len(declared), 'recipient_links':len(list(actual.triples((None, EA.recipientRegion, None)))),
                 'dangling_region_links':len(dangling)}
        previous_hash = digest(path)
        # Protect edits made since our previous run, including by another person.
        report_path = REPORT_DIR/'uri-normalization.json'
        allowed = {digest(backup), hashlib.sha256(updated).hexdigest()}
        if previous_hash not in allowed:
            raise ValueError('Current alert RDF differs from original and reproducible result; refusing overwrite')
        os.replace(candidate, path)
    finally:
        candidate.unlink(missing_ok=True)
    report = {'final_rdf':str(path.relative_to(PROJECT_ROOT)),
              'backup':str(backup.relative_to(PROJECT_ROOT)), 'backup_sha256':digest(backup),
              'final_sha256':digest(path), 'reference_sha256':digest(reference),
              'reference_snapshot_date':None, 'reference_note':'Provided local legal-dong export; no renaming or temporal equivalence assumed.',
              'changed_resources':sum(a != b for a,b in mapping.items()),
              'changed_attributes':sum(changes.values()), 'mapped_regions':len(correspondence),
              'this_run_changed_attributes':0 if previous_hash == digest(path) else sum(changes.values()),
              'unresolved_regions':len(unresolved), 'before':before, 'after':after,
              'rdf_parse_ok':True, 'all_original_triples_preserved_under_uri_mapping':True,
              'rerun_byte_identical':previous_hash == digest(path),
              'mapping':correspondence, 'unresolved':unresolved}
    report_path.write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
    with (REPORT_DIR/'uri-crosswalk.csv').open('w',encoding='utf-8-sig',newline='') as f:
        writer=csv.writer(f); writer.writerow(['old_uri','new_uri','legal_code','source_ids','names','attribute_changes'])
        for row in correspondence:
            writer.writerow([row['old_uri'],row['new_uri'],row['legal_code'],','.join(row['source_ids']), '|'.join(row['names']),changes[row['old_uri']]])
    print(json.dumps({k:v for k,v in report.items() if k not in ('mapping','unresolved')},ensure_ascii=False,indent=2))
    return report


if __name__ == '__main__':
    parser=argparse.ArgumentParser(); parser.add_argument('--rdf',type=Path,default=source_paths()['alerts'])
    parser.add_argument('--reference',type=Path,default=REFERENCE)
    args=parser.parse_args(); normalize(args.rdf,args.reference)
