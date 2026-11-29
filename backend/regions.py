"""Legal-dong region hierarchy, using the existing frontend region catalog."""

import json
import re
from pathlib import Path

from .config import PROJECT_ROOT


AREA_URI_PREFIX = "https://example.org/safeon/area/"
CODE_RE = re.compile(r"^[0-9]{10}$")


def load_region_names(path: Path | None = None) -> dict[str, str]:
    source = path or PROJECT_ROOT / "assets" / "catalog.js"
    text = source.read_text(encoding="utf-8").strip()
    prefix = "window.SAFEON_CATALOG="
    if not text.startswith(prefix):
        raise ValueError(f"Unexpected region catalog format: {source}")
    return json.loads(text[len(prefix):].removesuffix(";"))["regions"]


def area_code(uri: str | None) -> str | None:
    if not uri or not uri.startswith(AREA_URI_PREFIX):
        return None
    code = uri[len(AREA_URI_PREFIX):]
    return code if CODE_RE.fullmatch(code) else None


def region_level(code: str) -> str:
    if code[2:] == "00000000":
        return "province"
    if code[5:] == "00000":
        return "district"
    return "neighborhood"


def within_region(facility_code: str | None, selected: str, include_children: bool,
                  names: dict[str, str]) -> bool:
    if not facility_code:
        return False
    if facility_code == selected:
        return True
    if not include_children:
        return False
    level = region_level(selected)
    if level == "province":
        return facility_code[:2] == selected[:2]
    if level == "neighborhood":
        return False
    if facility_code[:5] == selected[:5]:
        return True
    # Some catalog cities contain separately coded district children, e.g.
    # Cheongju 4311000000 -> Sangdang-gu 4311100000. The catalog supplies
    # their confirmed full-name parent relationship; a numeric prefix alone
    # would miss them.
    parent_name = names.get(selected)
    child_name = names.get(facility_code[:5] + "00000")
    return bool(parent_name and child_name and child_name.startswith(parent_name + " "))
