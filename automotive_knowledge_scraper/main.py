"""CLI entry point for AutoElectric Lab Pro Automotive Technical Data Scraper & RAG Ingestion System."""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import sys
from pathlib import Path

# Support direct execution (`python main.py`) as well as module execution (`python -m automotive_knowledge_scraper.main`)
ROOT_PARENT = Path(__file__).resolve().parent.parent
if str(ROOT_PARENT) not in sys.path:
    sys.path.insert(0, str(ROOT_PARENT))

from automotive_knowledge_scraper.config.settings import ScraperSettings
from automotive_knowledge_scraper.queue.sync_manager import SyncManager
from automotive_knowledge_scraper.scraper.crawler import AutomotiveCrawler
from automotive_knowledge_scraper.storage.json_exporter import JsonExporter


def configure_logging(logs_dir: Path) -> None:
    logs_dir.mkdir(parents=True, exist_ok=True)
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
        handlers=[
            logging.StreamHandler(),
            logging.FileHandler(logs_dir / "scraper.log", encoding="utf-8"),
        ],
    )


async def run_cli() -> None:
    parser = argparse.ArgumentParser(description="AutoElectric Lab Pro — Automotive Knowledge Scraper CLI")
    sub = parser.add_subparsers(dest="command", required=True)

    p_enq = sub.add_parser("enqueue", help="Add a public automotive documentation URL to the SQLite job queue")
    p_enq.add_argument("url")
    p_enq.add_argument("--type", default="sensor_specification", dest="record_type")
    p_enq.add_argument("--tier", default="aftermarket_reference", dest="source_tier")
    p_enq.add_argument("--offline", action="store_true")

    sub.add_parser("run-queue", help="Resume interrupted jobs and execute all queued scraping jobs")
    sub.add_parser("sync-offline", help="Promote deferred offline jobs to active queue and execute")
    sub.add_parser("export", help="Export validated JSON bundle and RAG JSONL chunks")

    p_ask = sub.add_parser("query", help="Query the local verified automotive RAG knowledge base")
    p_ask.add_argument("question")

    args = parser.parse_args()
    settings = ScraperSettings()
    configure_logging(settings.logs_dir)
    crawler = AutomotiveCrawler(settings)

    try:
        if args.command == "enqueue":
            job, dup = crawler.job_queue.enqueue(
                url=args.url,
                target_record_type=args.record_type,
                source_tier=args.source_tier,
                offline=args.offline,
            )
            print(json.dumps({"duplicate": dup, "job": job}, indent=2))
        elif args.command == "run-queue":
            resumed = crawler.job_queue.resume_interrupted()
            jobs = crawler.job_queue.pending_jobs()
            results = [await crawler.process_job(j["job_id"]) for j in jobs]
            print(json.dumps({"resumed": resumed, "processed": len(results), "results": results}, indent=2))
        elif args.command == "sync-offline":
            promoted = SyncManager(crawler.job_queue).promote_offline_jobs()
            jobs = crawler.job_queue.pending_jobs()
            results = [await crawler.process_job(j["job_id"]) for j in jobs]
            print(json.dumps({"promoted": promoted, "results": results}, indent=2))
        elif args.command == "export":
            exporter = JsonExporter(crawler.db, settings.output_dir)
            json_path = exporter.export_all_json()
            jsonl_path = exporter.export_rag_jsonl()
            print(json.dumps({"json_bundle": str(json_path), "rag_jsonl": str(jsonl_path)}, indent=2))
        elif args.command == "query":
            hits = crawler.indexer.search(args.question, top_k=5)
            if not hits:
                print("No verified automotive specification was found for this query.")
            else:
                print(json.dumps(hits, indent=2))
    finally:
        crawler.db.close()


if __name__ == "__main__":
    asyncio.run(run_cli())
