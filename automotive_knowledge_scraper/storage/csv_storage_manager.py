"""Organized Brand / Manufacturer / Model / Year CSV Storage Manager."""

from __future__ import annotations

import csv
import re
from pathlib import Path
from typing import Any

BRAND_TO_MANUFACTURER: dict[str, str] = {
    "toyota": "Toyota_Motor_Corporation",
    "lexus": "Toyota_Motor_Corporation",
    "honda": "Honda_Motor_Co",
    "acura": "Honda_Motor_Co",
    "ford": "Ford_Motor_Company",
    "lincoln": "Ford_Motor_Company",
    "chevrolet": "General_Motors",
    "gmc": "General_Motors",
    "nissan": "Nissan_Motor_Co",
    "infiniti": "Nissan_Motor_Co",
    "hyundai": "Hyundai_Motor_Group",
    "kia": "Hyundai_Motor_Group",
    "volkswagen": "Volkswagen_Group",
    "audi": "Volkswagen_Group",
    "bmw": "BMW_Group",
    "mercedes-benz": "Mercedes-Benz_Group",
}

CATEGORY_FILENAMES: dict[str, str] = {
    "vehicle_identification": "vehicle_identification.csv",
    "ecu_pinout": "ecu_pinout.csv",
    "sensor_specification": "sensor_specification.csv",
    "oscilloscope_waveform": "oscilloscope_waveform.csv",
    "component_specification": "component_specification.csv",
    "dtc_record": "dtc_record.csv",
    "diagnostic_procedure": "diagnostic_procedure.csv",
}


def sanitize_segment(raw: str | None, fallback: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9._-]+", "_", (raw or "").strip()).strip("_.")
    if not cleaned or cleaned in (".", ".."):
        return fallback
    return cleaned[:64]


def neutralize_csv_formula(value: Any) -> str:
    if value is None:
        return ""
    text = str(value)
    if text and text[0] in ("=", "+", "-", "@", "\t", "\r"):
        return f"'{text}"
    return text


