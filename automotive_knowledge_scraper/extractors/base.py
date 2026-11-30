"""Shared BeautifulSoup4 extraction helpers enforcing zero fabrication (null for unknown fields)."""

from __future__ import annotations

import re
from datetime import datetime, timezone
from typing import Any
from urllib.parse import urlparse

from bs4 import BeautifulSoup

VOLTAGE_RE = re.compile(r"(\d+(?:\.\d+)?(?:\s*(?:to|-|–)\s*\d+(?:\.\d+)?)?\s*(?:V\s*DC|Vpp|mVpp|mV|V)\b)", re.I)
RESISTANCE_RE = re.compile(r"(\d[\d,]*(?:\.\d+)?(?:\s*(?:to|-|–)\s*\d[\d,]*(?:\.\d+)?)?\s*(?:kΩ|MΩ|Ω|kohm|ohms?))", re.I)
FREQ_RE = re.compile(r"(\d+(?:\.\d+)?(?:\s*(?:to|-|–)\s*\d+(?:\.\d+)?)?\s*(?:kHz|Hz|kbps))", re.I)
DUTY_RE = re.compile(r"(\d+(?:\.\d+)?(?:\s*(?:to|-|–)\s*\d+(?:\.\d+)?)?\s*%\s*(?:duty|pwm)?)", re.I)
DTC_RE = re.compile(r"\b[PBCU][0-3][0-9A-F]{3}\b")


def clean_soup(html: str) -> tuple[BeautifulSoup, str, str]:
    soup = BeautifulSoup(html, "html.parser")
    for tag in soup(["script", "style", "nav", "footer", "noscript"]):
        tag.decompose()
    title = (soup.title.string.strip() if soup.title and soup.title.string else "") or (
        soup.find("h1").get_text(" ", strip=True) if soup.find("h1") else "Untitled Technical Document"
    )
    body_text = re.sub(r"\s+", " ", soup.get_text(" ", strip=True))
    return soup, title[:180], body_text


def base_record_template(
    *,
    record_id: str,
    record_type: str,
    category: str,
    url: str,
    title: str,
    source_tier: str,
    body_text: str,
) -> dict[str, Any]:
    domain = (urlparse(url).hostname or "local").replace("www.", "")
    now_iso = datetime.now(timezone.utc).isoformat()
    dtcs = sorted(set(DTC_RE.findall(body_text)))[:12]

    voltage = VOLTAGE_RE.search(body_text)
    resistance = RESISTANCE_RE.search(body_text)
    freq = FREQ_RE.search(body_text)
    duty = DUTY_RE.search(body_text)

    return {
        "schema_version": "1.0.0",
        "record_id": record_id,
        "record_type": record_type,
        "category": category,
        "vehicle": {
            "manufacturer": None,
            "model": None,
            "year_start": None,
            "year_end": None,
            "engine_code": None,
            "engine_displacement": None,
            "fuel_type": None,
        },
        "component": {
            "name": title,
            "manufacturer": None,
            "part_number": None,
            "component_type": None,
        },
        "technical_specifications": {
            "operating_voltage": voltage.group(1).strip() if voltage else None,
            "reference_voltage": None,
            "resistance": resistance.group(1).strip() if resistance else None,
            "signal_voltage": None,
            "frequency": freq.group(1).strip() if freq else None,
            "duty_cycle": duty.group(1).strip() if duty else None,
            "waveform_type": None,
            "measurement_conditions": f"Extracted from {domain}; confirm exact test conditions in source.",
        },
        "pin_configuration": [],
        "diagnostic_procedure": [],
        "expected_measurements": [],
        "failure_symptoms": [],
        "related_dtcs": dtcs,
        "diagnostic_interpretation": [body_text[:300]] if body_text else [],
        "source": {
            "source_name": domain,
            "source_url": url,
            "document_title": title,
            "publication_date": None,
            "license": "Verify source license & terms",
            "extracted_at": now_iso,
            "source_tier": source_tier,
        },
        "data_quality": {
            "verification_status": "unverified",
            "confidence_score": 0.65,
            "completeness": None,
            "validation_errors": [],
        },
        "ai_ingestion": {
            "ready": False,
            "embedding_text": None,
            "tags": [record_type, domain.replace(".", "_")],
            "search_keywords": dtcs,
            "related_record_ids": [],
        },
    }
