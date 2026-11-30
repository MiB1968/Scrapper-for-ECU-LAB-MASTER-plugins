"""Data integrity, zero-fabrication placeholder guard, and field-level provenance tracking."""

from __future__ import annotations

import re
from datetime import datetime, timezone
from typing import Any

from automotive_knowledge_scraper.ai_ingestion.normalizer import UnitNormalizer

BANNED_PLACEHOLDER_PATTERNS = [
    re.compile(r"^(n/?a|tbd|todo|unknown|placeholder|dummy|sample|example|lorem ipsum|xxx+|---)$", re.I),
    re.compile(r"\b(todo|fixme|lorem ipsum|placeholder|fabricat(ed|e)|insert .+ here)\b", re.I),
    re.compile(r"^12345(\s*-\s*12345)?$"),
]


class DataIntegrityChecker:
    def __init__(self) -> None:
        self.normalizer = UnitNormalizer()

    def detect_placeholders(self, record: dict[str, Any]) -> list[str]:
        violations: list[str] = []

        def check_str(path: str, val: Any) -> None:
            if not isinstance(val, str):
                return
            trimmed = val.strip()
            if not trimmed:
                return
            for pattern in BANNED_PLACEHOLDER_PATTERNS:
                if pattern.search(trimmed):
                    violations.append(f"{path}: rejected placeholder/fabricated value '{trimmed}'")
                    break

        vehicle = record.get("vehicle") or {}
        for key in ("manufacturer", "model", "engine_code", "engine_displacement", "fuel_type"):
            check_str(f"vehicle.{key}", vehicle.get(key))

        component = record.get("component") or {}
        for key in ("name", "manufacturer", "part_number", "component_type"):
            check_str(f"component.{key}", component.get(key))

        specs = record.get("technical_specifications") or {}
        for key in (
            "operating_voltage",
            "reference_voltage",
            "resistance",
            "signal_voltage",
            "frequency",
            "duty_cycle",
            "waveform_type",
            "measurement_conditions",
        ):
            check_str(f"technical_specifications.{key}", specs.get(key))

        dtc = record.get("dtc_details") or {}
        if isinstance(dtc.get("obd2_code"), str) and dtc["obd2_code"].strip().upper() == "P0000":
            violations.append("dtc_details.obd2_code: rejected placeholder DTC code 'P0000'")

        for idx, pin in enumerate(record.get("pin_configuration") or []):
            if isinstance(pin, dict):
                check_str(f"pin_configuration[{idx}].pin_number", pin.get("pin_number"))
                check_str(f"pin_configuration[{idx}].pin_function", pin.get("pin_function"))

        return violations

    def build_field_provenance(
        self,
        record: dict[str, Any],
        source_url: str | None = None,
        raw_text: str = "",
        document_type: str = "html",
        extraction_method: str = "python_extractor",
    ) -> list[dict[str, Any]]:
        url = source_url or (record.get("source") or {}).get("source_url") or ""
        ts = (record.get("source") or {}).get("extracted_at") or datetime.now(timezone.utc).isoformat()
        entries: list[dict[str, Any]] = []

        def find_excerpt(val: str) -> str | None:
            if not raw_text or len(val) < 2:
                return None
            idx = raw_text.lower().find(val.lower())
            if idx < 0:
                return None
            start = max(0, idx - 60)
            end = min(len(raw_text), idx + len(val) + 80)
            return re.sub(r"\s+", " ", raw_text[start:end]).strip()

        def trace(path: str, val: Any) -> None:
            if val is None or val == "":
                return
            preview = str(val).strip()[:160]
            if not preview:
                return
            entries.append(
                {
                    "field_path": path,
                    "value_preview": preview,
                    "source_url": url,
                    "document_type": document_type,
                    "extraction_method": extraction_method,
                    "raw_excerpt": find_excerpt(preview),
                    "extracted_at": ts,
                }
            )

        for section in ("vehicle", "component", "technical_specifications"):
            obj = record.get(section) or {}
            if isinstance(obj, dict):
                for k, v in obj.items():
                    if k != "normalized_units" and isinstance(v, (str, int, float)):
                        trace(f"{section}.{k}", v)

        return entries

    def completeness_score(self, record: dict[str, Any]) -> float:
        specs = record.get("technical_specifications") or {}
        checks = [
            bool(record.get("record_id")),
            bool((record.get("vehicle") or {}).get("manufacturer") or (record.get("vehicle") or {}).get("model")),
            bool((record.get("component") or {}).get("name")),
            bool((record.get("source") or {}).get("source_url") or (record.get("source") or {}).get("source_name")),
            bool((record.get("source") or {}).get("extracted_at")),
            any(v is not None for k, v in specs.items() if k != "normalized_units"),
            bool(record.get("diagnostic_procedure")),
            bool(record.get("expected_measurements")),
        ]
        return round(sum(checks) / len(checks), 2)

    def enrich(self, record: dict[str, Any], raw_text: str = "") -> dict[str, Any]:
        specs = record.setdefault("technical_specifications", {})
        specs["normalized_units"] = self.normalizer.normalize_specs(specs)
        dq = record.setdefault("data_quality", {})
        dq["completeness"] = self.completeness_score(record)
        if not record.get("field_provenance"):
            record["field_provenance"] = self.build_field_provenance(record, raw_text=raw_text)
        return record
