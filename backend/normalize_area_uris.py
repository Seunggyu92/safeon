"""Back up RDF/XML and normalize only regions with a verified 10-digit legal code.

Alert recipient IDs are source-specific (1-5 digits), not legal-dong codes.
They are deliberately left alone until a verified crosswalk is supplied.
"""

import hashlib
import json
import os
import re
import shutil
import tempfile
from collections import Counter
from pathlib import Path
from xml.etree import ElementTree as ET

from rdflib import Graph

from .config import DATA_ROOT, PROJECT_ROOT, source_paths
from .regions import AREA_URI_PREFIX, CODE_RE


RDF = "{http://www.w3.org/1999/02/22-rdf-syntax-ns#}"
KOAD = "{http://vocab.datahub.kr/def/administrative-division/}"
EA = "{https://example.org/emergency-alerts/vocab#}"
ATTR = re.compile(rb'(?P<prefix>rdf:(?:about|resource)\s*=\s*")(?P<uri>[^\"]+)(?P<suffix>\")')


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def inspect_xml(path: Path) -> tuple[dict[str, str], dict]:
    replacements = {}
    declared = set()
    referenced = Counter()
    source_region_codes = Counter()
    context = ET.iterparse(path, events=("start", "end"))
    _, root = next(context)
    depth = 1
    for event, element in context:
        if event == "start":
            depth += 1
            ref = element.attrib.get(RDF + "resource")
            if ref and ("/safeon/area/" in ref or "/emergency-alerts/id/region/" in ref):
                referenced[ref] += 1
        else:
            if depth == 2:
                uri = element.attrib.get(RDF + "about", "")
                if "/safeon/area/" in uri:
                    declared.add(uri)
                    code_node = element.find(KOAD + "divisionCode")
                    code = code_node.text if code_node is not None else None
                    if code and CODE_RE.fullmatch(code):
                        canonical = AREA_URI_PREFIX + code
                        if uri != canonical:
                            if uri in replacements and replacements[uri] != canonical:
                                raise ValueError(f"Conflicting legal codes for {uri}")
                            replacements[uri] = canonical
                elif "/emergency-alerts/id/region/" in uri:
                    declared.add(uri)
                    code_node = element.find(EA + "code")
                    code = code_node.text if code_node is not None else ""
                    source_region_codes[len(code)] += 1
                    if CODE_RE.fullmatch(code):
                        canonical = AREA_URI_PREFIX + code
                        if uri != canonical:
                            replacements[uri] = canonical
                root.clear()
            depth -= 1
    missing = sorted(set(referenced) - declared)
    return replacements, {
        "declared_regions": len(declared), "region_references": sum(referenced.values()),
        "dangling_region_references": missing[:30], "dangling_region_reference_count": len(missing),
        "source_region_code_lengths": dict(source_region_codes),
    }


def main() -> None:
    paths = source_paths()
    backup_dir = Path(os.environ.get("SAFEON_RDF_BACKUP_DIR", DATA_ROOT / "rdf-originals-20261129"))
    backup_dir.mkdir(parents=True, exist_ok=True)
    report = {"backup_dir": os.path.relpath(backup_dir, PROJECT_ROOT), "files": {}}
    for kind, path in paths.items():
        path = path.resolve()
        replacements, before = inspect_xml(path)
        backup = backup_dir / path.name
        if not backup.exists():
            shutil.copy2(path, backup)
        elif not replacements and sha256(backup) != sha256(path):
            raise ValueError(f"Existing backup differs from source; refusing to replace it: {backup}")
        original_hash = sha256(backup)
        changed_attributes = 0
        if replacements:
            content = path.read_bytes()
            byte_map = {old.encode("utf-8"): new.encode("utf-8") for old, new in replacements.items()}

            def replace(match):
                nonlocal changed_attributes
                uri = match.group("uri")
                if uri in byte_map:
                    changed_attributes += 1
                    return match.group("prefix") + byte_map[uri] + match.group("suffix")
                return match.group(0)

            updated = ATTR.sub(replace, content)
            if changed_attributes:
                with tempfile.NamedTemporaryFile(dir=path.parent, prefix="safeon-area-", suffix=".xml", delete=False) as temp:
                    temp.write(updated)
                    temp_path = Path(temp.name)
                try:
                    ET.parse(temp_path)
                    os.replace(temp_path, path)
                finally:
                    temp_path.unlink(missing_ok=True)
        _, after = inspect_xml(path)
        graph = Graph()
        graph.parse(path, format="xml")
        if after["dangling_region_reference_count"]:
            raise ValueError(f"Dangling region references after rewrite: {path}")
        report["files"][kind] = {
            "path": os.path.relpath(path, PROJECT_ROOT),
            "backup": os.path.relpath(backup, PROJECT_ROOT), "backup_sha256": original_hash,
            "current_sha256": sha256(path), "uri_replacements": len(replacements),
            "attribute_replacements": changed_attributes, "before": before, "after": after,
            "rdf_parse_ok": True, "rdf_triples": len(graph),
        }
        del graph
    output = Path(__file__).with_name("area-uri-report.json")
    output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
