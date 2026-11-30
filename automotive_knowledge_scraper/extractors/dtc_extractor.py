"""Extractor for OBD-II and manufacturer-specific Diagnostic Trouble Codes (DTCs)."""

from __future__ import annotations

import hashlib
from typing import Any

from automotive_knowledge_scraper.extractors.base import base_record_template, clean_soup


class DtcExtractor:
    def extract(self, html: str, url: str, source_tier: str, record_type: str = "dtc_record") -> dict[str, Any]:
        soup, title, text = clean_soup(html)
        digest = hashlib.sha1(url.encode("utf-8")).hexdigest()[:8]
        rec = base_record_template(
            record_id=f"dtc-{digest}",
            record_type="dtc_record",
            category="obd2_dtc",
            url=url,
            title=title,
            source_tier=source_tier,
            body_text=text,
        )
        code = rec["related_dtcs"][0] if rec["related_dtcs"] else "P0000"
        causes = [li.get_text(" ", strip=True) for li in soup.select("ul li") if 15 <= len(li.get_text(" ", strip=True)) <= 180][:6]
        rec["dtc_details"] = {
            "obd2_code": code,
            "manufacturer_code": None,
            "description": title,
            "severity": "medium",
            "possible_causes": causes,
            "required_tools": ["Digital Multimeter", "OBD-II Scan Tool"],
            "repair_verification_procedure": ["Clear DTCs and verify trouble code does not return after drive cycle."],
            "related_components": [],
        }
        return rec
