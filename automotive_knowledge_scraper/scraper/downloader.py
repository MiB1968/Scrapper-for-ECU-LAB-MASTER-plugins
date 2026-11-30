"""Conditional HTTP downloader supporting ETag, Last-Modified, 429 Retry-After, and SSRF protection."""

from __future__ import annotations

import ipaddress
import socket
from dataclasses import dataclass
from typing import Optional
from urllib.parse import urlparse

import httpx
from tenacity import AsyncRetrying, retry_if_exception_type, stop_after_attempt, wait_exponential

from automotive_knowledge_scraper.storage.cache_manager import CacheManager


class TransientHttpError(Exception):
    """Raised on transient network or HTTP 5xx/429 responses."""


@dataclass
class DownloadResult:
    url: str
    status_code: int
    content: Optional[str]
    etag: Optional[str]
    last_modified: Optional[str]
    from_cache: bool = False
    retry_after_sec: Optional[float] = None


def assert_public_http_url(url: str) -> str:
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError(f"Unsupported or invalid URL: {url}")
    host = parsed.hostname.lower()
    if host in ("localhost", "metadata.google.internal") or host.endswith((".local", ".internal")):
        raise ValueError(f"Blocked internal host: {host}")
    for _, _, _, _, sockaddr in socket.getaddrinfo(host, None):
        ip = ipaddress.ip_address(sockaddr[0])
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast:
            raise ValueError(f"Blocked non-public IP {ip} for host {host}")
    return host


class ConditionalDownloader:
    def __init__(self, user_agent: str, cache: CacheManager, timeout_sec: float = 15.0, max_retries: int = 3) -> None:
        self.user_agent = user_agent
        self.cache = cache
        self.timeout_sec = timeout_sec
        self.max_retries = max_retries

    async def fetch(self, url: str) -> DownloadResult:
        assert_public_http_url(url)
        cached = self.cache.get(url)
        headers = {
            "User-Agent": self.user_agent,
            "Accept": "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
        }
        if cached and cached.etag:
            headers["If-None-Match"] = cached.etag
        if cached and cached.last_modified:
            headers["If-Modified-Since"] = cached.last_modified

        async for attempt in AsyncRetrying(
            stop=stop_after_attempt(self.max_retries),
            wait=wait_exponential(multiplier=1.5, min=2, max=30),
            retry=retry_if_exception_type((httpx.TransportError, TransientHttpError)),
            reraise=True,
        ):
            with attempt:
                async with httpx.AsyncClient(timeout=self.timeout_sec, follow_redirects=True) as client:
                    resp = await client.get(url, headers=headers)

                if resp.status_code == 304:
                    return DownloadResult(
                        url=url,
                        status_code=304,
                        content=None,
                        etag=cached.etag if cached else None,
                        last_modified=cached.last_modified if cached else None,
                        from_cache=True,
                    )

                if resp.status_code == 429:
                    retry_after = float(resp.headers.get("Retry-After", "30"))
                    return DownloadResult(
                        url=url,
                        status_code=429,
                        content=None,
                        etag=None,
                        last_modified=None,
                        retry_after_sec=retry_after,
                    )

                if resp.status_code >= 500:
                    raise TransientHttpError(f"HTTP {resp.status_code}")

                resp.raise_for_status()
                etag = resp.headers.get("ETag")
                last_mod = resp.headers.get("Last-Modified")
                self.cache.put(url, etag=etag, last_modified=last_mod, content_length=len(resp.text))
                return DownloadResult(
                    url=url,
                    status_code=resp.status_code,
                    content=resp.text,
                    etag=etag,
                    last_modified=last_mod,
                )

        raise RuntimeError(f"Failed to download {url}")
