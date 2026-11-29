"""Source paths. Replacing an RDF file takes effect on the next server start."""

import os
from pathlib import Path


PROJECT_ROOT = Path(__file__).resolve().parents[1]
DATA_ROOT = PROJECT_ROOT.parent
SOURCE_ROOT = PROJECT_ROOT / "data" if (PROJECT_ROOT / "data").is_dir() else DATA_ROOT
ALERT_FILE_NAME = "_EA_B8_B4_EA_B8_89_EC_9E_AC_EB_82_9C_EB_AC_B8_EC_9E_90_RDF_XML.xml"


def source_paths() -> dict[str, Path]:
    return {
        "shelters": Path(os.environ.get("SAFEON_SHELTER_RDF", SOURCE_ROOT / "civil_defense_shelter.rdf.xml")),
        "hospitals": Path(os.environ.get("SAFEON_HOSPITAL_RDF", SOURCE_ROOT / "hospital.rdf__282_29.xml")),
        "alerts": Path(os.environ.get("SAFEON_ALERT_RDF", SOURCE_ROOT / ALERT_FILE_NAME)),
    }
