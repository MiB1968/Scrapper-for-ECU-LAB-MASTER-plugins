"""Domain-specific adaptive rate limiter with Crawl-delay and HTTP 429 Retry-After support."""

from __future__ import annotations

import asyncio
import time
from dataclasses import dataclass
from typing import Optional


@dataclass
class DomainRateConfig:
    requests_per_second: float = 0.5
    crawl_delay_sec: Optional[float] = None
    backoff_multiplier: float = 1.0


class DomainRateLimiter:
    def __init__(self, default_rps: float = 0.5, default_delay: float = 2.0) -> None:
        self.default_rps = max(default_rps, 0.05)
        self.default_delay = max(default_delay, 0.25)
        self._configs: dict[str, DomainRateConfig] = {}
        self._last_request_ts: dict[str, float] = {}
        self._retry_after_until: dict[str, float] = {}

    def configure_domain(self, domain: str, rps: float, crawl_delay: Optional[float] = None) -> None:
        self._configs[domain.lower()] = DomainRateConfig(
            requests_per_second=max(rps, 0.05),
            crawl_delay_sec=crawl_delay,
        )

    def register_retry_after(self, domain: str, retry_after_sec: float) -> None:
        key = domain.lower()
        cfg = self._configs.setdefault(key, DomainRateConfig(self.default_rps, self.default_delay))
        cfg.backoff_multiplier = min(cfg.backoff_multiplier * 2.0, 16.0)
        self._retry_after_until[key] = time.monotonic() + max(retry_after_sec, 1.0)

    def register_success(self, domain: str) -> None:
        key = domain.lower()
        if key in self._configs and self._configs[key].backoff_multiplier > 1.0:
            self._configs[key].backoff_multiplier = max(1.0, self._configs[key].backoff_multiplier * 0.8)

    def required_delay_sec(self, domain: str, robots_crawl_delay: Optional[float] = None) -> float:
        key = domain.lower()
        cfg = self._configs.get(key, DomainRateConfig(self.default_rps, self.default_delay))
        rps_interval = 1.0 / cfg.requests_per_second
        base = max(rps_interval, cfg.crawl_delay_sec or 0.0, robots_crawl_delay or 0.0)
        return base * cfg.backoff_multiplier

    async def acquire(self, domain: str, robots_crawl_delay: Optional[float] = None) -> float:
        key = domain.lower()
        now = time.monotonic()
        wait_sec = 0.0

        retry_until = self._retry_after_until.get(key, 0.0)
        if retry_until > now:
            wait_sec = max(wait_sec, retry_until - now)

        last_ts = self._last_request_ts.get(key)
        min_gap = self.required_delay_sec(key, robots_crawl_delay)
        if last_ts is not None:
            elapsed = now - last_ts
            if elapsed < min_gap:
                wait_sec = max(wait_sec, min_gap - elapsed)

        if wait_sec > 0:
            await asyncio.sleep(wait_sec)

        self._last_request_ts[key] = time.monotonic()
        return wait_sec
