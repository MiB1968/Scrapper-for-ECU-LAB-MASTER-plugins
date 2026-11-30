"""JSON Schema Draft 2020-12 strict validator for all seven automotive record domains."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from jsonschema import Draft202012Validator

SCHEMA_FILES = {
    "vehicle_identification": "vehicle.schema.json",
    "ecu_pinout": "ecu_pinout.schema.json",
    "sensor_specification": "sensor.schema.json",
    "oscilloscope_waveform": "waveform.schema.json",
    "component_specification": "component.schema.json",
    "dtc_record": "dtc.schema.json",
    "diagnostic_procedure": "diagnostic_procedure.schema.json",
}


class SchemaValidator:
    def __init__(self, schemas_dir: Path) -> None:
        self._validators: dict[str, Draft202012Validator] = {}
        for rtype, fname in SCHEMA_FILES.items():
            path = schemas_dir / fname
            if path.exists():
                schema = json.loads(path.read_text(encoding="utf-8"))
                Draft202012Validator.check_schema(schema)
                self._validators[rtype] = Draft202012Validator(schema)

    def validate(self, record: dict[str, Any]) -> list[str]:
        rtype = record.get("record_type")
        if rtype not in self._validators:
            return [f"Unsupported record_type: {rtype!r}"]
        validator = self._validators[rtype]
        return [
            f"{'/' + '/'.join(str(p) for p in err.path) if err.path else '/'}: {err.message}"
            for err in sorted(validator.iter_errors(record), key=lambda e: list(e.path))
        ]
