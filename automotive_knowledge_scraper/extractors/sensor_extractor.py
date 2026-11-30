"""Extractor for automotive engine management sensor specifications (CKP, CMP, MAF, MAP, TPS, ECT, IAT, O2, FRP, APP)."""

from __future__ import annotations

import hashlib
import re
from typing import Any

from automotive_knowledge_scraper.extractors.base import base_record_template, clean_soup

SENSOR_PATTERNS = {
    "CKP": r"\b(ckp|crankshaft\s+position)\b",
    "CMP": r"\b(cmp|camshaft\s+position)\b",
    "MAF": r"\b(maf|mass\s+air\s+flow)\b",
    "MAP": r"\b(map|manifold\s+absolute\s+pressure)\b",
    "TPS": r"\b(tps|throttle\s+position)\b",
    "ECT": r"\b(ect|coolant\s+temperature)\b",
    "IAT": r"\b(iat|intake\s+air\s+temperature)\b",
    "O2": r"\b(ho2s|o2|oxygen\s+sensor|lambda)\b",
    "FRP": r"\b(frp|fuel\s+rail\s+pressure)\b",
    "APP": r"\b(app|accelerator\s+pedal\s+position)\b",
}


class SensorExtractor:
    def extract(self, html: str, url: str, source_tier: str, record_type: str = "sensor_specification") -> dict[str, Any]:
        soup, title, text = clean_soup(html)
        digest = hashlib.sha1(url.encode("utf-8")).hexdigest()[:8]
        rec = base_record_template(
            record_id=f"sen-{digest}",
            record_type="sensor_specification",
            category="engine_management_sensors",
            url=url,
            title=title,
            source_tier=source_tier,
            body_text=text,
        )
        for sensor_code, pattern in SENSOR_PATTERNS.items():
            if re.search(pattern, f"{title} {text[:600]}", re.I):
                rec["component"]["component_type"] = sensor_code
                break
        steps = [
            li.get_text(" ", strip=True)
            for li in soup.select("ol li, ul li")
            if 20 <= len(li.get_text(" ", strip=True)) <= 240
        ]
        rec["diagnostic_procedure"] = steps[:6]
        return rec
