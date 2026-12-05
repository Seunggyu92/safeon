"""Current JSON-LD sources. File changes take effect on the next server start."""

import os
from pathlib import Path


PROJECT_ROOT = Path(__file__).resolve().parents[1]
DATA_ROOT = PROJECT_ROOT.parent
SOURCE_ROOT = PROJECT_ROOT / "data"
ALERT_FILE_NAME = "긴급재난문자_정제완료.jsonld"
SOURCE_NAMES = {
    "shelters": "civil_defense_shelter_csv.jsonld",
    "hospitals": "hospital_flat.jsonld",
    "alerts": ALERT_FILE_NAME,
}


def source_paths() -> dict[str, Path]:
    paths = {}
    for kind, name in SOURCE_NAMES.items():
        prefix = {"shelters": "SHELTER", "hospitals": "HOSPITAL", "alerts": "ALERT"}[kind]
        default = SOURCE_ROOT / name
        if not default.is_file():
            default = DATA_ROOT / name
        paths[kind] = Path(os.environ.get(f"SAFEON_{prefix}_JSONLD") or default)
    return paths
