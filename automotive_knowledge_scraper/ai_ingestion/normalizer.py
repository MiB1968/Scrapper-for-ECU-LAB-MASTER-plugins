"""Automotive unit normalization preserving original source strings while converting kPa<->PSI, C<->F, Ohms, V/mV, A/mA, Hz/kHz."""

from __future__ import annotations

import re
from typing import Any

PRESSURE_RE = re.compile(
    r"(-?\d+(?:\.\d+)?)(?:\s*(?:to|-|–)\s*(-?\d+(?:\.\d+)?))?\s*(kpa|mpa|bar|psi|inhg)\b",
    re.I,
)
TEMP_RE = re.compile(
    r"(-?\d+(?:\.\d+)?)(?:\s*(?:to|-|–)\s*(-?\d+(?:\.\d+)?))?\s*(?:°\s*([cf])|\bdeg\s*([cf]))\b",
    re.I,
)
RES_RE = re.compile(
    r"(\d+(?:\.\d+)?)(?:\s*(?:to|-|–)\s*(\d+(?:\.\d+)?))?\s*(mω|kω|ω|mohm|kohm|ohms?)",
    re.I,
)
VOLT_RE = re.compile(
    r"(\d+(?:\.\d+)?)(?:\s*(?:to|-|–)\s*(\d+(?:\.\d+)?))?\s*(mvpp|vpp|mv|v)\b",
    re.I,
)
FREQ_RE = re.compile(
    r"(\d+(?:\.\d+)?)(?:\s*(?:to|-|–)\s*(\d+(?:\.\d+)?))?\s*(khz|hz)\b",
    re.I,
)


def _convert_pair(low: float, high: float | None, fn, digits: int = 2) -> float | list[float]:
    if high is None:
        return round(fn(low), digits)
    return [round(fn(low), digits), round(fn(high), digits)]


class UnitNormalizer:
    def normalize_specs(self, specs: dict[str, Any]) -> dict[str, Any]:
        normalized: dict[str, Any] = {}
        for key, raw in specs.items():
            if key == "normalized_units" or not isinstance(raw, str) or not raw.strip():
                continue
            cleaned = raw.replace(",", "")

            # Pressure: kPa <-> PSI (plus MPa, bar, inHg)
            m_p = PRESSURE_RE.search(cleaned)
            if m_p:
                lo = float(m_p.group(1))
                hi = float(m_p.group(2)) if m_p.group(2) else None
                u = m_p.group(3).lower()
                to_kpa = (
                    (lambda v: v)
                    if u == "kpa"
                    else (lambda v: v * 1000.0)
                    if u == "mpa"
                    else (lambda v: v * 100.0)
                    if u == "bar"
                    else (lambda v: v * 6.89476)
                    if u == "psi"
                    else (lambda v: v * 3.38639)
                )
                si_val = _convert_pair(lo, hi, to_kpa, 1)
                imp_val = _convert_pair(lo, hi, lambda v: to_kpa(v) * 0.145038, 1)
                normalized[key] = {
                    "quantity": "pressure",
                    "value": si_val,
                    "unit": "kPa",
                    "si_value": si_val,
                    "si_unit": "kPa",
                    "imperial_value": imp_val,
                    "imperial_unit": "psi",
                    "original": raw,
                }
                continue

            # Temperature: °C <-> °F
            m_t = TEMP_RE.search(cleaned)
            if m_t:
                lo = float(m_t.group(1))
                hi = float(m_t.group(2)) if m_t.group(2) else None
                u = (m_t.group(3) or m_t.group(4)).lower()
                to_c = (lambda v: v) if u == "c" else (lambda v: (v - 32.0) * 5.0 / 9.0)
                to_f = (lambda v: v) if u == "f" else (lambda v: v * 9.0 / 5.0 + 32.0)
                si_val = _convert_pair(lo, hi, to_c, 1)
                imp_val = _convert_pair(lo, hi, to_f, 1)
                normalized[key] = {
                    "quantity": "temperature",
                    "value": si_val,
                    "unit": "°C",
                    "si_value": si_val,
                    "si_unit": "°C",
                    "imperial_value": imp_val,
                    "imperial_unit": "°F",
                    "original": raw,
                }
                continue

            # Resistance
            m_r = RES_RE.search(cleaned)
            if m_r:
                lo = float(m_r.group(1))
                hi = float(m_r.group(2)) if m_r.group(2) else None
                u = m_r.group(3).lower()
                mult = 1_000_000.0 if u.startswith("m") else 1000.0 if u.startswith("k") else 1.0
                si_val = _convert_pair(lo, hi, lambda v: v * mult, 2)
                normalized[key] = {
                    "quantity": "resistance",
                    "value": si_val,
                    "unit": "Ω",
                    "si_value": si_val,
                    "si_unit": "Ω",
                    "original": raw,
                }
                continue

            # Voltage
            m_v = VOLT_RE.search(cleaned)
            if m_v:
                lo = float(m_v.group(1))
                hi = float(m_v.group(2)) if m_v.group(2) else None
                u = m_v.group(3).lower()
                is_m = u.startswith("m")
                unit_v = "Vpp" if u.endswith("pp") else "V"
                si_val = _convert_pair(lo, hi, lambda v: v * 0.001 if is_m else v, 3)
                normalized[key] = {
                    "quantity": "voltage",
                    "value": si_val,
                    "unit": unit_v,
                    "si_value": si_val,
                    "si_unit": unit_v,
                    "original": raw,
                }
                continue

            # Frequency
            m_f = FREQ_RE.search(cleaned)
            if m_f:
                lo = float(m_f.group(1))
                hi = float(m_f.group(2)) if m_f.group(2) else None
                u = m_f.group(3).lower()
                si_val = _convert_pair(lo, hi, lambda v: v * 1000.0 if u == "khz" else v, 2)
                normalized[key] = {
                    "quantity": "frequency",
                    "value": si_val,
                    "unit": "Hz",
                    "si_value": si_val,
                    "si_unit": "Hz",
                    "original": raw,
                }
        return normalized
