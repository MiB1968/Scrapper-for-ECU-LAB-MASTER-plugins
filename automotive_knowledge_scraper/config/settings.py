"""Central configuration for AutoElectric Lab Pro Knowledge Scraper."""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

PACKAGE_ROOT = Path(__file__).resolve().parent.parent
CONFIG_DIR = PACKAGE_ROOT / "config"
SCHEMAS_DIR = PACKAGE_ROOT / "schemas"
OUTPUT_DIR = PACKAGE_ROOT / "output"
LOGS_DIR = PACKAGE_ROOT / "logs"
DATA_DB_PATH = OUTPUT_DIR / "automotive_knowledge.db"


@dataclass
class ScraperSettings:
    user_agent: str = "AutoElectricLabProBot/1.0 (+https://autoelectriclab.pro/responsible-scraper)"
    default_requests_per_second: float = 0.5
    default_crawl_delay_sec: float = 2.0
    request_timeout_sec: float = 15.0
    max_retries: int = 3
    backoff_base_sec: float = 2.0
    respect_robots_txt: bool = True
    offline_mode: bool = False
    db_path: Path = DATA_DB_PATH
    schemas_dir: Path = SCHEMAS_DIR
    output_dir: Path = OUTPUT_DIR
    logs_dir: Path = LOGS_DIR
    source_registry_path: Path = field(default_factory=lambda: CONFIG_DIR / "source_registry.json")

    def load_source_registry(self) -> list[dict[str, Any]]:
        if not self.source_registry_path.exists():
            return []
        return json.loads(self.source_registry_path.read_text(encoding="utf-8"))
