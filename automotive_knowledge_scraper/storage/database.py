"""SQLite persistence layer for automotive technical records, jobs, conflicts, URL cache, and RAG chunks."""

from __future__ import annotations

import hashlib
import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional


class AutomotiveDatabase:
    def __init__(self, db_path: Path) -> None:
        self.db_path = db_path
        db_path.parent.mkdir(parents=True, exist_ok=True)
        self.conn = sqlite3.connect(str(db_path))
        self.conn.row_factory = sqlite3.Row
        self._init_schema()

    def _init_schema(self) -> None:
        self.conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS records (
                record_id TEXT PRIMARY KEY,
                record_type TEXT NOT NULL,
                engine_code TEXT,
                component_type TEXT,
                source_tier TEXT NOT NULL,
                verification_status TEXT NOT NULL,
                content_hash TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS scrape_jobs (
                job_id TEXT PRIMARY KEY,
                url TEXT NOT NULL,
                domain TEXT NOT NULL,
                target_record_type TEXT NOT NULL,
                source_tier TEXT NOT NULL,
                status TEXT NOT NULL,
                retry_count INTEGER NOT NULL DEFAULT 0,
                max_retries INTEGER NOT NULL DEFAULT 3,
                http_status INTEGER,
                created_record_id TEXT,
                error_message TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS url_cache (
                url TEXT PRIMARY KEY,
                etag TEXT,
                last_modified TEXT,
                content_length INTEGER,
                fetched_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS spec_conflicts (
                conflict_id TEXT PRIMARY KEY,
                existing_record_id TEXT NOT NULL,
                incoming_record_id TEXT NOT NULL,
                field_path TEXT NOT NULL,
                existing_value TEXT NOT NULL,
                incoming_value TEXT NOT NULL,
                existing_source TEXT NOT NULL,
                incoming_source TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'open',
                detected_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS rag_chunks (
                chunk_id TEXT PRIMARY KEY,
                record_id TEXT NOT NULL,
                record_type TEXT NOT NULL,
                vehicle_key TEXT NOT NULL,
                source_tier TEXT NOT NULL,
                verification_status TEXT NOT NULL,
                content TEXT NOT NULL,
                keywords_json TEXT NOT NULL
            );
            """
        )
        self.conn.commit()

    def _hash(self, record: dict[str, Any]) -> str:
        canonical = json.dumps(
            {
                "record_type": record.get("record_type"),
                "vehicle": record.get("vehicle"),
                "component": record.get("component"),
                "technical_specifications": record.get("technical_specifications"),
                "source_url": (record.get("source") or {}).get("source_url"),
            },
            sort_keys=True,
        )
        return hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:16]

    def upsert_record(self, record: dict[str, Any]) -> None:
        now = datetime.now(timezone.utc).isoformat()
        self.conn.execute(
            """
            INSERT INTO records (
                record_id, record_type, engine_code, component_type,
                source_tier, verification_status, content_hash, payload_json, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(record_id) DO UPDATE SET
                record_type = excluded.record_type,
                engine_code = excluded.engine_code,
                component_type = excluded.component_type,
                source_tier = excluded.source_tier,
                verification_status = excluded.verification_status,
                content_hash = excluded.content_hash,
                payload_json = excluded.payload_json,
                updated_at = excluded.updated_at
            """,
            (
                record["record_id"],
                record["record_type"],
                (record.get("vehicle") or {}).get("engine_code"),
                (record.get("component") or {}).get("component_type"),
                (record.get("source") or {}).get("source_tier", "unverified"),
                (record.get("data_quality") or {}).get("verification_status", "unverified"),
                self._hash(record),
                json.dumps(record, ensure_ascii=False),
                now,
            ),
        )
        self.conn.commit()

    def get_all_records(self) -> list[dict[str, Any]]:
        rows = self.conn.execute("SELECT payload_json FROM records ORDER BY updated_at DESC").fetchall()
        return [json.loads(r["payload_json"]) for r in rows]

    def find_by_hash(self, content_hash: str, exclude_id: str) -> Optional[str]:
        row = self.conn.execute(
            "SELECT record_id FROM records WHERE content_hash = ? AND record_id != ?",
            (content_hash, exclude_id),
        ).fetchone()
        return str(row["record_id"]) if row else None

    def find_matching_vehicle_component(
        self, record_type: str, engine_code: str, component_type: str, exclude_id: str
    ) -> list[dict[str, Any]]:
        rows = self.conn.execute(
            """
            SELECT payload_json FROM records
            WHERE record_type = ? AND engine_code = ? AND component_type = ? AND record_id != ?
            """,
            (record_type, engine_code, component_type, exclude_id),
        ).fetchall()
        return [json.loads(r["payload_json"]) for r in rows]

    def insert_conflict(self, conflict: dict[str, Any]) -> None:
        self.conn.execute(
            """
            INSERT OR IGNORE INTO spec_conflicts (
                conflict_id, existing_record_id, incoming_record_id, field_path,
                existing_value, incoming_value, existing_source, incoming_source, status, detected_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                conflict["conflict_id"],
                conflict["existing_record_id"],
                conflict["incoming_record_id"],
                conflict["field_path"],
                conflict["existing_value"],
                conflict["incoming_value"],
                conflict["existing_source"],
                conflict["incoming_source"],
                conflict["status"],
                conflict["detected_at"],
            ),
        )
        self.conn.commit()

    def close(self) -> None:
        self.conn.close()
