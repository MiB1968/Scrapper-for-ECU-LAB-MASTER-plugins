"""Responsible recursive OEM crawler with strict allowlist, placeholder guard, and organized CSV export."""

from __future__ import annotations

import logging
from collections import deque
from pathlib import Path
from typing import Any
from urllib.parse import urljoin, urlparse

from bs4 import BeautifulSoup

from automotive_knowledge_scraper.ai_ingestion.knowledge_indexer import KnowledgeIndexer
from automotive_knowledge_scraper.config.oem_registry import OemRegistry
from automotive_knowledge_scraper.config.settings import ScraperSettings
from automotive_knowledge_scraper.extractors.dtc_extractor import DtcExtractor
from automotive_knowledge_scraper.extractors.ecu_extractor import EcuExtractor
from automotive_knowledge_scraper.extractors.sensor_extractor import SensorExtractor
from automotive_knowledge_scraper.extractors.vehicle_extractor import VehicleExtractor
from automotive_knowledge_scraper.extractors.waveform_extractor import WaveformExtractor
from automotive_knowledge_scraper.extractors.wiring_extractor import WiringExtractor
from automotive_knowledge_scraper.queue.job_queue import SqliteJobQueue
from automotive_knowledge_scraper.scraper.downloader import ConditionalDownloader
from automotive_knowledge_scraper.scraper.rate_limiter import DomainRateLimiter
from automotive_knowledge_scraper.scraper.robots_manager import RobotsManager
from automotive_knowledge_scraper.storage.cache_manager import CacheManager
from automotive_knowledge_scraper.storage.csv_storage_manager import CsvStorageManager
from automotive_knowledge_scraper.storage.database import AutomotiveDatabase
from automotive_knowledge_scraper.validators.data_integrity import DataIntegrityChecker
from automotive_knowledge_scraper.validators.duplicate_detector import DuplicateAndConflictDetector
from automotive_knowledge_scraper.validators.schema_validator import SchemaValidator

logger = logging.getLogger(__name__)


