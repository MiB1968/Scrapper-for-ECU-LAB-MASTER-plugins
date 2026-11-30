"""Robots.txt compliance manager with Crawl-delay extraction and per-domain caching."""

from __future__ import annotations

import logging
import urllib.robotparser
from dataclasses import dataclass
from typing import Optional
from urllib.parse import urlparse

import httpx

logger = logging.getLogger(__name__)


@dataclass
class RobotsDecision:
    domain: str
    allowed: bool
    crawl_delay: Optional[float]
    robots_url: str
    reason: str


class RobotsManager:
    def __init__(self, user_agent: str, timeout_sec: float = 10.0) -> None:
        self.user_agent = user_agent
        self.timeout_sec = timeout_sec
        self._cache: dict[str, tuple[urllib.robotparser.RobotFileParser, Optional[float]]] = {}

    def _robots_url(self, url: str) -> tuple[str, str]:
        parsed = urlparse(url)
        domain = (parsed.hostname or "").lower()
        return domain, f"{parsed.scheme}://{parsed.netloc}/robots.txt"

    def parse_robots_text(self, robots_text: str, robots_url: str) -> tuple[urllib.robotparser.RobotFileParser, Optional[float]]:
        parser = urllib.robotparser.RobotFileParser()
        parser.set_url(robots_url)
        parser.parse(robots_text.splitlines())
        delay = parser.crawl_delay(self.user_agent)
        if delay is None:
            delay = parser.crawl_delay("*")
        return parser, float(delay) if delay is not None else None

    async def check_url(self, url: str) -> RobotsDecision:
        domain, robots_url = self._robots_url(url)
        if not domain:
            return RobotsDecision(domain="", allowed=False, crawl_delay=None, robots_url=robots_url, reason="Invalid URL")

        if domain in self._cache:
            parser, delay = self._cache[domain]
            allowed = parser.can_fetch(self.user_agent, url)
            return RobotsDecision(
                domain=domain,
                allowed=allowed,
                crawl_delay=delay,
                robots_url=robots_url,
                reason="Allowed by cached robots.txt" if allowed else "Disallowed by cached robots.txt",
            )

        try:
            async with httpx.AsyncClient(timeout=self.timeout_sec, follow_redirects=True) as client:
                resp = await client.get(robots_url, headers={"User-Agent": self.user_agent})
            if resp.status_code == 200:
                parser, delay = self.parse_robots_text(resp.text, robots_url)
                self._cache[domain] = (parser, delay)
                allowed = parser.can_fetch(self.user_agent, url)
                return RobotsDecision(
                    domain=domain,
                    allowed=allowed,
                    crawl_delay=delay,
                    robots_url=robots_url,
                    reason="Allowed by robots.txt" if allowed else "Disallowed by robots.txt directive",
                )
            if resp.status_code in (401, 403):
                return RobotsDecision(
                    domain=domain,
                    allowed=False,
                    crawl_delay=None,
                    robots_url=robots_url,
                    reason=f"Halted: robots.txt returned HTTP {resp.status_code}",
                )
            # 404 or missing robots.txt — proceed conservatively with domain rate limits
            parser = urllib.robotparser.RobotFileParser()
            parser.parse([])
            self._cache[domain] = (parser, None)
            return RobotsDecision(
                domain=domain,
                allowed=True,
                crawl_delay=None,
                robots_url=robots_url,
                reason=f"No robots.txt (HTTP {resp.status_code}); conservative rate limit applied",
            )
        except Exception as exc:
            logger.warning("robots.txt fetch failed for %s: %s", domain, exc)
            return RobotsDecision(
                domain=domain,
                allowed=False,
                crawl_delay=None,
                robots_url=robots_url,
                reason=f"robots.txt unreachable ({exc}); halting crawl safely",
            )
