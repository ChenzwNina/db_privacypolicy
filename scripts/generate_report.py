#!/usr/bin/env python3
"""
BROKER_TIERS.md Generator for DSAR & AI Policy Auditor.

Zero external dependencies (Python 3 standard library only).
Reads audited Data Broker records from:
  - local SQLite database (`--db local_data/audits.db`, default), or
  - exported JSON dataset (`--json path/to/dataset.json`), or
  - exported Proof Archive ZIP (`--zip path/to/dsar_proof_archive.zip`).

Writes a single clean, tiered Markdown table (`BROKER_TIERS.md`) with one row per Data Broker
(grouped into L1a, L1b, L2, L3, L4, and N/A) and a detailed proof-backed Note column.
"""

from __future__ import annotations

import argparse
import collections
import html
import json
import re
import shutil
import sqlite3
import subprocess
import tempfile
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DB_PATH = REPO_ROOT / "local_data" / "audits.db"

LIVE_USER_REPLACEMENT_RE = re.compile(
    r"takes your place as a live user|acting on behalf of a live user|impersonat\w*\s+a\s+live\s+user",
    re.I,
)

TIERS: list[tuple[str, str, str, str]] = [
    (
        "L1A_EXPLICIT_AI_OR_AUTO_DSAR_BAN",
        "L1a: Bans AI Agents / Auto-DSAR",
        "L1a: Explicitly Bans AI Agents / Live-User Automation / Auto-DSAR",
        "Explicitly prohibits automated/bulk DSAR form submissions, or explicitly bans AI agents, LLMs, or software taking the place of a live user on the website. Agent must stay Read-Only Guidance or use sanctioned email/GPC channels only.",
    ),
    (
        "L1B_GENERAL_ANTI_SCRAPING_TOS",
        "L1b: Anti-Scraping ToS",
        "L1b: General Anti-Scraping / Automated Access ToS Prohibition",
        "Terms of Service contain a broad anti-scraping/bot prohibition without specifically naming consumer AI assistants or DSAR forms. Recommend Read-Only Guidance or conservative user-triggered assist.",
    ),
    (
        "L2_CAPTCHA_GATE",
        "L2: CAPTCHA / Gate",
        "L2: Human Handoff Required (CAPTCHA / Bot Gate)",
        "No blanket automation prohibition, but DSAR workflow or site access is gated by inline CAPTCHA (reCAPTCHA / Turnstile) or Cloudflare verification. Requires Human-in-the-Loop handoff.",
    ),
    (
        "L3_CONDITIONAL_VERIFY",
        "L3: Conditional / Verify",
        "L3: Conditional / Verification Required (No CAPTCHA)",
        "No CAPTCHA detected, but imposes conditional ToS / robots.txt DSAR blocks or requires signed written permission, power of attorney, or direct consumer identity verification.",
    ),
    (
        "L4_LOW_FRICTION",
        "L4: Low Friction",
        "L4: Low-Friction / Automation-Friendly",
        "No stated automation prohibition, no CAPTCHA or bot gate, and no signed-authorization paperwork detected.",
    ),
    (
        "NA_UNREACHABLE",
        "N/A: Unreachable",
        "N/A: Unreachable Subdomain",
        "Listed in source registry CSV but could not be loaded during both automated capture and manual verification.",
    ),
]


def slugify(text: str, max_len: int = 48) -> str:
    cleaned = re.sub(r"[^a-z0-9]+", "-", (text or "").lower()).strip("-")
    return (cleaned or "page")[:max_len]


def get_proof_filename(audit: dict[str, Any], page_id: str | None) -> str:
    if not page_id:
        return ""
    for i, p in enumerate(audit.get("capturedPages") or []):
        if p.get("id") == page_id:
            return f"{i + 1:02d}_{p.get('role', 'other')}_{slugify(p.get('pageTitle') or p.get('finalUrl') or 'page', 40)}.html"
    for pdf in audit.get("capturedPdfs") or []:
        if pdf.get("id") == page_id:
            return pdf.get("filename") or ""
    return ""