class AutomotiveCrawler:
    def __init__(self, settings: ScraperSettings) -> None:
        self.settings = settings
        self.db = AutomotiveDatabase(settings.db_path)
        self.cache = CacheManager(self.db)
        self.job_queue = SqliteJobQueue(self.db)
        self.robots = RobotsManager(settings.user_agent, timeout_sec=settings.request_timeout_sec)
        self.rate_limiter = DomainRateLimiter(
            default_rps=settings.default_requests_per_second,
            default_delay=settings.default_crawl_delay_sec,
        )
        registry_entries = settings.load_source_registry()
        self.oem_registry = OemRegistry(registry_entries)
        for src in registry_entries:
            self.rate_limiter.configure_domain(
                src["domain"],
                rps=float(src.get("requests_per_second", settings.default_requests_per_second)),
                crawl_delay=src.get("crawl_delay_sec"),
            )
        self.downloader = ConditionalDownloader(
            user_agent=settings.user_agent,
            cache=self.cache,
            timeout_sec=settings.request_timeout_sec,
            max_retries=settings.max_retries,
        )
        self.schema_validator = SchemaValidator(settings.schemas_dir)
        self.integrity = DataIntegrityChecker()
        self.dedup = DuplicateAndConflictDetector(self.db)
        self.indexer = KnowledgeIndexer(self.db)
        self.csv_manager = CsvStorageManager(Path(settings.output_dir) / "csv_database")
        self.extractors = {
            "vehicle_identification": VehicleExtractor(),
            "ecu_pinout": EcuExtractor(),
            "sensor_specification": SensorExtractor(),
            "oscilloscope_waveform": WaveformExtractor(),
            "dtc_record": DtcExtractor(),
            "component_specification": WiringExtractor(),
            "diagnostic_procedure": WiringExtractor(),
        }

    def discover_same_family_links(self, base_url: str, html: str, limit: int = 15) -> list[str]:
        soup = BeautifulSoup(html, "html.parser")
        base_host = (urlparse(base_url).hostname or "").lower()
        found: list[str] = []
        seen: set[str] = {base_url}
        for tag in soup.find_all("a", href=True):
            absolute = urljoin(base_url, str(tag["href"])).split("#")[0]
            if absolute in seen:
                continue
            parsed = urlparse(absolute)
            if parsed.scheme not in ("http", "https"):
                continue
            if (parsed.hostname or "").lower() != base_host:
                continue
            if not self.oem_registry.match_url(absolute).allowed:
                continue
            seen.add(absolute)
            found.append(absolute)
            if len(found) >= limit:
                break
        return found

    async def process_job(self, job_id: str, max_depth: int = 2, max_pages: int = 15) -> dict[str, Any]:
        job = self.job_queue.get_job(job_id)
        if not job:
            raise ValueError(f"Job not found: {job_id}")

        if self.settings.offline_mode:
            self.job_queue.mark_status(job_id, "deferred_offline", error="Offline mode enabled")
            return {"status": "deferred_offline", "job_id": job_id}

        root_url = job["url"]
        reg_check = self.oem_registry.match_url(root_url)
        if not reg_check.allowed:
            self.job_queue.mark_status(job_id, "blocked_registry", error=reg_check.reason)
            return {"status": "blocked_registry", "reason": reg_check.reason}

        self.job_queue.mark_status(job_id, "running")
        queue: deque[tuple[str, int]] = deque([(root_url, 0)])
        visited: set[str] = {root_url}
        created_ids: list[str] = []
        quarantined_errors: list[str] = []
        pages_crawled = 0

        try:
            while queue and pages_crawled < max_pages:
                current_url, depth = queue.popleft()
                domain = (urlparse(current_url).hostname or "").lower()

                if self.settings.respect_robots_txt:
                    decision = await self.robots.check_url(current_url)
                    if not decision.allowed:
                        if depth == 0:
                            self.job_queue.mark_status(job_id, "blocked_robots", error=decision.reason)
                            return {"status": "blocked_robots", "reason": decision.reason}
                        continue
                    await self.rate_limiter.acquire(domain, robots_crawl_delay=decision.crawl_delay)
                else:
                    await self.rate_limiter.acquire(domain)

                dl = await self.downloader.fetch(current_url)
                pages_crawled += 1
                if dl.status_code == 304:
                    continue
                if dl.status_code == 429:
                    self.rate_limiter.register_retry_after(domain, dl.retry_after_sec or 30.0)
                    if depth == 0:
                        self.job_queue.increment_retry(job_id, f"HTTP 429 Retry-After {dl.retry_after_sec}s")
                        return {"status": "rate_limited", "retry_after_sec": dl.retry_after_sec}
                    continue

                self.rate_limiter.register_success(domain)
                html = dl.content or ""
                if depth < max_depth and pages_crawled < max_pages:
                    for child in self.discover_same_family_links(current_url, html, limit=max_pages):
                        if child not in visited and len(visited) < max_pages:
                            visited.add(child)
                            queue.append((child, depth + 1))

                extractor = self.extractors.get(job["target_record_type"], SensorExtractor())
                record = extractor.extract(
                    html=html,
                    url=current_url,
                    source_tier=job["source_tier"],
                    record_type=job["target_record_type"],
                )
                record = self.integrity.enrich(record, raw_text=html)
                placeholder_violations = self.integrity.detect_placeholders(record)
                schema_errors = self.schema_validator.validate(record)
                all_errors = placeholder_violations + schema_errors
                if all_errors:
                    quarantined_errors.extend(all_errors)
                    continue

                dup_id, conflicts = self.dedup.inspect(record)
                if dup_id:
                    continue

                for conflict in conflicts:
                    self.db.insert_conflict(conflict)
                if conflicts:
                    record["data_quality"]["verification_status"] = "conflict_flagged"

                self.db.upsert_record(record)
                self.indexer.index_record(record)
                created_ids.append(record["record_id"])

            if created_ids:
                self.csv_manager.export_records(self.db.get_all_records())

            self.job_queue.mark_status(
                job_id,
                "completed",
                http_status=200,
                record_id=created_ids[0] if created_ids else None,
            )
            return {
                "status": "completed",
                "pages_crawled": pages_crawled,
                "created_record_ids": created_ids,
                "quarantined_count": len(quarantined_errors),
            }
        except Exception as exc:
            logger.exception("Recursive crawl failed for %s", root_url)
            self.job_queue.increment_retry(job_id, str(exc))
            return {"status": "failed", "error": str(exc)}
