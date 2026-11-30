"""Extractor for Vehicle Identification & ECU platform specifications."""

from __future__ import annotations

import hashlib
import re
from typing import Any

from automotive_knowledge_scraper.extractors.base import base_record_template, clean_soup

KNOWN_MAKES = ("Toyota", "Honda", "Ford", "Nissan", "Chevrolet", "Mitsubishi", "Hyundai", "Kia", "BMW", "Mazda")


class VehicleExtractor:
    def extract(self, html: str, url: str, source_tier: str, record_type: str = "vehicle_identification") -> dict[str, Any]:
        _, title, text = clean_soup(html)
        digest = hashlib.sha1(url.encode("utf-8")).hexdigest()[:8]
        rec = base_record_template(
            record_id=f"veh-{digest}",
            record_type="vehicle_identification",
            category="vehicle_platform",
            url=url,
            title=title,
            source_tier=source_tier,
            body_text=text,
        )
        for make in KNOWN_MAKES:
            if re.search(rf"\b{make}\b", title, re.I):
                rec["vehicle"]["manufacturer"] = make
                break
        year_m = re.search(r"\b(199\d|20[0-2]\d)\b", title)
        if year_m:
            rec["vehicle"]["year_start"] = int(year_m.group(1))
        return rec