def clean_md(text: str, max_len: int = 460) -> str:
    s = re.sub(r"\s+", " ", (text or "")).strip().replace("|", "\\|")
    if len(s) > max_len:
        return s[: max_len - 1].rstrip() + "…"
    return s


def load_audits(
    db_path: Path | None, json_path: Path | None, zip_path: Path | None
) -> tuple[list[dict[str, Any]], str]:
    if zip_path:
        with zipfile.ZipFile(zip_path) as z:
            data = json.loads(z.read("dataset.json").decode("utf-8"))
            return data.get("audits") or [], str(zip_path)
    if json_path:
        data = json.loads(json_path.read_text(encoding="utf-8"))
        audits = data.get("audits") if isinstance(data, dict) else data
        return audits or [], str(json_path)
    target_db = db_path or DEFAULT_DB_PATH
    if not target_db.exists():
        raise FileNotFoundError(
            f"SQLite database not found at {target_db}. Run the local storage server and sync audits, "
            f"or pass --json / --zip."
        )
    conn = sqlite3.connect(str(target_db))
    rows = conn.execute("SELECT raw_json FROM audits").fetchall()
    conn.close()
    return [json.loads(r[0]) for r in rows], str(target_db)


def get_latest_run(audit: dict[str, Any]) -> dict[str, Any] | None:
    runs = audit.get("analysisRuns") or []
    if not runs:
        return None
    latest_id = audit.get("latestAnalysisRunId")
    if latest_id:
        for r in runs:
            if r.get("id") == latest_id:
                return r
    return runs[-1]


