"""Semantic chunking of automotive records for RAG retrieval while preserving provenance."""

from __future__ import annotations

from typing import Any


class AutomotiveChunker:
    def chunk_record(self, record: dict[str, Any]) -> list[dict[str, Any]]:
        veh = record.get("vehicle") or {}
        comp = record.get("component") or {}
        src = record.get("source") or {}
        dq = record.get("data_quality") or {}

        veh_parts = [veh.get("manufacturer"), veh.get("model"), veh.get("engine_code")]
        veh_key = " ".join(str(p) for p in veh_parts if p) or "Generic Automotive Platform"

        specs = {
            k: v
            for k, v in (record.get("technical_specifications") or {}).items()
            if k != "normalized_units" and v is not None
        }
        keywords = sorted(
            {
                str(k).lower()
                for k in (
                    (record.get("ai_ingestion") or {}).get("tags", [])
                    + (record.get("ai_ingestion") or {}).get("search_keywords", [])
                    + record.get("related_dtcs", [])
                    + [veh.get("engine_code"), veh.get("model"), comp.get("component_type"), comp.get("name")]
                )
                if k
            }
        )

        spec_chunk = (
            f"Record {record['record_id']} ({record['record_type']}, tier={src.get('source_tier')}, "
            f"status={dq.get('verification_status')})\n"
            f"Vehicle: {veh_key} | Component: {comp.get('name')} ({comp.get('component_type')})\n"
            f"Specs: {specs}\n"
            f"Source: {src.get('source_name')} ({src.get('source_url')})"
        )
        chunks = [
            {
                "chunk_id": f"{record['record_id']}::chunk_0",
                "record_id": record["record_id"],
                "record_type": record["record_type"],
                "vehicle_key": veh_key,
                "source_tier": src.get("source_tier", "generic_guidance"),
                "verification_status": dq.get("verification_status", "unverified"),
                "content": spec_chunk,
                "keywords": keywords,
            }
        ]
        if record.get("diagnostic_procedure") or record.get("pin_configuration"):
            proc_chunk = (
                f"Record {record['record_id']} Procedures & Pinout ({veh_key})\n"
                f"Pins: {record.get('pin_configuration', [])}\n"
                f"Procedure: {record.get('diagnostic_procedure', [])}"
            )
            chunks.append(
                {
                    "chunk_id": f"{record['record_id']}::chunk_1",
                    "record_id": record["record_id"],
                    "record_type": record["record_type"],
                    "vehicle_key": veh_key,
                    "source_tier": src.get("source_tier", "generic_guidance"),
                    "verification_status": dq.get("verification_status", "unverified"),
                    "content": proc_chunk,
                    "keywords": keywords,
                }
            )
        return chunks
