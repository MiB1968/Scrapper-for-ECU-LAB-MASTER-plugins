"""Extractor for ECU connector pinout tables and wiring assignments."""

from __future__ import annotations

import hashlib
from typing import Any

from automotive_knowledge_scraper.extractors.base import base_record_template, clean_soup


class EcuExtractor:
    def extract(self, html: str, url: str, source_tier: str, record_type: str = "ecu_pinout") -> dict[str, Any]:
        soup, title, text = clean_soup(html)
        digest = hashlib.sha1(url.encode("utf-8")).hexdigest()[:8]
        rec = base_record_template(
            record_id=f"ecu-{digest}",
            record_type="ecu_pinout",
            category="ecu_wiring",
            url=url,
            title=title,
            source_tier=source_tier,
            body_text=text,
        )
        pins: list[dict[str, Any]] = []
        for row in soup.select("table tr")[1:60]:
            cols = [c.get_text(" ", strip=True) for c in row.find_all(["td", "th"])]
            if len(cols) >= 3 and cols[0]:
                pins.append(
                    {
                        "connector_id": "MAIN",
                        "pin_number": cols[0][:20],
                        "terminal_id": cols[1][:24] or "PIN",
                        "wire_color": cols[3][:32] if len(cols) > 3 and cols[3] else None,
                        "wire_gauge": None,
                        "function": cols[2][:120] or "Documented terminal",
                        "circuit_group": "sensor_signal",
                    }
                )
        if not pins:
            pins.append(
                {
                    "connector_id": "UNPARSED",
                    "pin_number": "N/A",
                    "terminal_id": "REVIEW_SOURCE",
                    "wire_color": None,
                    "wire_gauge": None,
                    "function": f"Refer to source table: {title}",
                    "circuit_group": "sensor_signal",
                }
            )
        rec["pin_configuration"] = pins
        return rec