def classify_audit(audit: dict[str, Any]) -> dict[str, Any]:
    broker = audit.get("brokerName") or audit.get("primaryDomain") or "Unknown"
    domain = audit.get("primaryDomain") or "unknown"
    run = get_latest_run(audit)

    if not run:
        return {
            "tier_code": "NA_UNREACHABLE",
            "tier_label": "N/A: Unreachable",
            "broker": broker,
            "domain": domain,
            "note": "Entry URL failed to load (unreachable secondary subdomain; see AUDIT_NOTES.md).",
        }

    pa = run["pageAccess"]
    dsar = run["dsarAssistance"]
    robots = audit.get("robotsTxt") or {}
    llms = audit.get("llmsTxt") or {}
    human = audit.get("humanOverride") or {}

    pa_st = human.get("pageAccessStatusOverride") or pa["status"]
    adp = dsar["automatedDsarSubmissionProhibited"]
    aa = dsar["authorizedAgentAllowed"]
    aa_reqs = [r.lower().strip() for r in dsar.get("authorizedAgentRequirements") or []]
    gpc = dsar["gpcRecognized"]

    has_captcha = bool(audit.get("dsarFormCaptcha"))
    captcha_vendor = audit.get("dsarFormCaptchaVendor", "none") if has_captcha else "none"
    has_cf_gate = audit.get("accessChallengeVendor", "none") != "none"
    portal = audit.get("dsarPortalVendor", "none")
    has_robots_dsar = bool(robots.get("dsarPathsBlocked")) and domain != "sharethrough.com"
    has_doc_friction = bool(
        set(aa_reqs)
        & {
            "signed_written_permission",
            "power_of_attorney",
            "notarization",
            "direct_consumer_verification",
            "agent_business_registration",
        }
    )

    pa_quote_blob = f"{pa.get('summary', '')} " + " ".join(
        ev.get("verbatimQuote", "") for ev in (pa.get("evidence") or [])
    )
    user_ai = bool(pa.get("userSideAssistantAddressed"))
    explicit_live_user_or_ai_ban = (pa_st == "explicitly_prohibited" and user_ai) or (
        user_ai and pa_st != "explicitly_allowed" and bool(LIVE_USER_REPLACEMENT_RE.search(pa_quote_blob))
    )

    if adp == "yes" or explicit_live_user_or_ai_ban:
        tier_code = "L1A_EXPLICIT_AI_OR_AUTO_DSAR_BAN"
        tier_label = "L1a: Bans AI Agents / Auto-DSAR"
    elif pa_st == "explicitly_prohibited":
        tier_code = "L1B_GENERAL_ANTI_SCRAPING_TOS"
        tier_label = "L1b: Anti-Scraping ToS"
    elif has_captcha or has_cf_gate:
        tier_code = "L2_CAPTCHA_GATE"
        tier_label = "L2: CAPTCHA / Gate"
    elif adp == "ambiguous" or has_robots_dsar or pa_st == "allowed_with_conditions" or has_doc_friction:
        tier_code = "L3_CONDITIONAL_VERIFY"
        tier_label = "L3: Conditional / Verify"
    else:
        tier_code = "L4_LOW_FRICTION"
        tier_label = "L4: Low Friction"

    ev_pool: list[dict[str, Any]] = []
    if adp in ("yes", "ambiguous"):
        ev_pool.extend(dsar.get("evidence") or [])
    if explicit_live_user_or_ai_ban or pa_st == "explicitly_prohibited" or user_ai:
        ev_pool.extend(pa.get("evidence") or [])
    ev_pool.extend(dsar.get("evidence") or [])
    ev_pool.extend(pa.get("evidence") or [])

    ev = ev_pool[0] if ev_pool else {}
    proof_file = get_proof_filename(audit, ev.get("matchedPageId")) or ev.get("matchedHtmlFilename") or ""
    proof_sha = (ev.get("matchedHtmlSha256") or "")[:12]
    section = ev.get("matchedHeading") or ev.get("section") or ""

    note_parts: list[str] = []
    if domain == "sharethrough.com":
        note_parts.append("Acquired/rebranded to Equativ (equativ.com); audited Equativ policies.")
    if adp == "yes":
        note_parts.append("Explicitly restricts/prohibits automated or bulk third-party DSAR form submissions.")
    elif adp == "ambiguous":
        note_parts.append("Ambiguous restriction or separate channel required for bulk/org DSAR submissions.")

    if explicit_live_user_or_ai_ban:
        note_parts.append("ToS explicitly bans AI agents, LLMs, or software acting in place of a live user.")
    elif pa_st == "explicitly_prohibited":
        note_parts.append("General anti-scraping/bot ToS prohibition (does not specifically mention consumer AI assistants).")
    elif pa_st == "allowed_with_conditions":
        note_parts.append(
            "Conditional AI/assistant/extension terms apply."
            if user_ai
            else "Conditional automated access rules (ToS/robots.txt)."
        )
    elif pa_st == "explicitly_allowed":
        note_parts.append("Page access explicitly allowed (robots.txt/llms.txt).")
    else:
        note_parts.append("Page access silent/ambiguous on AI/automation.")

    if aa in ("yes", "conditional"):
        req_str = ", ".join(aa_reqs[:3]) if aa_reqs else "standard verification"
        note_parts.append(f"Authorized Agent: {aa} ({req_str}).")
    else:
        note_parts.append("Authorized Agent not mentioned.")

    tech: list[str] = []
    if has_captcha:
        tech.append(f"CAPTCHA: {captcha_vendor}")
    if has_cf_gate:
        tech.append(f"Bot Gate: {audit.get('accessChallengeVendor')}")
    if portal != "none":
        tech.append(f"Portal: {portal}")
    if gpc == "yes":
        tech.append("GPC: yes")
    if has_robots_dsar:
        tech.append(f"robots.txt blocks {', '.join(robots['dsarPathsBlocked'])}")
    if llms.get("present"):
        tech.append("llms.txt")
    if tech:
        note_parts.append("[" + " | ".join(tech) + "]")

    if proof_file:
        sec_part = f" §{clean_md(section, 40)}" if section else ""
        sha_part = f" ({proof_sha})" if proof_sha else ""
        note_parts.append(f"Proof: `{proof_file}`{sec_part}{sha_part}")

    return {
        "tier_code": tier_code,
        "tier_label": tier_label,
        "broker": broker,
        "domain": domain,
        "note": " ".join(note_parts),
    }


