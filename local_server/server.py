#!/usr/bin/env python3
"""
Local Disk & SQLite Storage Server for DSAR & AI Policy Auditor.

Zero external dependencies (Python 3 standard library only).
Receives real-time audit metadata, frozen single-file HTML proofs, archived PDF proofs,
and queue state from the Chrome Extension, storing everything cleanly on disk under:
  local_data/
    audits.db                  - SQLite database for SQL/Python/Pandas analysis
    summary.csv                - Live-updated flat CSV summary (one row per domain)
    proofs/<domain>/           - Per-domain frozen .html proofs, .pdf proofs, robots.txt,
                                 llms.txt, proof-manifest.json, and analysis.json
"""

from __future__ import annotations

import argparse
import base64
import csv
import json
import os
import re
import sqlite3
import threading
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DATA_DIR = REPO_ROOT / "local_data"
DB_LOCK = threading.Lock()


def slugify(text: str, max_len: int = 48) -> str:
    cleaned = re.sub(r"[^a-z0-9]+", "-", (text or "").lower()).strip("-")
    return (cleaned or "page")[:max_len]


def get_proof_html_filename(page: dict[str, Any], index: int) -> str:
    slug = slugify(page.get("pageTitle") or page.get("finalUrl") or "page", 40)
    role = page.get("role") or "other"
    return f"{index + 1:02d}_{role}_{slug}.html"


