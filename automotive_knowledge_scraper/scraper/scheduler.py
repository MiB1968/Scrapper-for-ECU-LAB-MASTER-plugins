"""Domain-aware request scheduler balancing crawl tasks across domains."""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass


@dataclass
class ScheduledTask:
    job_id: str
    url: str
    domain: str
    record_type: str
    source_tier: str


class DomainScheduler:
    """Round-robin scheduler ensuring no single domain receives burst traffic."""

    def __init__(self) -> None:
        self._domain_queues: dict[str, deque[ScheduledTask]] = {}
        self._domain_order: deque[str] = deque()

    def push(self, task: ScheduledTask) -> None:
        domain = task.domain.lower()
        if domain not in self._domain_queues:
            self._domain_queues[domain] = deque()
            self._domain_order.append(domain)
        self._domain_queues[domain].append(task)

    def pop_next(self) -> ScheduledTask | None:
        while self._domain_order:
            domain = self._domain_order.popleft()
            q = self._domain_queues.get(domain)
            if q:
                task = q.popleft()
                if q:
                    self._domain_order.append(domain)
                else:
                    del self._domain_queues[domain]
                return task
        return None

    def __len__(self) -> int:
        return sum(len(q) for q in self._domain_queues.values())
