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
| **L1a: Explicitly Bans AI Agents / Auto-DSAR** | **6** | 4.6% | Explicitly prohibits automated/bulk DSAR form submissions, or explicitly bans AI agents, LLMs, or software acting in place of a live user. **Agent must stay Read-Only Guidance or use sanctioned email / GPC channels only.** |
| **L1b: General Anti-Scraping ToS** | **20** | 15.3% | Terms of Service contain a broad anti-scraping / bot prohibition without specifically naming consumer AI assistants or DSAR forms. **Recommend Read-Only Guidance or conservative user-triggered assist.** |
| **L2: Human Handoff Required (CAPTCHA / Bot Gate)** | **49** | 37.4% | No blanket policy ban, but DSAR workflow or site access is gated by inline CAPTCHA (`reCAPTCHA` / Cloudflare `Turnstile`) or Cloudflare interstitial verification. **Requires Human-in-the-Loop handoff.** |
| **L3: Conditional / Verification Required (No CAPTCHA)** | **39** | 29.8% | No CAPTCHA detected, but imposes conditional ToS / `robots.txt` DSAR blocks or requires signed written permission, power of attorney, or direct consumer identity verification. |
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

### L1a: Verbatim Quotes — Explicitly Bans AI Agents / Live-User Automation / Auto-DSAR (`6` Domains)