class CsvStorageManager:
    def __init__(self, root_dir: Path) -> None:
        self.root_dir = root_dir.resolve()
        self.root_dir.mkdir(parents=True, exist_ok=True)

    def resolve_confined(self, relative_path: str) -> Path:
        candidate = (self.root_dir / relative_path).resolve()
        if self.root_dir not in candidate.parents and candidate != self.root_dir:
            raise ValueError("Path escapes confined CSV database root.")
        return candidate

    def export_records(self, records: list[dict[str, Any]]) -> dict[str, Any]:
        buckets: dict[tuple[str, str, str, str], dict[str, list[dict[str, Any]]]] = {}
        global_rows: list[dict[str, str]] = []

        for rec in records:
            vehicle = rec.get("vehicle") or {}
            brand = sanitize_segment(vehicle.get("manufacturer"), "Generic_Multi_OEM")
            manufacturer = BRAND_TO_MANUFACTURER.get(
                (vehicle.get("manufacturer") or "").strip().lower(), brand
            )
            model = sanitize_segment(vehicle.get("model"), "General_Platform")
            ys = vehicle.get("year_start")
            ye = vehicle.get("year_end")
            if ys and ye and ys != ye:
                year_label = f"{ys}-{ye}"
            elif ys:
                year_label = str(ys)
            else:
                year_label = "All_Years"

            record_type = str(rec.get("record_type") or "component_specification")
            key = (brand, manufacturer, model, year_label)
            buckets.setdefault(key, {}).setdefault(record_type, []).append(rec)

        total_files = 0
        for (brand, manufacturer, model, year_label), cat_map in buckets.items():
            folder = self.resolve_confined(f"{brand}/{manufacturer}/{model}/{year_label}")
            folder.mkdir(parents=True, exist_ok=True)
            folder_master_rows: list[dict[str, str]] = []

            for record_type, cat_records in cat_map.items():
                filename = CATEGORY_FILENAMES.get(record_type, f"{sanitize_segment(record_type, 'misc')}.csv")
                csv_path = folder / filename
                rows = [self._flatten_record(r) for r in cat_records]
                self._write_csv(csv_path, rows)
                total_files += 1

                rel = csv_path.relative_to(self.root_dir).as_posix()
                for r in cat_records:
                    index_row = {
                        "record_id": neutralize_csv_formula(r.get("record_id")),
                        "record_type": neutralize_csv_formula(record_type),
                        "brand": neutralize_csv_formula(brand),
                        "manufacturer": neutralize_csv_formula(manufacturer),
                        "model": neutralize_csv_formula(model),
                        "year": neutralize_csv_formula(year_label),
                        "engine_code": neutralize_csv_formula((r.get("vehicle") or {}).get("engine_code")),
                        "component_name": neutralize_csv_formula((r.get("component") or {}).get("name")),
                        "source_tier": neutralize_csv_formula((r.get("source") or {}).get("source_tier")),
                        "verification_status": neutralize_csv_formula(
                            (r.get("data_quality") or {}).get("verification_status")
                        ),
                        "source_url": neutralize_csv_formula((r.get("source") or {}).get("source_url")),
                        "csv_file": neutralize_csv_formula(rel),
                    }
                    folder_master_rows.append(index_row)
                    global_rows.append(index_row)

            self._write_csv(folder / "master_index.csv", folder_master_rows)
            total_files += 1

        self._write_csv(self.root_dir / "global_master_index.csv", global_rows)
        total_files += 1
        return {"total_csv_files": total_files, "total_records": len(records), "root": str(self.root_dir)}

    @staticmethod
    def _flatten_record(rec: dict[str, Any]) -> dict[str, str]:
        v = rec.get("vehicle") or {}
        c = rec.get("component") or {}
        s = rec.get("technical_specifications") or {}
        src = rec.get("source") or {}
        dq = rec.get("data_quality") or {}
        return {
            "record_id": neutralize_csv_formula(rec.get("record_id")),
            "record_type": neutralize_csv_formula(rec.get("record_type")),
            "manufacturer": neutralize_csv_formula(v.get("manufacturer")),
            "model": neutralize_csv_formula(v.get("model")),
            "year_start": neutralize_csv_formula(v.get("year_start")),
            "year_end": neutralize_csv_formula(v.get("year_end")),
            "engine_code": neutralize_csv_formula(v.get("engine_code")),
            "component_name": neutralize_csv_formula(c.get("name")),
            "part_number": neutralize_csv_formula(c.get("part_number")),
            "operating_voltage": neutralize_csv_formula(s.get("operating_voltage")),
            "reference_voltage": neutralize_csv_formula(s.get("reference_voltage")),
            "resistance": neutralize_csv_formula(s.get("resistance")),
            "signal_voltage": neutralize_csv_formula(s.get("signal_voltage")),
            "frequency": neutralize_csv_formula(s.get("frequency")),
            "duty_cycle": neutralize_csv_formula(s.get("duty_cycle")),
            "waveform_type": neutralize_csv_formula(s.get("waveform_type")),
            "source_tier": neutralize_csv_formula(src.get("source_tier")),
            "verification_status": neutralize_csv_formula(dq.get("verification_status")),
            "source_url": neutralize_csv_formula(src.get("source_url")),
            "extracted_at": neutralize_csv_formula(src.get("extracted_at")),
        }

    @staticmethod
    def _write_csv(path: Path, rows: list[dict[str, str]]) -> None:
        if not rows:
            path.write_text("", encoding="utf-8")
            return
        headers = list(rows[0].keys())
        with path.open("w", encoding="utf-8", newline="") as handle:
            writer = csv.DictWriter(handle, fieldnames=headers, quoting=csv.QUOTE_MINIMAL)
            writer.writeheader()
            writer.writerows(rows)
