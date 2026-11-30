"""Vehicle-first local RAG knowledge indexer and deterministic diagnostic search."""

from __future__ import annotations

import json
import re
from typing import Any

from automotive_knowledge_scraper.ai_ingestion.chunker import AutomotiveChunker
from automotive_knowledge_scraper.ai_ingestion.embedding_preparer import EmbeddingPreparer
from automotive_knowledge_scraper.storage.database import AutomotiveDatabase


class KnowledgeIndexer:
    def __init__(self, db: AutomotiveDatabase) -> None:
        self.db = db
        self.chunker = AutomotiveChunker()
        self.preparer = EmbeddingPreparer()

    def index_record(self, record: dict[str, Any]) -> int:
        self.preparer.prepare(record)
        chunks = self.chunker.chunk_record(record)
        self.db.conn.execute("DELETE FROM rag_chunks WHERE record_id = ?", (record["record_id"],))
        for ch in chunks:
            self.db.conn.execute(
                """
                INSERT INTO rag_chunks (
                    chunk_id, record_id, record_type, vehicle_key,
                    source_tier, verification_status, content, keywords_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    ch["chunk_id"],
                    ch["record_id"],
                    ch["record_type"],
                    ch["vehicle_key"],
                    ch["source_tier"],
                    ch["verification_status"],
                    ch["content"],
                    json.dumps(ch["keywords"]),
                ),
            )
        self.db.conn.commit()
        return len(chunks)

    def search(self, query: str, top_k: int = 5) -> list[dict[str, Any]]:
        tokens = [t for t in re.findall(r"[a-z0-9\-+.]+", query.lower()) if len(t) >= 2]
        if not tokens:
            return []
        rows = self.db.conn.execute("SELECT * FROM rag_chunks").fetchall()
        ranked: list[tuple[float, dict[str, Any]]] = []
        for r in rows:
            keywords = json.loads(r["keywords_json"])
            haystack = f"{r['content']} {' '.join(keywords)}".lower()
            score = 0.0
            for tok in tokens:
                if any(tok in kw for kw in keywords):
                    score += 3.5
                elif tok in haystack:
                    score += 1.5
            if score == 0:
                continue
            if r["source_tier"] == "oem_verified":
                score *= 1.35
            if r["verification_status"] == "verified":
                score *= 1.2
            ranked.append((round(score, 2), dict(r)))
        ranked.sort(key=lambda item: item[0], reverse=True)
        return [{**item[1], "relevance_score": item[0]} for item in ranked[:top_k]]