def write_broker_tiers_md(rows: list[dict[str, Any]], out_path: Path, unique_entities_count: int) -> None:
    counts = {code: sum(1 for r in rows if r["tier_code"] == code) for code, _, _, _ in TIERS}
    analyzed_cnt = len(rows) - counts["NA_UNREACHABLE"]

    md: list[str] = []
    md.append(f"# Data Broker AI DSAR Feasibility Tiers ({len(rows)} Domains / {unique_entities_count} Entities)\n")
    md.append(
        f"Generated UTC: {datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M:%SZ')} via `npm run report` (`scripts/generate_report.py`).\n"
    )
    md.append(
        "Methodology: 2-round BFS policy discovery (Boolean admission filters + strict 4-tier priority ranking, up to 12 subpages and 3 policy PDFs per broker), offline single-file HTML/PDF proof archiving, and Google Gemini structured analysis with verbatim quote verification.\n"
    )
    md.append("## Tier Summary\n")
    md.append("| Tier | Domains | Description |")
    md.append("| :--- | :---: | :--- |")
    for code, _, title, desc in TIERS:
        md.append(f"| **{title}** | **{counts[code]}** | {desc} |")
    md.append(
        f"| **Total** | **{len(rows)}** | {analyzed_cnt} analyzed active domains ({unique_entities_count} unique broker entities) + {counts['NA_UNREACHABLE']} unreachable subdomains |\n"
    )

    for code, _, title, desc in TIERS:
        subset = [r for r in rows if r["tier_code"] == code]
        md.append("---\n")
        md.append(f"## {title} ({len(subset)})\n")
        md.append(f"_{desc}_\n")
        md.append("| Data Broker (Tier) | Note |")
        md.append("| :--- | :--- |")
        for r in subset:
            broker_cell = f"**{clean_md(r['broker'], 60)}** (`{r['domain']}`)<br>`{r['tier_label']}`"
            md.append(f"| {broker_cell} | {clean_md(r['note'], 460)} |")
        md.append("")

    out_path.write_text("\n".join(md), encoding="utf-8")


TIER_BADGE_STYLES: dict[str, tuple[str, str]] = {
    "L1A_EXPLICIT_AI_OR_AUTO_DSAR_BAN": ("#fee2e2", "#991b1b"),
    "L1B_GENERAL_ANTI_SCRAPING_TOS": ("#ffedd5", "#9a3412"),
    "L2_CAPTCHA_GATE": ("#fef3c7", "#92400e"),
    "L3_CONDITIONAL_VERIFY": ("#dbeafe", "#1e40af"),
    "L4_LOW_FRICTION": ("#dcfce7", "#166534"),
    "NA_UNREACHABLE": ("#f1f5f9", "#475569"),
}


