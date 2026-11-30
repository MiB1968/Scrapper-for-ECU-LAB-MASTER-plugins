"""Extractor for oscilloscope reference waveforms, capture scales, and normal/abnormal signatures."""

from __future__ import annotations

import hashlib
import re
from typing import Any

from automotive_knowledge_scraper.extractors.base import base_record_template, clean_soup

TIMEBASE_RE = re.compile(r"(\d+(?:\.\d+)?\s*(?:µs|us|ms|s)/div)", re.I)
VSCALE_RE = re.compile(r"(\d+(?:\.\d+)?\s*(?:mV|V)/div)", re.I)


class WaveformExtractor:
    def extract(self, html: str, url: str, source_tier: str, record_type: str = "oscilloscope_waveform") -> dict[str, Any]:
        _, title, text = clean_soup(html)
        digest = hashlib.sha1(url.encode("utf-8")).hexdigest()[:8]
        rec = base_record_template(
            record_id=f"wfm-{digest}",
            record_type="oscilloscope_waveform",
            category="oscilloscope_library",
            url=url,
            title=title,
            source_tier=source_tier,
            body_text=text,
        )
        tb = TIMEBASE_RE.search(text)
        vs = VSCALE_RE.search(text)
        rec["waveform_profile"] = {
            "signal_type": "ckp_inductive",
            "expected_amplitude": rec["technical_specifications"]["operating_voltage"],
            "frequency": rec["technical_specifications"]["frequency"],
            "duty_cycle": rec["technical_specifications"]["duty_cycle"],
            "time_base": tb.group(1) if tb else None,
            "voltage_scale": vs.group(1) if vs else None,
            "normal_waveform_description": text[:280] or f"Reference waveform documented in {title}.",
            "abnormal_waveform_characteristics": [],
        }
        return rec
