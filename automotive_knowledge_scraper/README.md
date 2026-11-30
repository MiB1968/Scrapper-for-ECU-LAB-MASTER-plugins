# AutoElectric Lab Pro — Automotive Technical Data Scraper & Local AI Knowledge Ingestion System

Modular Python 3.11+ automotive technical extraction, JSON Schema Draft 2020-12 validation, SQLite offline job queue, conflict auditing, and RAG indexing platform built for **AutoElectric Lab Pro**.

## Features

- **Responsible Crawling**: Checks `robots.txt`, honors `Crawl-delay`, enforces per-domain rate limits, handles HTTP `429` + `Retry-After`, caches `ETag` / `Last-Modified`, and blocks private/loopback SSRF targets.
- **Zero Fabrication**: Unavailable electrical specifications remain `null`—never guessed. Original units and measurement conditions are preserved alongside normalized SI units.
- **Strict JSON Schema Draft 2020-12 Validation**: Specialized schemas for Vehicle IDs, ECU Pinouts, Sensors (CKP, CMP, MAF, MAP, TPS, ECT, IAT, O2, FRP, APP), Oscilloscope Waveforms, Component Specs, DTCs, and Diagnostic Procedures.
- **Duplicate & Conflict Preservation**: Detects content duplicates via SHA-256 hashing and logs cross-source electrical discrepancies into `spec_conflicts` without silently overwriting OEM verified records.
- **Offline SQLite Job Queue**: Queue URLs offline, resume interrupted runs, retry transient errors, and export RAG-ready JSON / JSONL bundles.

## Installation

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

## Usage

```bash
# 1. Enqueue an authorized public technical source
python main.py enqueue "https://www.obd-codes.com/p0335" --type dtc_record --tier generic_guidance

# 2. Run queued jobs with robots.txt compliance & rate limiting
python main.py run-queue

# 3. Export validated JSON and RAG JSONL chunks
python main.py export

# 4. Query the local verified RAG knowledge base
python main.py query "2ZR-FE CKP sensor resistance and waveform"

# 5. Run automated Pytest suite
pytest -v tests/
```