class LocalAuditStore:
    def __init__(self, data_dir: Path) -> None:
        self.data_dir = data_dir
        self.proofs_dir = data_dir / "proofs"
        self.db_path = data_dir / "audits.db"
        self.summary_csv_path = data_dir / "summary.csv"
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.proofs_dir.mkdir(parents=True, exist_ok=True)
        self._init_db()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path))
        conn.row_factory = sqlite3.Row
        return conn

    def _init_db(self) -> None:
        with DB_LOCK, self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS audits (
                    id TEXT PRIMARY KEY,
                    broker_name TEXT NOT NULL,
                    primary_domain TEXT NOT NULL,
                    entry_url TEXT NOT NULL,
                    status TEXT NOT NULL,
                    review_status TEXT NOT NULL,
                    created_at_utc TEXT NOT NULL,
                    updated_at_utc TEXT NOT NULL,
                    page_access_status TEXT,
                    dsar_assistance_status TEXT,
                    captured_page_count INTEGER DEFAULT 0,
                    captured_pdf_count INTEGER DEFAULT 0,
                    raw_json TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_audits_domain ON audits(primary_domain);
                CREATE INDEX IF NOT EXISTS idx_audits_status ON audits(status);

                CREATE TABLE IF NOT EXISTS captured_pages (
                    id TEXT PRIMARY KEY,
                    audit_id TEXT NOT NULL,
                    role TEXT NOT NULL,
                    final_url TEXT NOT NULL,
                    page_title TEXT,
                    captured_at_utc TEXT NOT NULL,
                    depth INTEGER,
                    discovered_from_url TEXT,
                    html_sha256 TEXT NOT NULL,
                    html_filename TEXT,
                    html_disk_path TEXT,
                    word_count INTEGER DEFAULT 0,
                    FOREIGN KEY (audit_id) REFERENCES audits(id) ON DELETE CASCADE
                );
                CREATE INDEX IF NOT EXISTS idx_pages_audit ON captured_pages(audit_id);

                CREATE TABLE IF NOT EXISTS captured_pdfs (
                    id TEXT PRIMARY KEY,
                    audit_id TEXT NOT NULL,
                    role TEXT NOT NULL,
                    url TEXT NOT NULL,
                    filename TEXT NOT NULL,
                    captured_at_utc TEXT NOT NULL,
                    sha256 TEXT NOT NULL,
                    byte_length INTEGER DEFAULT 0,
                    pdf_disk_path TEXT,
                    FOREIGN KEY (audit_id) REFERENCES audits(id) ON DELETE CASCADE
                );
                CREATE INDEX IF NOT EXISTS idx_pdfs_audit ON captured_pdfs(audit_id);

                CREATE TABLE IF NOT EXISTS queue_items (
                    id TEXT PRIMARY KEY,
                    broker_name TEXT NOT NULL,
                    primary_domain TEXT NOT NULL,
                    entry_url TEXT NOT NULL,
                    status TEXT NOT NULL,
                    audit_id TEXT,
                    attention_reason TEXT,
                    updated_at_utc TEXT NOT NULL,
                    raw_json TEXT NOT NULL
                );
                """
            )

    def _broker_dir(self, primary_domain: str) -> Path:
        folder = self.proofs_dir / slugify(primary_domain, 64)
        folder.mkdir(parents=True, exist_ok=True)
        return folder

    def upsert_audit(self, audit: dict[str, Any]) -> dict[str, Any]:
        audit_id = audit["id"]
        primary_domain = audit.get("primaryDomain") or "unknown"
        broker_dir = self._broker_dir(primary_domain)

        runs = audit.get("analysisRuns") or []
        latest_run = runs[-1] if runs else None
        if latest_run and audit.get("latestAnalysisRunId"):
            for r in runs:
                if r.get("id") == audit.get("latestAnalysisRunId"):
                    latest_run = r
                    break

        human = audit.get("humanOverride") or {}
        pa_status = human.get("pageAccessStatusOverride") or (
            (latest_run or {}).get("pageAccess", {}).get("status")
        )
        dsar_status = human.get("dsarAssistanceStatusOverride") or (
            (latest_run or {}).get("dsarAssistance", {}).get("status")
        )

        pages = audit.get("capturedPages") or []
        pdfs = audit.get("capturedPdfs") or []

        # Write robots.txt and llms.txt if present
        robots = audit.get("robotsTxt") or {}
        if robots.get("present") and robots.get("rawText"):
            (broker_dir / "robots.txt").write_text(robots["rawText"], encoding="utf-8")
        llms = audit.get("llmsTxt") or {}
        if llms.get("present") and llms.get("rawText"):
            (broker_dir / "llms.txt").write_text(llms["rawText"], encoding="utf-8")

        # Write manifest and analysis JSON
        manifest_pages = []
        for idx, p in enumerate(pages):
            fname = get_proof_html_filename(p, idx)
            fpath = broker_dir / fname
            manifest_pages.append(
                {
                    "pageId": p.get("id"),
                    "role": p.get("role"),
                    "filename": fname if fpath.exists() else None,
                    "requestedUrl": p.get("requestedUrl"),
                    "finalUrl": p.get("finalUrl"),
                    "pageTitle": p.get("pageTitle"),
                    "capturedAtUtc": p.get("capturedAtUtc"),
                    "depth": p.get("depth"),
                    "discoveredFromUrl": p.get("discoveredFromUrl"),
                    "htmlSha256": p.get("htmlSha256"),
                    "htmlByteLength": p.get("htmlByteLength"),
                    "captureMethod": p.get("captureMethod"),
                }
            )

        manifest_pdfs = []
        for pdf in pdfs:
            fname = pdf.get("filename") or f"{pdf.get('id')}.pdf"
            fpath = broker_dir / fname
            manifest_pdfs.append(
                {
                    "pdfId": pdf.get("id"),
                    "role": pdf.get("role"),
                    "filename": fname if fpath.exists() else None,
                    "url": pdf.get("url"),
                    "title": pdf.get("title"),
                    "sourcePageUrl": pdf.get("sourcePageUrl"),
                    "capturedAtUtc": pdf.get("capturedAtUtc"),
                    "sha256": pdf.get("sha256"),
                    "byteLength": pdf.get("byteLength"),
                }
            )

        (broker_dir / "proof-manifest.json").write_text(
            json.dumps(
                {
                    "schemaVersion": "1.1.0",
                    "auditId": audit_id,
                    "brokerName": audit.get("brokerName"),
                    "primaryDomain": primary_domain,
                    "entryUrl": audit.get("entryUrl"),
                    "createdAtUtc": audit.get("createdAtUtc"),
                    "updatedAtUtc": audit.get("updatedAtUtc"),
                    "pages": manifest_pages,
                    "pdfs": manifest_pdfs,
                },
                indent=2,
            ),
            encoding="utf-8",
        )

        (broker_dir / "analysis.json").write_text(
            json.dumps(
                {
                    "auditId": audit_id,
                    "brokerName": audit.get("brokerName"),
                    "primaryDomain": primary_domain,
                    "status": audit.get("status"),
                    "attentionReasons": audit.get("attentionReasons") or [],
                    "humanOverride": human,
                    "analysisRuns": runs,
                },
                indent=2,
            ),
            encoding="utf-8",
        )

        with DB_LOCK, self._connect() as conn:
            conn.execute(
                """
                INSERT INTO audits (
                    id, broker_name, primary_domain, entry_url, status, review_status,
                    created_at_utc, updated_at_utc, page_access_status, dsar_assistance_status,
                    captured_page_count, captured_pdf_count, raw_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    broker_name=excluded.broker_name,
                    primary_domain=excluded.primary_domain,
                    entry_url=excluded.entry_url,
                    status=excluded.status,
                    review_status=excluded.review_status,
                    updated_at_utc=excluded.updated_at_utc,
                    page_access_status=excluded.page_access_status,
                    dsar_assistance_status=excluded.dsar_assistance_status,
                    captured_page_count=excluded.captured_page_count,
                    captured_pdf_count=excluded.captured_pdf_count,
                    raw_json=excluded.raw_json
                """,
                (
                    audit_id,
                    audit.get("brokerName") or primary_domain,
                    primary_domain,
                    audit.get("entryUrl") or "",
                    audit.get("status") or "pending",
                    human.get("reviewStatus") or "unreviewed",
                    audit.get("createdAtUtc") or "",
                    audit.get("updatedAtUtc") or "",
                    pa_status,
                    dsar_status,
                    len(pages),
                    len(pdfs),
                    json.dumps(audit),
                ),
            )

            conn.execute("DELETE FROM captured_pages WHERE audit_id = ?", (audit_id,))
            for idx, p in enumerate(pages):
                fname = get_proof_html_filename(p, idx)
                fpath = broker_dir / fname
                conn.execute(
                    """
                    INSERT OR REPLACE INTO captured_pages (
                        id, audit_id, role, final_url, page_title, captured_at_utc,
                        depth, discovered_from_url, html_sha256, html_filename, html_disk_path, word_count
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        p.get("id"),
                        audit_id,
                        p.get("role") or "other",
                        p.get("finalUrl") or "",
                        p.get("pageTitle") or "",
                        p.get("capturedAtUtc") or "",
                        p.get("depth"),
                        p.get("discoveredFromUrl"),
                        p.get("htmlSha256") or "",
                        fname,
                        str(fpath) if fpath.exists() else None,
                        p.get("wordCount") or 0,
                    ),
                )

            conn.execute("DELETE FROM captured_pdfs WHERE audit_id = ?", (audit_id,))
            for pdf in pdfs:
                fname = pdf.get("filename") or f"{pdf.get('id')}.pdf"
                fpath = broker_dir / fname
                conn.execute(
                    """
                    INSERT OR REPLACE INTO captured_pdfs (
                        id, audit_id, role, url, filename, captured_at_utc, sha256, byte_length, pdf_disk_path
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        pdf.get("id"),
                        audit_id,
                        pdf.get("role") or "other",
                        pdf.get("url") or "",
                        fname,
                        pdf.get("capturedAtUtc") or "",
                        pdf.get("sha256") or "",
                        pdf.get("byteLength") or 0,
                        str(fpath) if fpath.exists() else None,
                    ),
                )

        self._regenerate_summary_csv()
        return {"auditId": audit_id, "brokerDir": str(broker_dir)}

    def save_html_proof(self, payload: dict[str, Any]) -> dict[str, Any]:
        primary_domain = payload.get("primaryDomain") or "unknown"
        filename = payload.get("filename") or f"{payload.get('pageId', 'page')}.html"
        html = payload.get("html") or ""
        broker_dir = self._broker_dir(primary_domain)
        out_path = broker_dir / Path(filename).name
        out_path.write_text(html, encoding="utf-8")

        page_id = payload.get("pageId")
        if page_id:
            with DB_LOCK, self._connect() as conn:
                conn.execute(
                    "UPDATE captured_pages SET html_filename = ?, html_disk_path = ? WHERE id = ?",
                    (out_path.name, str(out_path), page_id),
                )
        return {"path": str(out_path), "bytes": len(html.encode("utf-8"))}

    def save_pdf_proof(self, payload: dict[str, Any]) -> dict[str, Any]:
        primary_domain = payload.get("primaryDomain") or "unknown"
        filename = payload.get("filename") or f"{payload.get('pdfId', 'document')}.pdf"
        b64 = payload.get("base64Data") or ""
        raw_bytes = base64.b64decode(b64)
        broker_dir = self._broker_dir(primary_domain)
        out_path = broker_dir / Path(filename).name
        out_path.write_bytes(raw_bytes)

        pdf_id = payload.get("pdfId")
        if pdf_id:
            with DB_LOCK, self._connect() as conn:
                conn.execute(
                    "UPDATE captured_pdfs SET pdf_disk_path = ? WHERE id = ?",
                    (str(out_path), pdf_id),
                )
        return {"path": str(out_path), "bytes": len(raw_bytes)}

    def sync_queue(self, items: list[dict[str, Any]]) -> dict[str, Any]:
        with DB_LOCK, self._connect() as conn:
            conn.execute("DELETE FROM queue_items")
            for item in items:
                conn.execute(
                    """
                    INSERT OR REPLACE INTO queue_items (
                        id, broker_name, primary_domain, entry_url, status, audit_id,
                        attention_reason, updated_at_utc, raw_json
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        item.get("id"),
                        item.get("brokerName") or "",
                        item.get("primaryDomain") or "",
                        item.get("entryUrl") or "",
                        item.get("status") or "queued",
                        item.get("auditId"),
                        item.get("attentionReason"),
                        item.get("updatedAtUtc") or "",
                        json.dumps(item),
                    ),
                )
        return {"queueCount": len(items)}

    def delete_audit(self, audit_id: str) -> None:
        with DB_LOCK, self._connect() as conn:
            conn.execute("DELETE FROM captured_pages WHERE audit_id = ?", (audit_id,))
            conn.execute("DELETE FROM captured_pdfs WHERE audit_id = ?", (audit_id,))
            conn.execute("DELETE FROM audits WHERE id = ?", (audit_id,))
        self._regenerate_summary_csv()

    def stats(self) -> dict[str, Any]:
        with DB_LOCK, self._connect() as conn:
            audit_count = conn.execute("SELECT COUNT(*) FROM audits").fetchone()[0]
            page_count = conn.execute("SELECT COUNT(*) FROM captured_pages").fetchone()[0]
            pdf_count = conn.execute("SELECT COUNT(*) FROM captured_pdfs").fetchone()[0]
            queue_count = conn.execute("SELECT COUNT(*) FROM queue_items").fetchone()[0]
        return {
            "status": "ok",
            "dataDir": str(self.data_dir),
            "dbPath": str(self.db_path),
            "auditCount": audit_count,
            "pageCount": page_count,
            "pdfCount": pdf_count,
            "queueCount": queue_count,
            "serverTimeUtc": datetime.now(timezone.utc).isoformat(),
        }

    def _regenerate_summary_csv(self) -> None:
        with DB_LOCK, self._connect() as conn:
            rows = conn.execute(
                "SELECT raw_json FROM audits ORDER BY updated_at_utc DESC"
            ).fetchall()

        headers = [
            "audit_id",
            "broker_name",
            "primary_domain",
            "entry_url",
            "audit_status",
            "updated_at_utc",
            "captured_page_count",
            "captured_pdf_count",
            "robots_txt_present",
            "robots_blocked_ai_bots",
            "robots_dsar_paths_blocked",
            "llms_txt_present",
            "access_challenge_vendor",
            "dsar_form_captcha",
            "dsar_portal_vendor",
            "llm_model",
            "page_access_status",
            "dsar_assistance_status",
            "authorized_agent_allowed",
            "automated_dsar_prohibited",
            "gpc_recognized",
            "review_status",
            "attention_reasons",
        ]

        tmp_path = self.summary_csv_path.with_suffix(".csv.tmp")
        with tmp_path.open("w", encoding="utf-8", newline="") as f:
            writer = csv.writer(f)
            writer.writerow(headers)
            for row in rows:
                audit = json.loads(row["raw_json"])
                runs = audit.get("analysisRuns") or []
                run = runs[-1] if runs else None
                robots = audit.get("robotsTxt") or {}
                llms = audit.get("llmsTxt") or {}
                human = audit.get("humanOverride") or {}
                writer.writerow(
                    [
                        audit.get("id", ""),
                        audit.get("brokerName", ""),
                        audit.get("primaryDomain", ""),
                        audit.get("entryUrl", ""),
                        audit.get("status", ""),
                        audit.get("updatedAtUtc", ""),
                        len(audit.get("capturedPages") or []),
                        len(audit.get("capturedPdfs") or []),
                        bool(robots.get("present")),
                        "; ".join(robots.get("blockedAiBots") or []),
                        "; ".join(robots.get("dsarPathsBlocked") or []),
                        bool(llms.get("present")),
                        audit.get("accessChallengeVendor", "none"),
                        bool(audit.get("dsarFormCaptcha")),
                        audit.get("dsarPortalVendor", "none"),
                        (run or {}).get("model", ""),
                        human.get("pageAccessStatusOverride")
                        or (run or {}).get("pageAccess", {}).get("status", ""),
                        human.get("dsarAssistanceStatusOverride")
                        or (run or {}).get("dsarAssistance", {}).get("status", ""),
                        (run or {}).get("dsarAssistance", {}).get("authorizedAgentAllowed", ""),
                        (run or {}).get("dsarAssistance", {}).get("automatedDsarSubmissionProhibited", ""),
                        (run or {}).get("dsarAssistance", {}).get("gpcRecognized", ""),
                        human.get("reviewStatus", "unreviewed"),
                        "; ".join(audit.get("attentionReasons") or []),
                    ]
                )
        os.replace(tmp_path, self.summary_csv_path)


def make_handler(store: LocalAuditStore):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:
            # Concise structured console logging
            print(f"[{datetime.now().strftime('%H:%M:%S')}] {self.command} {self.path} -> {args[1] if len(args) > 1 else ''}")

        def _send_json(self, code: int, payload: dict[str, Any]) -> None:
            body = json.dumps(payload).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.end_headers()
            self.wfile.write(body)

        def do_OPTIONS(self) -> None:
            self.send_response(204)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.end_headers()

        def _read_json(self) -> Any:
            length = int(self.headers.get("Content-Length") or "0")
            raw = self.rfile.read(length) if length > 0 else b"{}"
            return json.loads(raw.decode("utf-8"))

        def do_GET(self) -> None:
            parsed = urlparse(self.path)
            if parsed.path in ("/api/health", "/health", "/"):
                self._send_json(200, store.stats())
                return
            self._send_json(404, {"error": "Not found"})

        def do_POST(self) -> None:
            parsed = urlparse(self.path)
            try:
                body = self._read_json()
                if parsed.path == "/api/sync/audit":
                    res = store.upsert_audit(body["audit"])
                    self._send_json(200, {"ok": True, **res})
                    return
                if parsed.path == "/api/sync/html":
                    res = store.save_html_proof(body)
                    self._send_json(200, {"ok": True, **res})
                    return
                if parsed.path == "/api/sync/pdf":
                    res = store.save_pdf_proof(body)
                    self._send_json(200, {"ok": True, **res})
                    return
                if parsed.path == "/api/sync/queue":
                    res = store.sync_queue(body.get("items") or [])
                    self._send_json(200, {"ok": True, **res})
                    return
                self._send_json(404, {"ok": False, "error": "Unknown endpoint"})
            except Exception as exc:
                self._send_json(500, {"ok": False, "error": str(exc)})

        def do_DELETE(self) -> None:
            parsed = urlparse(self.path)
            if parsed.path.startswith("/api/sync/audit/"):
                audit_id = parsed.path.split("/api/sync/audit/", 1)[1]
                store.delete_audit(audit_id)
                self._send_json(200, {"ok": True, "deleted": audit_id})
                return
            self._send_json(404, {"ok": False, "error": "Not found"})

    return Handler


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Local SQLite & Disk Proof Storage Server for DSAR & AI Policy Auditor."
    )
    parser.add_argument("--host", default="127.0.0.1", help="Bind host (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8787, help="Bind port (default: 8787)")
    parser.add_argument(
        "--data-dir",
        type=Path,
        default=DEFAULT_DATA_DIR,
        help="Directory for audits.db, summary.csv, and frozen HTML/PDF proofs",
    )
    args = parser.parse_args()

    store = LocalAuditStore(args.data_dir)
    server = ThreadingHTTPServer((args.host, args.port), make_handler(store))
    print(f"DSAR Local Storage Server listening on http://{args.host}:{args.port}")
    print(f"Data directory: {store.data_dir}")
    print("Press Ctrl+C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down local storage server.")
        server.server_close()


if __name__ == "__main__":
    main()
