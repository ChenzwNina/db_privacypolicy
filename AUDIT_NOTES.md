# Data Broker Audit Notes & Special Cases

Working log of methodological exceptions, unreachable subdomains, acquisitions/rebrands, and manual audit decisions encountered during Data Broker policy collection. Entries here can later be incorporated into the repository README or the final research report.

---

## 1. Acquisitions & Rebrands

| Registered Broker Name | Registered Domain | Live Successor Domain | Date Noted (UTC) | Handling & Notes |
| :--- | :--- | :--- | :--- | :--- |
| Sharethrough | `sharethrough.com` | `equativ.com` | 2026-12-24 | Acquired/rebranded to Equativ (`sharethrough.com` -> `equativ.com`). Audited Equativ's Privacy Policy, Terms, and DSAR portal and attached the frozen proofs under Sharethrough's registry entry. Note: `sharethrough.com/robots.txt` contains a full-site `Disallow: /`, which reflects a legacy post-acquisition redirect domain rather than an active anti-DSAR policy block. |
| PlaceIQ, Inc. / Precisely Software Incorporated | `precisely.com` | `precisely.com` | 2026-12-24 | PlaceIQ was acquired by Precisely. Both registry entries list `precisely.com` as their primary website, so CSV import deduplication automatically skips 1 duplicate `precisely.com` row (`1 skipped`) while auditing `precisely.com` once and covering both entries. |

---

## 2. Unreachable Domains / Subdomains

The following URLs listed in the source Data Broker registry CSV could not be opened during both automated batch capture and manual browser verification:

| Registered Broker Name | Unreachable Domain / Subdomain | Date Verified (UTC) | Notes |
| :--- | :--- | :--- | :--- |
| Precisely Software Incorporated | `cloud.precisely.com` | 2026-12-24 | Listed in Precisely's multi-URL registry entry; page failed to load manually. Corporate policies are audited via Precisely's active domains (e.g., `precisely.com`). |
| Precisely Software Incorporated | `portal.spectrum.precisely.com` | 2026-12-24 | Listed in Precisely's multi-URL registry entry; page failed to load manually. |
| Precisely Software Incorporated | `cloudnative.precisely.com` | 2026-12-24 | Listed in Precisely's multi-URL registry entry; page failed to load manually. |
| Precisely Software Incorporated | `mapinfomarketplace.precisely.com` | 2026-12-24 | Listed in Precisely's multi-URL registry entry; page failed to load manually. |
| Precisely Software Incorporated | `developer.precisely.com` | 2026-12-24 | Listed in Precisely's multi-URL registry entry; page failed to load manually. |
| Precisely Software Incorporated | `data.precisely.com` | 2026-12-24 | Listed in Precisely's multi-URL registry entry; page failed to load manually. |