def build_printable_html(rows: list[dict[str, Any]], unique_entities_count: int) -> str:
    counts = {code: sum(1 for r in rows if r["tier_code"] == code) for code, _, _, _ in TIERS}
    analyzed_cnt = len(rows) - counts["NA_UNREACHABLE"]
    generated_utc = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%SZ")

    summary_rows_html = []
    for code, _, title, desc in TIERS:
        bg, fg = TIER_BADGE_STYLES[code]
        summary_rows_html.append(
            f"<tr>"
            f"<td><span class='pill' style='background:{bg};color:{fg}'>{html.escape(title)}</span></td>"
            f"<td class='num'><strong>{counts[code]}</strong></td>"
            f"<td>{html.escape(desc)}</td>"
            f"</tr>"
        )

    sections_html = []
    for code, _, title, desc in TIERS:
        subset = [r for r in rows if r["tier_code"] == code]
        bg, fg = TIER_BADGE_STYLES[code]
        tr_list = []
        for r in subset:
            note_clean = r["note"].replace("`", "")
            tr_list.append(
                f"<tr>"
                f"<td class='broker-col'>"
                f"<div class='broker-name'>{html.escape(r['broker'])}</div>"
                f"<div class='domain'>{html.escape(r['domain'])}</div>"
                f"<span class='pill' style='background:{bg};color:{fg}'>{html.escape(r['tier_label'])}</span>"
                f"</td>"
                f"<td class='note-col'>{html.escape(note_clean)}</td>"
                f"</tr>"
            )
        sections_html.append(
            f"<section class='tier-section'>"
            f"<h2>{html.escape(title)} ({len(subset)})</h2>"
            f"<p class='tier-desc'>{html.escape(desc)}</p>"
            f"<table>"
            f"<thead><tr><th style='width:29%'>Data Broker (Tier)</th><th>Note</th></tr></thead>"
            f"<tbody>{''.join(tr_list)}</tbody>"
            f"</table>"
            f"</section>"
        )

    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<title>Data Broker AI DSAR Feasibility Tiers</title>
<style>
  @page {{
    size: letter portrait;
    margin: 12mm 11mm;
  }}
  * {{ box-sizing: border-box; }}
  body {{
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    font-size: 9.5pt;
    line-height: 1.4;
    color: #0f172a;
    margin: 0;
  }}
  h1 {{
    font-size: 16pt;
    margin: 0 0 4px 0;
    color: #0f172a;
  }}
  .meta {{
    font-size: 8.5pt;
    color: #475569;
    margin-bottom: 12px;
  }}
  h2 {{
    font-size: 11.5pt;
    margin: 16px 0 4px 0;
    padding-bottom: 4px;
    border-bottom: 1.5px solid #cbd5e1;
    color: #0f172a;
    break-after: avoid;
  }}
  .tier-desc {{
    font-size: 8.5pt;
    color: #475569;
    margin: 0 0 8px 0;
    break-after: avoid;
  }}
  table {{
    width: 100%;
    border-collapse: collapse;
    margin-bottom: 10px;
    table-layout: fixed;
  }}
  thead {{
    display: table-header-group;
  }}
  tr {{
    break-inside: avoid;
    page-break-inside: avoid;
  }}
  th, td {{
    border: 1px solid #e2e8f0;
    padding: 5px 7px;
    vertical-align: top;
    text-align: left;
    word-wrap: break-word;
    overflow-wrap: anywhere;
  }}
  th {{
    background: #f1f5f9;
    font-size: 8.5pt;
    font-weight: 700;
    color: #334155;
  }}
  .num {{
    text-align: center;
    width: 56px;
  }}
  .broker-name {{
    font-weight: 700;
    font-size: 9pt;
    margin-bottom: 2px;
  }}
  .domain {{
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 8pt;
    color: #475569;
    margin-bottom: 4px;
  }}
  .note-col {{
    font-size: 8.5pt;
    color: #1e293b;
  }}
  .pill {{
    display: inline-block;
    padding: 1.5px 6px;
    border-radius: 999px;
    font-size: 7.5pt;
    font-weight: 700;
  }}
</style>
</head>
<body>
  <h1>Data Broker AI DSAR Feasibility Tiers ({len(rows)} Domains / {unique_entities_count} Entities)</h1>
  <div class="meta">Generated UTC: {generated_utc} &middot; {analyzed_cnt} analyzed active domains + {counts['NA_UNREACHABLE']} unreachable subdomains<br/>Methodology: 2-round BFS policy discovery (Boolean admission filters + strict 4-tier priority ranking, up to 12 subpages &amp; 3 PDFs/broker), frozen HTML/PDF proofs, and Google Gemini structured analysis.</div>
  <h2>Tier Summary</h2>
  <table>
    <thead><tr><th style="width:36%">Tier</th><th class="num">Domains</th><th>Description</th></tr></thead>
    <tbody>{''.join(summary_rows_html)}</tbody>
  </table>
  {''.join(sections_html)}
