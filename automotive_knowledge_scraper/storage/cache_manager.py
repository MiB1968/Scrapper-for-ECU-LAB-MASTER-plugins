"""HTTP conditional caching manager backed by SQLite (ETag & Last-Modified)."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Optional

from automotive_knowledge_scraper.storage.database import AutomotiveDatabase


@dataclass
class CachedEntry:
    url: str
    etag: Optional[str]
    last_modified: Optional[str]
    content_length: Optional[int]
    fetched_at: str


class CacheManager:
    def __init__(self, db: AutomotiveDatabase) -> None:
        self.db = db

    def get(self, url: str) -> Optional[CachedEntry]:
        row = self.db.conn.execute("SELECT * FROM url_cache WHERE url = ?", (url,)).fetchone()
        if not row:
            return None
        return CachedEntry(
            url=row["url"],
            etag=row["etag"],
            last_modified=row["last_modified"],
            content_length=row["content_length"],
            fetched_at=row["fetched_at"],
        )

    def put(self, url: str, etag: Optional[str], last_modified: Optional[str], content_length: int) -> None:
        now = datetime.now(timezone.utc).isoformat()
        self.db.conn.execute(
            """
            INSERT INTO url_cache (url, etag, last_modified, content_length, fetched_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(url) DO UPDATE SET
                etag = excluded.etag,
                last_modified = excluded.last_modified,
                content_length = excluded.content_length,
                fetched_at = excluded.fetched_at
            """,
            (url, etag, last_modified, content_length, now),
        )
        self.db.conn.commit()
