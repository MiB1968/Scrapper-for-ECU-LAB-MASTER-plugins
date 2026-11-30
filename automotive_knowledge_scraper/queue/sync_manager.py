"""Synchronizes deferred offline jobs once internet connectivity returns."""

from __future__ import annotations

from datetime import datetime, timezone

from automotive_knowledge_scraper.queue.job_queue import SqliteJobQueue


class SyncManager:
    def __init__(self, job_queue: SqliteJobQueue) -> None:
        self.job_queue = job_queue

    def promote_offline_jobs(self) -> int:
        now = datetime.now(timezone.utc).isoformat()
        cur = self.job_queue.db.conn.execute(
            """
            UPDATE scrape_jobs
            SET status = 'queued', error_message = NULL, updated_at = ?
            WHERE status = 'deferred_offline'
            """,
            (now,),
        )
        self.job_queue.db.conn.commit()
        return cur.rowcount