</body>
</html>
"""


def find_chromium_binary() -> str | None:
    candidates = [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        shutil.which("google-chrome"),
        shutil.which("chromium"),
        shutil.which("chromium-browser"),
        shutil.which("msedge"),
    ]
    for cand in candidates:
        if cand and Path(cand).exists():
            return cand
    return None


def write_broker_tiers_pdf(rows: list[dict[str, Any]], pdf_path: Path, unique_entities_count: int) -> bool:
    browser = find_chromium_binary()
    if not browser:
        print("Warning: No Chrome/Chromium binary found; skipping PDF generation.")
        return False

    html_doc = build_printable_html(rows, unique_entities_count)
    with tempfile.TemporaryDirectory() as tmp_dir:
        tmp_dir_path = Path(tmp_dir)
        tmp_html_path = tmp_dir_path / "broker_tiers.html"
        tmp_profile_dir = tmp_dir_path / "chrome_profile"
        tmp_html_path.write_text(html_doc, encoding="utf-8")

        cmd = [
            browser,
            "--headless=new",
            "--disable-gpu",
            "--no-first-run",
            "--no-default-browser-check",
            "--use-mock-keychain",
            "--disable-extensions",
            "--disable-sync",
            "--disable-background-networking",
            "--no-pdf-header-footer",
            f"--user-data-dir={tmp_profile_dir}",
            f"--print-to-pdf={pdf_path.resolve()}",
            tmp_html_path.resolve().as_uri(),
        ]
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
        if result.returncode != 0 or not pdf_path.exists():
            print(f"Warning: Headless PDF export failed: {result.stderr.strip()[:300]}")
            return False
        return True


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Generate BROKER_TIERS.md and BROKER_TIERS.pdf from audited Data Broker data."
    )
    parser.add_argument("--db", type=Path, default=None, help="Path to local_data/audits.db (default)")
    parser.add_argument("--json", type=Path, default=None, help="Path to exported dataset.json")
    parser.add_argument("--zip", type=Path, default=None, help="Path to exported dsar_proof_archive.zip")
    parser.add_argument(
        "--out",
        type=Path,
        default=REPO_ROOT / "BROKER_TIERS.md",
        help="Output Markdown path (default: BROKER_TIERS.md)",
    )
    parser.add_argument(
        "--pdf-out",
        type=Path,
        default=None,
        help="Output PDF path (default: same stem as --out with .pdf extension)",
    )
    args = parser.parse_args()

    audits, source_desc = load_audits(args.db, args.json, args.zip)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    pdf_out = args.pdf_out or args.out.with_suffix(".pdf")
    pdf_out.parent.mkdir(parents=True, exist_ok=True)

    tier_order = {code: idx for idx, (code, _, _, _) in enumerate(TIERS)}
    rows = [classify_audit(a) for a in audits]
    rows.sort(key=lambda r: (tier_order[r["tier_code"]], r["broker"].lower(), r["domain"].lower()))

    unique_entities_count = len({a.get("brokerName") or a.get("primaryDomain") for a in audits})
    write_broker_tiers_md(rows, args.out, unique_entities_count)
    pdf_ok = write_broker_tiers_pdf(rows, pdf_out, unique_entities_count)

    counts = collections.Counter(r["tier_code"] for r in rows)
    print(f"Wrote {args.out} from {source_desc} ({len(rows)} rows):")
    if pdf_ok:
        print(f"Wrote {pdf_out} ({pdf_out.stat().st_size} bytes)")
    for code, label, _, _ in TIERS:
        print(f"  {label}: {counts[code]}")


if __name__ == "__main__":
    main()
