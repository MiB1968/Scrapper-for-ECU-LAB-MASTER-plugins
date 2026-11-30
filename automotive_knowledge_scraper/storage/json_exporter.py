"""Batch JSON and JSONL exporter for AutoElectric Lab Pro local AI ingestion."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from automotive_knowledge_scraper.storage.database import AutomotiveDatabase


class JsonExporter:
    def __init__(self, db: AutomotiveDatabase, output_dir: Path) -> None:
        self.db = db
        self.output_dir = output_dir
        self.output_dir.mkdir(parents=True, exist_ok=True)

    def export_all_json(self, filename: str = "automotive_knowledge_bundle.json") -> Path:
        records = self.db.get_all_records()
        target = self.output_dir / filename
        target.write_text(json.dumps(records, indent=2, ensure_ascii=False), encoding="utf-8")
        return target

    def export_rag_jsonl(self, filename: str = "rag_chunks.jsonl") -> Path:
        rows = self.db.conn.execute("SELECT * FROM rag_chunks ORDER BY chunk_id ASC").fetchall()
        target = self.output_dir / filename
        lines = [
            json.dumps(
                {
                    "chunk_id": r["chunk_id"],
                    "record_id": r["record_id"],
                    "record_type": r["record_type"],
                    "vehicle_key": r["vehicle_key"],
                    "source_tier": r["source_tier"],
                    "verification_status": r["verification_status"],
                    "content": r["content"],
                    "keywords": json.loads(r["keywords_json"]),
                },
                ensure_ascii=False,
            )
            for r in rows
        ]
        target.write_text("\n".join(lines) + ("\n" if lines else ""), encoding="utf-8")
        return target
