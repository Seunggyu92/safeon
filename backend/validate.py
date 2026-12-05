"""Validate the current JSON-LD sources and write a reproducible report."""

import json
from pathlib import Path

from .rdf_store import load_store


def main() -> None:
    store = load_store()
    report = store.validation
    destination = Path(__file__).with_name("validation-report.json")
    destination.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"report": str(destination), "triples": report["triples"],
                      "counts": report["counts"], "issue_examples": report["issues"][:5]},
                     ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
