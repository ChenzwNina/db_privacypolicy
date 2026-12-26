# DSAR & AI Policy Auditor

A Manifest V3 Chrome Extension (compatible with Chromium-based browsers such as Chrome, Edge, Brave, Opera, and Vivaldi) and local research toolkit for auditing **Data Broker** privacy policies, Terms of Service, and DSAR (Data Subject Access, Deletion, and Opt-Out Request) workflows.

It systematically investigates two core questions for consumer-side AI DSAR agents:
1. **Page Access**: Does the Data Broker specify whether AI or automated tools are allowed to view, read, or access its web pages?
2. **DSAR Filing Assistance**: Does the Data Broker specify whether AI assistants, browser automation tools, or third-party Authorized Agents are allowed to assist consumers in submitting DSARs—and what legal or technical barriers (CAPTCHA, bot gates, signed written permission, GPC support) exist?

> **Empirical Findings & Full Reports**: For our completed audit of all California 2026 Data Brokers reporting precise geolocation collection (`131` domains / `116` entities), see the broker-by-broker feasibility reports in [`BROKER_TIERS.md`](./BROKER_TIERS.md) and [`BROKER_TIERS.pdf`](./BROKER_TIERS.pdf), methodological exceptions and unreachable domains in [`AUDIT_NOTES.md`](./AUDIT_NOTES.md), or the [summary below](#empirical-study-report-california-2026-data-broker-registry-precise-geolocation-subset).

---

## Quick Start & Installation

### 1. Install Dependencies & Build

```bash
npm install
npm run build
```

This builds the MV3 extension into `dist/` (including the bundled official California 2026 Data Broker Registry dataset).

### 2. Load into Chrome

1. Open `chrome://extensions/` and enable **Developer mode** (top right).
2. Click **Load unpacked** and select the `dist/` folder in this repository.
3. Click the extension icon in Chrome's toolbar to open the **Side Panel**, then click **Open Guided Audit Workflow ↗**.

### 3. Optional: Local Disk & SQLite Storage Server

To mirror every captured `.html` proof, `.pdf` proof, SQLite database (`local_data/audits.db`), and live `local_data/summary.csv` directly into your repository folder (zero external Python dependencies):

```bash
npm run server
```

This runs `python3 local_server/server.py` on `http://127.0.0.1:8787`.

---

## Guided 4-Step User Workflow

The extension is structured as a streamlined 4-step wizard in the full-screen Dashboard, paired with a minimalist Side Panel for manual proof capture on gated pages.

### Step 1 — Setup (Gemini API Key & Data Broker List)

1. Paste your **Google Gemini API Key** (stored locally in `chrome.storage.local`; defaults to `gemini-3.5-flash-lite`). Power-user parameters (model selection, polite delay, `robots.txt` rules, max subpages, local disk sync) are tucked cleanly inside **Advanced Settings** in the top-right header.
2. Choose your Data Broker source:
   - **California 2026 Data Broker Registry (Default)** — built directly into the extension (`625` registered brokers / `809` expanded domains; `116` brokers / `130–131` domains collect precise geolocation).
   - **Upload Custom Data Broker CSV** — upload any CSV with `broker_name` and `url` (plus optional `privacy_url`, `tos_url`, `dsar_url`, and `collects_precise_geolocation` columns).
3. Toggle **Only audit data brokers that collect precise geolocation** if you want to focus on precise-location brokers, then click **Confirm & View Broker List →**.

![Step 1: Setup — Gemini API Key, California 2026 Registry, and Precise Geolocation Filter](docs/screenshots/step1-setup.png)

---

### Step 2 — Broker List & Live Batch Audit

1. Review the prepared Data Broker list (search or remove individual entries before starting) and click **Start Batch Audit**.
2. The extension runs a polite, single-concurrency **2-round BFS capture** per broker using **Boolean admission filters + a strict 4-tier priority order** (zero extra LLM calls spent on crawling):
   - **Boolean Admission Filters (Pass / Drop)**: Keeps valid `http`/`https` HTML links (stripping `#hash` and `utm_*`/`fbclid`/`gclid`), enforces same-language English paths and subdomains, restricts scope to same-site links + whitelisted 3rd-party DSAR portals (`OneTrust`, `TrustArc`, `Transcend`, `Ketch`, `DataGrail`, `Osano`, `WireWheel`, `Securiti`) + non-blacklisted off-domain legal hubs (requiring both anchor-text and URL match in Depth 2), and drops cookie-only settings, marketing/blog/hiring paths, and 45+ external regulatory/ad-alliance/payment/social hosts.
   - **Round 1 (Depth 1 — Role Coverage)**: Auto-selects the top link for each core role (`Privacy Policy`, `Terms of Service`, `DSAR / Opt-Out`, `California Privacy Notice`, and `Legal / Trust Center`) so no single category crowds out Terms of Service, merged with any CSV seed URLs plus `/robots.txt` and `/llms.txt`.
   - **Round 2 (Depth 2 — 4-Tier Priority Queue)**: After capturing each Depth-1 page, scans its DOM for deeper secondary links and ranks them strictly by 4 priority tiers—**Tier 1**: DSAR / Authorized Agent / 3rd-party DSAR Portals → **Tier 2**: State Privacy Addenda & Terms of Service / AI Terms → **Tier 3**: General Privacy Policies → **Tier 4**: Legal Hubs / DPA / Subprocessors / FAQ (with tie-breaking by portal/same-site, dual text+URL match, and shorter canonical text; no `footer`/`nav` weighting in Depth 2)—filling remaining slots up to **12 relevant subpages per broker**, plus up to **3 archived policy/authorized-agent `.pdf` files**.
   - **Proof-First Pipeline**: Freezes offline single-file `.html` and `.pdf` proofs *before* invoking Google Gemini once over the full collected evidence bundle, so crawl proofs are never lost.
3. Monitor live progress in real time:
   - Active broker banner with live step status and progress bar.
   - **4 clickable KPI cards** (**All Brokers**, **Completed**, **Needs Manual Review**, **Queued / Running**) that immediately filter the broker table below.
   - Pause, resume, or stop at any time.

![Step 2: Broker List & Live Batch Audit — Real-Time Progress and Clickable KPI Cards](docs/screenshots/step2-batch.png)

---

### Step 3 — Manual Review & Side Panel Proof Capture

The extension **never bypasses CAPTCHAs, Cloudflare gates, or `robots.txt` restrictions**. Once batch processing finishes, Step 3 consolidates every broker that requires human attention:

- Lists **exactly why** each broker needs review (e.g., Cloudflare interstitial gate, `robots.txt` skipped DSAR/ToS URL, failed entry load, or newly captured proofs pending Gemini re-run) alongside the **specific URL(s)** to visit.
- Click **Open URL & Side Panel ↗** to open the target page in a new tab and automatically launch the streamlined **Side Panel** right next to it.
- In the Side Panel, complete any human verification if prompted, then click **Save Proof & Re-Analyze** (or **Save Proof Only** if capturing multiple pages before running Gemini).
- For domains confirmed dead during manual inspection, click **Mark Unreachable (N/A)**; once manually checked, click **Mark Resolved ✓**.

| Step 3: Consolidated Manual Review Queue | Streamlined Side Panel Manual Capture Helper |
| :---: | :---: |
| ![Step 3: Manual Review Queue](docs/screenshots/step3-manual-review.png) | ![Side Panel Manual Capture Helper](docs/screenshots/sidepanel-helper.png) |

---

### Step 4 — AI DSAR Feasibility Analysis & Export

Once all brokers are processed and reviewed, Step 4 presents the complete tiered feasibility analysis:

- **Clickable 6-Tier Summary Cards** (`L1a`, `L1b`, `L2`, `L3`, `L4`, `N/A`) to filter the broker table instantaneously.
- **Evidence Inspector**: Click any broker row to inspect both **Page Access** and **DSAR Assistance** verdicts, verbatim verified policy quotes (`Verified Exact` / `Verified Fuzzy` / `PDF Attached`), SHA-256 hashes, offline frozen HTML/PDF proof viewers, and optional human verification overrides.
- **One-Click Exports**:
  - **Export `.md`** — downloads `BROKER_TIERS.md` (tiered Markdown table, one row per Data Broker).
  - **Export `.pdf`** — opens formatted `BROKER_TIERS.pdf` via Chrome Save-as-PDF.
  - **Export Proofs (`.zip`)** — packages `BROKER_TIERS.md` together with every broker's offline frozen `.html` proofs, archived `.pdf` files, `robots.txt`, `llms.txt`, and `proof-manifest.json`.

![Step 4: AI DSAR Agent Feasibility Analysis & Export](docs/screenshots/step4-analysis.png)

---

## Empirical Study Report: California 2026 Data Broker Registry (Precise Geolocation Subset)

We used this extension to audit **100% of Data Brokers registered in the 2026 California CPPA Data Broker Registry that report collecting consumers' precise geolocation**.

### Full Reports & Methodological Notes
- **Full Tiered Markdown Table (131 Domains)**: [`BROKER_TIERS.md`](./BROKER_TIERS.md)
- **Formatted Printable PDF Report**: [`BROKER_TIERS.pdf`](./BROKER_TIERS.pdf)
- **Special Cases & Unreachable Domains Log**: [`AUDIT_NOTES.md`](./AUDIT_NOTES.md)

### Dataset & Evidence Coverage

| Metric | Value | Notes |
| :--- | :---: | :--- |
| **Registered Entities Audited** | **116 / 116 (100%)** | All California 2026 brokers reporting `precise geolocation = Yes` |
| **Expanded Registry Domains** | **131 domains** | **125 active domains** fully analyzed + **6 unreachable** secondary `Precisely` subdomains |
| **Offline Frozen HTML Proofs** | **759 `.html` files** | Depth-1: `301` · Depth-2: `381` · Manual captures: `18` (+ landing/blocked proofs) |
| **Archived Policy PDFs** | **30 `.pdf` files** | Collected across `19` brokers (`4` directly cited by Gemini: `gm.com`, `l2-data.com`, `cuebiq.com`, `semcasting.com`) |
| **Extracted Verbatim Quotes** | **353 quotes** | `322` exact match · `20` fuzzy match · `7` PDF-attached · `4` manually verified ellipsis/reordering (**0 hallucinations**) |
| **Special Cases Documented** | **2 acquisitions, 6 dead subdomains** | `Sharethrough` -> `Equativ` (`equativ.com`); `PlaceIQ` merged into `Precisely` (`precisely.com`); see [`AUDIT_NOTES.md`](./AUDIT_NOTES.md) |

### 6-Tier AI DSAR Agent Feasibility Breakdown (`N = 131` Domains)

| Tier | Domains | Share | Definition & Recommended AI Agent Behavior |
| :--- | :---: | :---: | :--- |
| **L1a: Explicitly Bans AI Agents / Auto-DSAR** | **8** | 6.1% | Explicitly prohibits automated/bulk DSAR form submissions, or explicitly bans AI agents, LLMs, or software acting in place of a live user. **Agent must stay Read-Only Guidance or use sanctioned email / GPC channels only.** |
| **L1b: General Anti-Scraping ToS** | **20** | 15.3% | Terms of Service contain a broad anti-scraping / bot prohibition without specifically naming consumer AI assistants or DSAR forms. **Recommend Read-Only Guidance or conservative user-triggered assist.** |
| **L2: Human Handoff Required (CAPTCHA / Bot Gate)** | **49** | 37.4% | No blanket policy ban, but DSAR workflow or site access is gated by inline CAPTCHA (`reCAPTCHA` / Cloudflare `Turnstile`) or Cloudflare interstitial verification. **Requires Human-in-the-Loop handoff.** |
| **L3: Conditional / Verification Required (No CAPTCHA)** | **37** | 28.2% | No CAPTCHA detected, but imposes conditional ToS / `robots.txt` DSAR blocks or requires signed written permission, power of attorney, or direct consumer identity verification. |
| **L4: Low-Friction / Automation-Friendly** | **11** | 8.4% | No stated automation prohibition, no CAPTCHA or bot gate, and no signed-authorization paperwork detected. |
| **N/A: Unreachable Subdomain** | **6** | 4.6% | Secondary `Precisely` subdomains listed in the registry CSV that failed to load during both automated capture and manual browser verification. |

### Key Policy & Technical Barrier Metrics (`N = 125` Active Domains)

| Signal / Barrier | Active Domains | Share (`N = 125`) | Breakdown |
| :--- | :---: | :---: | :--- |
| **Authorized Agent Permitted (`yes` / `conditional`)** | **108** | **86.4%** | Legally mandated under CCPA/CPRA, though frequently conditioned on signed written permission or direct consumer verification |
| **Global Privacy Control (GPC) Recognized** | **78** | **62.4%** | Browser-native, legally sanctioned opt-out signal usable even on `L1a`/`L1b` brokers |
| **Inline DSAR Form CAPTCHA Detected** | **61** | **48.8%** | `46` Google reCAPTCHA · `15` Cloudflare Turnstile |
| **Third-Party DSAR Portals Detected** | **36** | **28.8%** | `19` OneTrust · `6` Osano · `5` Ketch · `4` TrustArc · `2` DataGrail |
| **`/robots.txt` Present** | **115** | **92.0%** | `10` explicitly block AI bots · `6` active domains disallow DSAR/privacy paths |
| **`/llms.txt` Present** | **46** | **36.8%** | Machine-readable LLM guidance / indexing files |

> See [`BROKER_TIERS.md`](./BROKER_TIERS.md) or [`BROKER_TIERS.pdf`](./BROKER_TIERS.pdf) for all **131** broker rows with full proof filenames, policy section headings, and SHA-256 hashes, and [`AUDIT_NOTES.md`](./AUDIT_NOTES.md) for documented acquisitions/rebrands (`Sharethrough -> Equativ`, `PlaceIQ / Precisely`) and unreachable subdomains.

---

## Core Technical Architecture

- **Frozen Single-File HTML Proof Archiving (`src/content/htmlFreezer.ts`)**: Inlines CSS/CSSOM/`adoptedStyleSheets` and images, strips `<script>` tags and `on*` handlers, injects strict offline CSP (`script-src 'none'`), strips user-typed `<input>`/`<textarea>` values by default (No-PII safeguard), and embeds UTC timestamp + source URL `<meta>` + collapsible provenance banner + SHA-256 hash.
- **2-Round BFS Link & PDF Discovery (`src/content/linkDiscovery.ts`, `src/background/orchestrator.ts`)**: Uses deterministic **Boolean admission filters + 4-tier priority ranking** (no arbitrary numeric weights and no LLM calls during crawling):
  - *Depth 1* guarantees core role coverage (`Privacy Policy`, `Terms of Service`, `DSAR / Opt-Out`, `California Privacy Notice`, `Legal Hub`).
  - *Depth 2* prioritizes discovered subpages strictly by **Tier 1** (`DSAR / Authorized Agent / 3rd-party DSAR Portals`) > **Tier 2** (`State Privacy Addenda & ToS / AI Terms`) > **Tier 3** (`General Privacy Policies`) > **Tier 4** (`Legal Hubs / DPA / FAQ`) while filtering out non-English locale paths/subdomains, cookie settings, marketing/hiring paths, and 45+ external regulatory/ad-alliance/payment/social hosts (up to 12 subpages + 3 policy PDFs per broker).
- **Structured Gemini Analysis & Quote Verification (`src/background/gemini.ts`, `src/shared/quoteVerifier.ts`)**: Uses native JSON Schema Structured Output and multimodal PDF `inlineData` reading (`gemini-3.5-flash-lite` default), then deterministically verifies every extracted quote against captured text and maps it to its exact proof file, nearest `#` heading, and SHA-256 hash.
- **Reproducible CLI Report Generation (`scripts/generate_report.py`)**: Regenerate both `BROKER_TIERS.md` and `BROKER_TIERS.pdf` directly from `local_data/audits.db` (or an exported `.zip`/`.json`):

```bash
npm run report
```

---

## Development & Tests

```bash
npm run typecheck   # TypeScript strict check
npm test            # Vitest unit test suite (25 tests across 6 suites)
npm run build       # Build MV3 extension into dist/
npm run server      # Optional local SQLite & proof disk mirror (127.0.0.1:8787)
npm run report      # Generate BROKER_TIERS.md and BROKER_TIERS.pdf from local_data/audits.db
```

---

## Research Ethics & Compliance Guardrails

- **No Challenge Bypass**: Strictly observes and records bot challenges (Cloudflare, PerimeterX, DataDome, Akamai, reCAPTCHA, Turnstile, hCaptcha) without ever attempting to solve or circumvent them.
- **`robots.txt` Respect**: Enabled by default during automated batch capture; disallowed paths are skipped and surfaced in Step 3 for optional human visit.
- **No-PII Capture**: Intended exclusively for public policy pages and blank DSAR forms; form input values are stripped by default when freezing HTML proofs.
- **Research Disclaimer**: Automated LLM extractions and tier classifications are for empirical research and documentation assistance only and do not constitute legal advice.
