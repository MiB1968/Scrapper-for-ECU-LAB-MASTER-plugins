"""Automated Pytest verification suite for robots.txt compliance, rate limiting, Draft 2020-12 schemas, conflict auditing, SQLite queue, and RAG indexing."""

from __future__ import annotations

import sys
from pathlib import Path

ROOT_PARENT = Path(__file__).resolve().parent.parent.parent
if str(ROOT_PARENT) not in sys.path:
    sys.path.insert(0, str(ROOT_PARENT))

from automotive_knowledge_scraper.ai_ingestion.knowledge_indexer import KnowledgeIndexer
from automotive_knowledge_scraper.ai_ingestion.normalizer import UnitNormalizer
from automotive_knowledge_scraper.config.settings import SCHEMAS_DIR
from automotive_knowledge_scraper.queue.job_queue import SqliteJobQueue
from automotive_knowledge_scraper.queue.sync_manager import SyncManager
from automotive_knowledge_scraper.scraper.rate_limiter import DomainRateLimiter
from automotive_knowledge_scraper.scraper.robots_manager import RobotsManager
from automotive_knowledge_scraper.storage.database import AutomotiveDatabase
from automotive_knowledge_scraper.validators.duplicate_detector import DuplicateAndConflictDetector
from automotive_knowledge_scraper.validators.schema_validator import SchemaValidator


def _sample_ckp_record(record_id: str, resistance: str, tier: str = "oem_verified") -> dict:
    return {
        "schema_version": "1.0.0",
        "record_id": record_id,
        "record_type": "sensor_specification",
        "category": "engine_management_sensors",
        "vehicle": {
            "manufacturer": "Toyota",
            "model": "Corolla",
            "year_start": 2014,
            "year_end": 2019,
            "engine_code": "2ZR-FE",
            "engine_displacement": "1.8L",
            "fuel_type": "Gasoline",
        },
        "component": {
            "name": "Crankshaft Position Sensor (CKP)",
            "manufacturer": "Denso",
            "part_number": "90919-05070",
            "component_type": "CKP",
        },
        "technical_specifications": {
            "operating_voltage": "Self-generating AC",
            "reference_voltage": None,
            "resistance": resistance,
            "signal_voltage": "4.0 to 12.0 Vpp",
            "frequency": "390 Hz",
            "duty_cycle": None,
            "waveform_type": "36-2 Sine",
            "measurement_conditions": "Measured at 20 C disconnected",
        },
        "pin_configuration": [],
        "diagnostic_procedure": ["Measure resistance across NE+ and NE-."],
        "expected_measurements": [],
        "failure_symptoms": ["Crank no-start"],
        "related_dtcs": ["P0335"],
        "diagnostic_interpretation": ["Check air gap if signal < 0.8 Vpp."],
        "source": {
            "source_name": "Public Repair Archive",
            "source_url": "https://charm.li/Toyota/2014/Corolla/CKP/",
            "document_title": "2ZR-FE CKP Spec",
            "publication_date": "2014-08-01",
            "license": "Public reference",
            "extracted_at": "2026-11-20T08:00:00Z",
            "source_tier": tier,
        },
        "data_quality": {
            "verification_status": "verified",
            "confidence_score": 0.98,
            "completeness": 0.95,
            "validation_errors": [],
        },
        "ai_ingestion": {
            "ready": True,
            "embedding_text": "Toyota 2ZR-FE CKP 1630-2740 Ohm P0335",
            "tags": ["ckp", "2zr-fe"],
            "search_keywords": ["CKP", "P0335"],
            "related_record_ids": [],
        },
    }


def test_robots_txt_disallow_and_crawl_delay() -> None:
    mgr = RobotsManager("AutoElectricLabProBot/1.0")
    parser, delay = mgr.parse_robots_text(
        "User-agent: *\nDisallow: /private/\nCrawl-delay: 4\n",
        "https://example.org/robots.txt",
    )
    assert delay == 4.0
    assert parser.can_fetch("AutoElectricLabProBot/1.0", "https://example.org/public/spec") is True
    assert parser.can_fetch("AutoElectricLabProBot/1.0", "https://example.org/private/manual") is False


def test_rate_limiter_domain_backoff() -> None:
    limiter = DomainRateLimiter(default_rps=0.5, default_delay=2.0)
    limiter.configure_domain("picoauto.com", rps=0.25, crawl_delay=4.0)
    assert limiter.required_delay_sec("picoauto.com") == 4.0
    limiter.register_retry_after("picoauto.com", 10.0)
    assert limiter.required_delay_sec("picoauto.com") == 8.0


def test_draft_2020_12_schema_validation_and_unit_normalizer() -> None:
    validator = SchemaValidator(SCHEMAS_DIR)
    rec = _sample_ckp_record("sen-test-ckp-1", "1.63 to 2.74 kΩ")
    assert validator.validate(rec) == []

    normalized = UnitNormalizer().normalize_specs(rec["technical_specifications"])
    assert normalized["resistance"]["value"] == [1630.0, 2740.0]
    assert normalized["resistance"]["unit"] == "Ω"
    assert normalized["resistance"]["original"] == "1.63 to 2.74 kΩ"


def test_conflict_detection_never_silently_overwrites(tmp_path: Path) -> None:
    db = AutomotiveDatabase(tmp_path / "test.db")
    detector = DuplicateAndConflictDetector(db)

    oem_rec = _sample_ckp_record("sen-oem-1", "1,630 to 2,740 Ω", tier="oem_verified")
    db.upsert_record(oem_rec)

    alt_rec = _sample_ckp_record("sen-alt-2", "985 to 1,600 Ω", tier="aftermarket_reference")
    dup_id, conflicts = detector.inspect(alt_rec)
    assert dup_id is None
    assert len(conflicts) == 1
    assert conflicts[0]["field_path"] == "technical_specifications.resistance"
    db.close()


def test_offline_queue_and_rag_vehicle_priority(tmp_path: Path) -> None:
    db = AutomotiveDatabase(tmp_path / "queue.db")
    q = SqliteJobQueue(db)
    job, dup = q.enqueue("https://charm.li/Toyota/2014/Corolla/", "ecu_pinout", offline=True)
    assert dup is False
    assert job["status"] == "deferred_offline"

    _, dup2 = q.enqueue("https://charm.li/Toyota/2014/Corolla/", "ecu_pinout", offline=True)
    assert dup2 is True

    promoted = SyncManager(q).promote_offline_jobs()
    assert promoted == 1

    indexer = KnowledgeIndexer(db)
    oem_rec = _sample_ckp_record("sen-oem-ckp", "1,630 to 2,740 Ω", tier="oem_verified")
    db.upsert_record(oem_rec)
    indexer.index_record(oem_rec)

    hits = indexer.search("2ZR-FE CKP P0335 resistance")
    assert len(hits) >= 1
    assert hits[0]["record_id"] == "sen-oem-ckp"
    db.close()
