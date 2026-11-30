"""SQLite-backed offline scraping job queue with duplicate URL detection, resume, and retry management."""

from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any, Optional
from urllib.parse import urlparse

from automotive_knowledge_scraper.storage.database import AutomotiveDatabase


class SqliteJobQueue:
    def __init__(self, db: AutomotiveDatabase) -> None:
        self.db = db

    def enqueue(
        self,
        url: str,
        target_record_type: str,
        source_tier: str = "aftermarket_reference",
        offline: bool = False,
        max_retries: int = 3,
    ) -> tuple[dict[str, Any], bool]:
        existing = self.db.conn.execute(
            "SELECT * FROM scrape_jobs WHERE url = ? AND status IN ('queued', 'running', 'deferred_offline')",
            (url,),
        ).fetchone()
        if existing:
            return dict(existing), True

        now = datetime.now(timezone.utc).isoformat()
        job_id = f"job-{uuid.uuid4().hex[:10]}"
        domain = (urlparse(url).hostname or "unknown").replace("www.", "")
        status = "deferred_offline" if offline else "queued"
        self.db.conn.execute(
            """
            INSERT INTO scrape_jobs (
                job_id, url, domain, target_record_type, source_tier, status,
                retry_count, max_retries, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
            """,
            (job_id, url, domain, target_record_type, source_tier, status, max_retries, now, now),
        )
        self.db.conn.commit()
        return self.get_job(job_id) or {}, False

    def get_job(self, job_id: str) -> Optional[dict[str, Any]]:
        row = self.db.conn.execute("SELECT * FROM scrape_jobs WHERE job_id = ?", (job_id,)).fetchone()
        return dict(row) if row else None

    def pending_jobs(self) -> list[dict[str, Any]]:
        rows = self.db.conn.execute(
            "SELECT * FROM scrape_jobs WHERE status IN ('queued', 'running') ORDER BY created_at ASC"
        ).fetchall()
        return [dict(r) for r in rows]

    def resume_interrupted(self) -> int:
        now = datetime.now(timezone.utc).isoformat()
        cur = self.db.conn.execute(
            "UPDATE scrape_jobs SET status = 'queued', updated_at = ? WHERE status = 'running'",
            (now,),
        )
        self.db.conn.commit()
        return cur.rowcount

    def mark_status(
        self,
        job_id: str,
        status: str,
        *,
        http_status: Optional[int] = None,
        record_id: Optional[str] = None,
        error: Optional[str] = None,
    ) -> None:
        now = datetime.now(timezone.utc).isoformat()
        self.db.conn.execute(
            """
            UPDATE scrape_jobs
            SET status = ?, http_status = COALESCE(?, http_status),
                created_record_id = COALESCE(?, created_record_id),
                error_message = ?, updated_at = ?
            WHERE job_id = ?
            """,
            (status, http_status, record_id, error, now, job_id),
        )
        self.db.conn.commit()

    def increment_retry(self, job_id: str, error: str) -> None:
        job = self.get_job(job_id)
        if not job:
            return
        retries = int(job["retry_count"]) + 1
        next_status = "queued" if retries < int(job["max_retries"]) else "failed"
        now = datetime.now(timezone.utc).isoformat()
        self.db.conn.execute(
            "UPDATE scrape_jobs SET retry_count = ?, status = ?, error_message = ?, updated_at = ? WHERE job_id = ?",
            (retries, next_status, error, now, job_id),
        )
        self.db.conn.commit()
