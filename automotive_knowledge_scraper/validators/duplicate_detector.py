"""Content-hash duplicate detection and cross-source specification conflict auditing."""

from __future__ import annotations

import hashlib
import json
import uuid
from datetime import datetime, timezone
from typing import Any, Optional

from automotive_knowledge_scraper.storage.database import AutomotiveDatabase

CONFLICT_FIELDS = (
    "resistance",
    "operating_voltage",
    "reference_voltage",
    "signal_voltage",
    "frequency",
    "injector_resistance",
)


def compute_content_hash(record: dict[str, Any]) -> str:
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


class DuplicateAndConflictDetector:
    def __init__(self, db: AutomotiveDatabase) -> None:
        self.db = db

    def inspect(self, incoming: dict[str, Any]) -> tuple[Optional[str], list[dict[str, Any]]]:
        content_hash = compute_content_hash(incoming)
        dup = self.db.find_by_hash(content_hash, exclude_id=incoming["record_id"])
        if dup:
            return dup, []

        conflicts: list[dict[str, Any]] = []
        engine_code = (incoming.get("vehicle") or {}).get("engine_code")
        comp_type = (incoming.get("component") or {}).get("component_type")
        if not engine_code or not comp_type:
            return None, conflicts

        siblings = self.db.find_matching_vehicle_component(
            record_type=incoming["record_type"],
            engine_code=engine_code,
            component_type=comp_type,
            exclude_id=incoming["record_id"],
        )
        inc_specs = incoming.get("technical_specifications") or {}
        now_iso = datetime.now(timezone.utc).isoformat()
        for existing in siblings:
            ex_specs = existing.get("technical_specifications") or {}
            for field in CONFLICT_FIELDS:
                ev = ex_specs.get(field)
                iv = inc_specs.get(field)
                if isinstance(ev, str) and isinstance(iv, str) and ev.strip().lower() != iv.strip().lower():
                    conflicts.append(
                        {
                            "conflict_id": f"conf-{uuid.uuid4().hex[:8]}",
                            "existing_record_id": existing["record_id"],
                            "incoming_record_id": incoming["record_id"],
                            "field_path": f"technical_specifications.{field}",
                            "existing_value": ev,
                            "incoming_value": iv,
                            "existing_source": f"{existing['source'].get('source_name')} ({existing['source'].get('source_tier')})",
                            "incoming_source": f"{incoming['source'].get('source_name')} ({incoming['source'].get('source_tier')})",
                            "status": "open",
                            "detected_at": now_iso,
                        }
                    )
        return None, conflicts
