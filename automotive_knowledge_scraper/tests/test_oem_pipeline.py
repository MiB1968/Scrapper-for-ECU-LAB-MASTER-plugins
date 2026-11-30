"""Automated verification suite for OEM Registry, placeholder guard, field provenance, and CSV export."""

from __future__ import annotations

import json
from pathlib import Path

from automotive_knowledge_scraper.config.oem_registry import OemRegistry
from automotive_knowledge_scraper.storage.csv_storage_manager import CsvStorageManager
from automotive_knowledge_scraper.validators.data_integrity import DataIntegrityChecker


def test_oem_registry_allowlist_and_prefix() -> None:
    registry_path = Path(__file__).resolve().parent.parent / "config" / "source_registry.json"
    entries = json.loads(registry_path.read_text(encoding="utf-8"))
    registry = OemRegistry(entries)

    assert registry.match_url("https://charm.li/Toyota/2018/Corolla/").allowed is True
    assert registry.match_url("https://www.picoauto.com/library/automotive-guided-tests/ckp").allowed is True
    assert registry.match_url("https://www.picoauto.com/shop/kits").allowed is False
    assert registry.match_url("https://unauthorized.example.org/specs").allowed is False
    assert registry.is_public_ip("127.0.0.1") is False


def test_zero_fabrication_placeholder_guard_and_provenance() -> None:
    checker = DataIntegrityChecker()
    fabricated = {
        "record_id": "test-bad-1",
        "vehicle": {"manufacturer": "Toyota", "model": "TBD"},
        "component": {"name": "CKP Sensor", "part_number": "12345"},
        "technical_specifications": {"resistance": "N/A"},
        "dtc_details": {"obd2_code": "P0000"},
    }
    violations = checker.detect_placeholders(fabricated)
    assert len(violations) >= 3

    clean = {
        "record_id": "test-clean-1",
        "record_type": "sensor_specification",
        "vehicle": {"manufacturer": "Toyota", "model": "Corolla", "year_start": 2014, "year_end": 2019, "engine_code": "2ZR-FE"},
        "component": {"name": "Crankshaft Position Sensor"},
        "technical_specifications": {"operating_voltage": "5.0 V DC"},
        "source": {"source_url": "https://charm.li/Toyota/2018/", "extracted_at": "2026-01-01T00:00:00Z"},
    }
    assert checker.detect_placeholders(clean) == []
    prov = checker.build_field_provenance(clean, raw_text="2ZR-FE Crankshaft Position Sensor operating at 5.0 V DC")
    assert any(p["field_path"] == "technical_specifications.operating_voltage" for p in prov)


def test_organized_csv_storage_hierarchy(tmp_path: Path) -> None:
    mgr = CsvStorageManager(tmp_path / "csv_database")
    records = [
        {
            "record_id": "sen-toyota-ckp-1",
            "record_type": "sensor_specification",
            "vehicle": {"manufacturer": "Toyota", "model": "Corolla", "year_start": 2014, "year_end": 2019, "engine_code": "2ZR-FE"},
            "component": {"name": "CKP Sensor", "part_number": "90919-05060"},
            "technical_specifications": {"operating_voltage": "5.0 V"},
            "source": {"source_tier": "oem_verified", "source_url": "https://charm.li/Toyota/2018/"},
            "data_quality": {"verification_status": "verified"},
        }
    ]
    summary = mgr.export_records(records)
    assert summary["total_records"] == 1
    assert (tmp_path / "csv_database" / "global_master_index.csv").exists()
    assert (
        tmp_path
        / "csv_database"
        / "Toyota"
        / "Toyota_Motor_Corporation"
        / "Corolla"
        / "2014-2019"
        / "sensor_specification.csv"
    ).exists()
    assert (
        tmp_path
        / "csv_database"
        / "Toyota"
        / "Toyota_Motor_Corporation"
        / "Corolla"
        / "2014-2019"
        / "master_index.csv"
    ).exists()