1. **Buxton Company, LLC** (`buxtonco.com` → `audiense.com`) — [Terms & Conditions](https://www.audiense.com/legal/audiense-discover-terms/) (§`General Terms & Conditions — USE RESTRICTIONS`):
   > "(o) access, query, retrieve, monitor, copy, harvest, scrape, index, download, capture, extract, or otherwise collect any Product, Service, Documentation, Results, APIs, or other Audiense content through any automated means, including bots, spiders, crawlers, scraping tools, scripts, **browser automation, robotic process automation (RPA), headless browsers, artificial intelligence systems, autonomous agents, machine learning systems, large language models ("LLMs"), retrieval-augmented generation ("RAG") systems, model context protocol ("MCP") clients or servers**, or any similar automated technology, except through APIs or other interfaces expressly authorized in writing by Audiense; (p) use any Product, Service, Documentation, Results, APIs, or other Audiense Confidential Information to train, fine-tune, evaluate, validate, improve, augment, prompt, ground, or otherwise develop, operate, or support any artificial intelligence, machine learning model, foundation model, neural network, large language model, retrieval system, autonomous agent, or similar technology, or permit any third-party to do so, without Audiense's prior written consent;"

2. **Rainbarrel USA LLC** (`knowertech.com` / `rbarrel.com`) — [Terms & Conditions](https://knowertech.com/terms-conditions/) (§`Schedule A Definitions`):
   > "“Prohibited Activities” means actual or attempted cheating, individual identification, non-advertising use, collusion, fraud, illegal activity or any other activity deemed inappropriate by Know Company Inc. including: audience manipulation, such as thin slicing or otherwise combining audiences to avoid minimum audience sizes or other privacy controls; **using any automated device or software that downloads data for you or takes your place as a live user**; or exploiting errors in the software used in connection with the operation of knowcompany.com."

3. **INFORMATION.COM, LLC** (`information.com`) — [Terms & Conditions](https://information.com/terms-conditions/) (§`PROHIBITED USES OF THE WEBSITE AND SERVICES` / §`PROHIBITED CONDUCT`):
   > "You will not access, retrieve any data from, or **otherwise perform any other activities on or through Company's Website using any type of software or other automated process** (e.g., scripts, robots, scrapers, crawlers, or spiders)."
   >
   > "using any engine, software, tool, **agent**, or other device or mechanism (such as browsers, spiders, robots, avatars, **AI, or intelligent agents**) to harvest or collect information from the Website for any use, including any use on another website, app, or media;"

4. **PublicRecordCom, LLC** (`publicrecord.com`) — [Terms & Conditions](https://publicrecord.com/terms-conditions/) (§`PROHIBITED USES OF THE WEBSITE AND SERVICES` / §`PROHIBITED CONDUCT`):
   > Same verbatim clauses as **INFORMATION.COM, LLC** above (shared Terms & Conditions template prohibiting any automated website activities and explicitly naming *"AI, or intelligent agents"*).

5. **USPeopleSearch.com, LLC** (`uspeoplesearch.com`) — [Terms & Conditions](https://uspeoplesearch.com/terms-conditions/) (§`PROHIBITED USES OF THE WEBSITE AND SERVICES` / §`PROHIBITED CONDUCT`):
   > Same verbatim clauses as **INFORMATION.COM, LLC** above (shared Terms & Conditions template prohibiting any automated website activities and explicitly naming *"AI, or intelligent agents"*).

6. **Labels & Lists, Inc** (`l2-data.com`) — [Opt-Out Form](https://l2-data.com/optout1-667457/) (§`Opt Out Form Disclaimers`):
   > "**This web form is for use only by individuals.** Privacy companies wishing to supply bulk opt-out requests to L2 should contact us at: privacyrequests@l2political.com."

### L1b: General Anti-Scraping / Automated Access ToS Prohibitions (`20` Domains)

| # | Data Broker | Source | Verbatim Prohibited Clause Excerpt |
| :---: | :--- | :--- | :--- |
| 1 | **01Advertising Inc.** (`01advertising.com`) | [Terms](https://www.01advertising.com/legal/terms/) | *"you will not access the Services through automated or non-human means, whether through a bot, script or otherwise"*; *"Engaging in any automated use of the system..."* |
| 2 | **Azira, LLC** (`azira.com`) | [Terms](https://www.azira.com/terms) | *"engage in web scraping or data scraping, including collection of information through any software that simulates human activity or any bot or web crawler;"* |
| 3 | **Bachmanity, Inc.** (`aviato.co`) | [Terms](https://www.aviato.co/legal/terms) | *"Use any robot, spider, or other automatic device, process, or means to access the Website for any purpose, including monitoring or copying any of the material on the Website."* |
| 4 | **BECAUSAL, INC.** (`becausal.com`) | [Terms](https://www.becausal.com/terms-and-conditions) | *"Harvest or scrape data from our platforms without explicit permission. Use automated methods (bots, crawlers) to access or disrupt the Services."* |
| 5 | **Buyerlink Inc.** (`buyerlink.co`) | [Terms](https://www.buyerlink.com/terms) | *"You agree not to copy/collect content from any of the Sites via robots, spiders, scripts, scrapers, crawlers, or any automated or manual equivalent (e.g., by hand)."* |
| 6 | **Cadent LLC** (`cadent.tv`) | [Terms](https://www.cadent.com/terms-of-use) | *"Monitor, copy, scan, review, index, mirror, ping or validate our Website or the Content without Cadent’s prior written permission, via robot, spider, other automatic software or device..."* |
| 7 | **Catalina Marketing Corporation** (`catalina.com`) | [Legal](https://www.catalina.com/legal) | *"You may not use any “deep-link”, “page-scrape”, “robot”, “spider” or other automatic device, program, algorithm or methodology... to access, acquire, copy or monitor any portion of the Site..."* |
| 8 | **CHECKPEOPLE, LLC** (`checkpeople.com`) | [Terms](https://checkpeople.com/company/terms-of-service) | *"You will not access, retrieve any data from, or otherwise perform any other activities on or through CheckPeople’s Websites or Mobile Apps using any type of software or other automated process..."* |
| 9 | **Cybba Inc.** (`cybba.com`) | [Terms](https://cybba.com/terms-and-conditions/) | *"You may not use any data mining, robots, web-crawlers or similar data gathering or extraction tools with respect to the Site or Services."* |
| 10 | **Disqus** (`disqus.com`) | [Terms](https://help.disqus.com/en/articles/1717102-terms-of-service) | *"accessing any content on the Service through any technology or means other than those provided or authorized by the Service; or (xiii) bypassing the measures we may use to prevent or restrict access..."* |
| 11 | **InMarket Media, LLC** (`inmarket.com`) | [Terms](https://inmarket.com/terms-of-service/) | *"You agree that you will not: (a) use any robot, spider, rover, scraper, or any other data mining or information extraction technology or automatic or manual process to monitor, cache, frame, mask, extract data from, copy or distribute the Content"* |
| 12 | **iSpot.tv, Inc.** (`ispot.tv`) | [Terms](https://www.ispot.tv/hub/agreements/terms/) | *"User may not use the iSpot Site to aid in developing, training, re-training, fine-tuning, testing, improving, or enhancing products or services that use or incorporate generative artificial intelligence."* |
| 13 | **Lead Me Media LLC** (`leadmemedia.com`) | [Terms](https://policy.leadmemedia.com/PoliciesTermsConditions/termsconditions.html) | *"Use automated means, including spiders, robots, bots, scripts, crawlers, or the like, in connection with any activity on the Website."* |
| 14 | **Onfocus SAS** (`adagio.io`) | [Master Terms](https://adagio.io/legal/master-terms) | *"Publisher shall not... (v) use any automated means to access the Adagio Platform other than through authorized integrations, APIs, Service Modules, or other automated access expressly permitted..."* |
| 15 | **Revenue Roll Inc.** (`meettie.com`) | [Terms](https://meettie.com/terms) | *"crawl, scrape, or spider any page, data, or portion of the Platform or Services by manual or automated means;"* |
| 16 | **Semcasting, Inc.** (`semcasting.com`) | [Terms PDF](https://privacychoice.com/termsofservice.pdf) | *"You agree not to (or to assist or permit any third party to) use or launch any automated system, including without limitation, \"robots,\" \"spiders,\" \"offline readers,\" etc."* |
| 17 | **Sharethrough** (`sharethrough.com` → `equativ.com`) | [robots.txt](https://www.sharethrough.com/robots.txt) | *"User-agent: \* / Disallow: /"* *(acquired/rebranded to Equativ; legacy redirect domain disallows all crawlers; see [`AUDIT_NOTES.md`](./AUDIT_NOTES.md))* |
| 18 | **Valassis Communications, Inc.** (`rrd.com`) | [Terms](https://www.rrd.com/terms-of-use) | *"Access to this Site is limited to viewing the linked web pages solely for legitimate business purposes to access the information provided by RR Donnelley at this Site."* |
| 19 | **Veraset, LLC** (`veraset.com`) | [Terms](https://www.veraset.com/legal/terms-of-use) | *"you will not access the Services through automated or non-human means, whether through a bot, script or otherwise;"*; *"use, launch, develop, or distribute any automated system..."* |
| 20 | **Vi Technologies, Inc.** (`vi.co`) | [Terms](https://vi.co/terms-of-use/) | *"(ii) use any automated tool (e.g., robots, spiders) to access or use our Site or to store, copy, modify, distribute, or resell any Site Content;"* |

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
