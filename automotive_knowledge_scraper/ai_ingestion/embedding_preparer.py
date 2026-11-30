"""Generates embedding-ready text and metadata tags for local vector stores."""

from __future__ import annotations

from typing import Any


class EmbeddingPreparer:
    def prepare(self, record: dict[str, Any]) -> dict[str, Any]:
        veh = record.get("vehicle") or {}
        comp = record.get("component") or {}
        specs = record.get("technical_specifications") or {}
        text = " | ".join(
            part
            for part in [
                f"Vehicle: {veh.get('manufacturer') or 'Generic'} {veh.get('model') or ''} {veh.get('engine_code') or ''}".strip(),
                f"Component: {comp.get('name') or 'Unknown'} ({comp.get('component_type') or 'N/A'})",
                f"Voltage: {specs.get('operating_voltage') or 'null'} | Ref: {specs.get('reference_voltage') or 'null'}",
                f"Resistance: {specs.get('resistance') or 'null'} | Signal: {specs.get('signal_voltage') or 'null'}",
                f"DTCs: {', '.join(record.get('related_dtcs', []))}" if record.get("related_dtcs") else "",
            ]
            if part
        )
        ai_block = record.setdefault("ai_ingestion", {})
        ai_block["embedding_text"] = text
        ai_block["ready"] = True
        return record
