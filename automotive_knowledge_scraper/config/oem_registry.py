"""Strict OEM Registry allowlist and public-network URL security verification."""

from __future__ import annotations

import ipaddress
import socket
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlparse


@dataclass(frozen=True)
class OemRegistryCheck:
    allowed: bool
    reason: str
    entry: dict[str, Any] | None = None


def normalize_domain(raw: str) -> str:
    value = raw.strip().lower()
    if "://" in value:
        value = urlparse(value).hostname or ""
    if value.startswith("www."):
        value = value[4:]
    return value.rstrip(".")


class OemRegistry:
    def __init__(self, entries: list[dict[str, Any]]) -> None:
        self._entries: dict[str, dict[str, Any]] = {}
        for item in entries:
            domain = normalize_domain(str(item.get("domain", "")))
            if domain:
                self._entries[domain] = dict(item, domain=domain)

    def match_url(self, url: str) -> OemRegistryCheck:
        parsed = urlparse(url)
        if parsed.scheme not in ("http", "https") or not parsed.hostname:
            return OemRegistryCheck(False, "Only http:// and https:// URLs with a valid host are allowed.")

        host = normalize_domain(parsed.hostname)
        matched: dict[str, Any] | None = None
        for domain, entry in self._entries.items():
            if host == domain or host.endswith(f".{domain}"):
                if matched is None or len(domain) > len(matched["domain"]):
                    matched = entry

        if not matched:
            return OemRegistryCheck(
                False,
                f"Domain '{host}' is not registered in the Strict OEM Registry allowlist.",
            )
        if not matched.get("enabled", True):
            return OemRegistryCheck(
                False,
                f"Domain '{matched['domain']}' is currently disabled in the OEM Registry.",
                matched,
            )

        prefixes = matched.get("allowed_path_prefixes") or ["/"]
        path = parsed.path or "/"
        if not any(prefix == "/" or path.startswith(prefix) for prefix in prefixes):
            return OemRegistryCheck(
                False,
                f"Path '{path}' does not match allowed prefixes {prefixes} for '{matched['domain']}'.",
                matched,
            )

        return OemRegistryCheck(
            True,
            f"Authorized under OEM Registry entry '{matched['domain']}' ({matched.get('source_tier', 'oem_verified')}).",
            matched,
        )

    @staticmethod
    def is_public_ip(host: str) -> bool:
        lowered = host.strip().lower().strip("[]")
        if lowered in ("localhost", "127.0.0.1", "::1") or lowered.endswith(".local") or lowered.endswith(".internal"):
            return False
        try:
            ip = ipaddress.ip_address(lowered)
            return ip.is_global
        except ValueError:
            try:
                infos = socket.getaddrinfo(lowered, None)
                if not infos:
                    return False
                for info in infos:
                    addr = info[4][0]
                    ip = ipaddress.ip_address(addr)
                    if not ip.is_global:
                        return False
                return True
            except socket.gaierror:
                return True
