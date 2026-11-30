"""Extractor for component electrical specifications and diagnostic procedures."""

from __future__ import annotations

import hashlib
from typing import Any

from automotive_knowledge_scraper.extractors.base import base_record_template, clean_soup


class WiringExtractor:
    def extract(self, html: str, url: str, source_tier: str, record_type: str = "component_specification") -> dict[str, Any]:
        soup, title, text = clean_soup(html)
        digest = hashlib.sha1(url.encode("utf-8")).hexdigest()[:8]
        is_proc = record_type == "diagnostic_procedure"
        rec = base_record_template(
            record_id=f"{'proc' if is_proc else 'comp'}-{digest}",
            record_type=record_type,
            category="diagnostic_procedures" if is_proc else "actuators_and_power",
            url=url,
            title=title,
            source_tier=source_tier,
            body_text=text,
        )
        steps = [li.get_text(" ", strip=True) for li in soup.select("ol li, ul li") if 20 <= len(li.get_text(" ", strip=True)) <= 240][:8]
        rec["diagnostic_procedure"] = steps or [f"Inspect circuit according to {title}."]
        if is_proc:
            rec["procedure_metadata"] = {
                "test_method": "circuit_fault_isolation",
                "required_instruments": ["Digital Multimeter"],
                "safety_precautions": ["Verify OEM precautions before back-probing powered connectors."],
                "pass_criteria": "Readings within OEM tolerance.",
                "fail_criteria": "Out-of-tolerance reading requires circuit isolation.",
            }
        return rec
