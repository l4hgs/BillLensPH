# BillLens PH — 8,900+ PhilHealth ACR Scale-Up Plan

> [!NOTE]
> **Created:** November 29, 2026  
> **Status:** Implemented & Live (`8,900` active verified ACR rows + `17` historical rows, `0` unverified AI rows)

---

## Table of Contents

- [1. Objective & Motivation](#1-objective--motivation)
- [2. Architecture & Implementation Breakdown](#2-architecture--implementation-breakdown)
- [3. Verification Plan](#3-verification-plan)
- [Related Documentation](#related-documentation)

---

## 1. Objective & Motivation

BillLens PH currently manages 18 baseline verified PhilHealth All Case Rates (ACR) packages. Scaling to the full **9,000+ official PhilHealth Circular No. 2024-0037** annex catalog requires eliminating full-table scans across the database, API routes, and UI:

- **Supabase PostgREST 1,000-Row Cap**: Unbounded `SELECT *` queries in `loadPackageCatalog()` silently truncate at 1,000 rows by default, which would drop ~8,000 packages during OCR, Audit Studio, Copilot chat, and Circular Compiler diffs.
- **UI & Network Latency**: Rendering 9,000+ rows in `/rates` or transferring the entire `philhealth_packages` + `package_item_aliases` tables on every audit request would degrade mobile responsiveness and serverless function memory/latency.

This plan upgrades BillLens PH across four layers: **Postgres indexes & schema**, **deterministic bulk CLI ingestion**, **server-side paginated `/api/rates` + `/rates` UI**, and **targeted candidate querying** across OCR, Audit Studio, Negotiation Brief, Copilot, and Circular Compiler.

---

## 2. Architecture & Implementation Breakdown

### Phase 1: Database Indexes & Category Column (`supabase/migrations/011_acr_scale_indexes.sql`)
*(Renumbered to `011` following `010_sync_2025_cardiac_dialysis_and_dedup.sql`.)*

- Enable `pg_trgm` (`CREATE EXTENSION IF NOT EXISTS pg_trgm;`).
- Add `category TEXT NOT NULL DEFAULT 'General'` to `public.philhealth_packages` with a `CHECK` constraint (`'Surgical'`, `'Medical'`, `'Cardiovascular'`, `'Maternal'`, `'Renal'`, `'General'`) so server-side category filtering and exact pagination counts (`totalCount`, `totalPages`) run natively in Postgres.
- Backfill `category` on existing rows using the same keyword/code heuristics currently used in `/rates`.
- Create performance indexes for 10,000+ rows:
  - `GIN` trigram index on `public.philhealth_packages USING gin (procedure_keyword gin_trgm_ops)` for fast `%keyword%` `ILIKE` search.
  - Composite B-tree index on `public.philhealth_packages (case_code, effective_from DESC, effective_to)` for O(log N) exact code lookups and date-versioned resolution.
  - B-tree index on `public.philhealth_packages (category, effective_to)` for fast active-only category tabs.

---

### Phase 2: Deterministic Bulk ACR Importer (`scripts/import-acr-bulk.mjs`)

- **CLI Interface**:
  ```bash
  npm run import:acr -- --file ./data/pc_2024_0037_annex.csv --circular PC-2024-0037 --effective-from 2025-01-01 [--dry-run]
  ```
- **Input Support**:
  - `.csv` (with quoted-field support) and `.json` (array or `{ packages: [...] }`).
  - Columns/fields: `case_code`, `procedure_keyword`, `total_case_rate`, optional `hci_fee`, optional `prof_fee`, optional `category`, optional `inclusive_items`, optional `source_url`.
- **Normalization & Split Logic**:
  - Applies the exact same official split rules as `reconcilePackageSplit()` in [`src/lib/packageCatalog.ts`](../src/lib/packageCatalog.ts):
    - Preserves explicit `hci_fee` + `prof_fee` when provided.
    - Derives **60% HCI / 40% PF** for numeric RVS surgical codes and **70% HCI / 30% PF** for alphanumeric ICD-10 medical codes when only `total_case_rate` is supplied.
  - Infers `category` deterministically when omitted and populates baseline `inclusive_items` when omitted.
  - Marks imported circular rows `is_verified = true` and `circular_number = <normalized circular>`.
- **Version Chaining & Batch Upserts**:
  - Before upserting each 500-row batch (using `SUPABASE_SERVICE_ROLE_KEY`), closes out prior active rows for those `case_code`s (`effective_to = effective_from - 1 day`, `superseded_by = <circular>`) where `effective_from < new_effective_from` and `(effective_to IS NULL OR effective_to >= new_effective_from)`.
  - Upserts in deterministic **500-row batches** with `onConflict: "case_code,effective_from"`.
  - `--dry-run` validates, normalizes, and prints a summary (row count, split breakdown, category counts, sample rows) without writing to Supabase.
- Add `"import:acr": "node scripts/import-acr-bulk.mjs"` to [`package.json`](../package.json).

---

### Phase 3: Server-Side Paginated `GET /api/rates` & `/rates` UI

#### `GET /api/rates` ([`src/app/api/rates/route.ts`](../src/app/api/rates/route.ts))
- Query parameters:
  - `q`: optional search string (matches `case_code ILIKE '%q%'` or `procedure_keyword ILIKE '%q%'` or `circular_number ILIKE '%q%'`).
  - `category`: optional category filter (`All` or one of `Surgical | Medical | Cardiovascular | Maternal | Renal | General`).
  - `page`: 1-based page number (default `1`, clamped `>= 1`).
  - `limit`: page size (default `50`, clamped `1..100`).
  - `includeHistorical`: `'true' | 'false'` (default `'false'`). When `'false'`, filters `effective_to IS NULL OR effective_to >= todayIso` in Postgres.
- Response payload (preserving `packages` top-level key for backward compatibility):
  ```json
  {
    "packages": [...],
    "totalCount": 9142,
    "historicalCount": 18,
    "page": 1,
    "pageSize": 50,
    "totalPages": 183,
    "statutoryRule": { ... }
  }
  ```
- Fetches `package_item_aliases` only for the returned page's `package_id`s (`.in("package_id", pageIds)`).

#### `/rates` Directory UI ([`src/app/rates/page.tsx`](../src/app/rates/page.tsx))
- Replaces direct browser `loadPackageCatalog(supabase)` full-table load with debounced `fetch("/api/rates?...")` calls on search, category, `showHistorical`, or page changes.
- Resets `page` to `1` whenever `searchQuery`, `selectedCategory`, or `showHistorical` changes.
- Renders `RatesCatalogSkeleton` during page/filter fetches and adds a clean editorial pagination bar (`Previous` / `Page X of Y` / `Next`) at the bottom of the directory.
- Keeps the existing `Show Superseded / Historical Rates` toggle pill, `Superseded by ...` badges, admin modals, and AI Auto-Discover fallback when a search returns `totalCount === 0`.

---

### Phase 4: Targeted Candidate Querying (`loadCandidatePackagesForBill`)

#### `src/lib/packageCatalog.ts`
- Add `loadCandidatePackagesForBill(supabase, { codes, diagnosisText, limit = 100 })`:
  1. Queries `public.philhealth_packages` by:
     - Exact `case_code IN (...)` for any detected RVS/ICD-10 codes (fetching all date versions for admission-date time travel), **and**
     - `procedure_keyword ILIKE '%token%'` for meaningful clinical tokens extracted from `diagnosisText` (excluding stopwords, capped at `limit = 100` rows).
  2. Queries `public.package_item_aliases` scoped strictly to `.in("package_id", matchedPackageIds)`.
  3. Loads `public.statutory_rules` (small table, typically < 10 rows).
  4. Preserves full backward compatibility for `loadPackageCatalog()` and unit tests that pass in-memory `CatalogPackage[]` arrays directly into `runAuditEngine()`.

#### Callers Upgraded from `loadPackageCatalog()`
| Caller | File | Targeted Lookup Strategy |
| :--- | :--- | :--- |
| OCR Pipeline | [`src/app/api/audit/ocr/route.ts`](../src/app/api/audit/ocr/route.ts) | Run Gemini Vision OCR first, then call `loadCandidatePackagesForBill` with extracted `case_rate_codes_detected` + `primary_diagnosis` / `diagnosis_or_procedure`. |
| Audit Studio | [`src/app/audits/[id]/page.tsx`](../src/app/audits/%5Bid%5D/page.tsx) | Call `loadCandidatePackagesForBill` using the loaded audit's stored `case_rate_codes_detected` and diagnosis. |
| Negotiation Brief | [`src/app/audits/[id]/brief/page.tsx`](../src/app/audits/%5Bid%5D/brief/page.tsx) | Call `loadCandidatePackagesForBill` using the loaded audit's stored codes and diagnosis. |
| Billy Copilot Chat | [`src/app/api/audit/chat/route.ts`](../src/app/api/audit/chat/route.ts) | Call `loadCandidatePackagesForBill` when recomputing an audit with overrides. |
| Circular Compiler | [`src/app/api/rates/compile/route.ts`](../src/app/api/rates/compile/route.ts) | Call `loadCandidatePackagesForBill({ codes: extractedCodes })` to diff only the codes present in the uploaded circular. |

---

## 3. Verification Plan

1. **Unit Tests**:
   - Bulk importer normalization & split logic (`scripts/import-acr-bulk.mjs` helper functions: CSV/JSON parsing, RVS `60/40` vs. ICD-10 `70/30` splits, category inference, version-chaining date math).
   - Paginated `GET /api/rates` query parameter parsing, active-only vs. historical filtering, and pagination metadata calculation.
   - `loadCandidatePackagesForBill` token extraction and code/diagnosis scoping.
2. **Quality Gates**:
   - `npx tsc --noEmit` (0 errors)
   - `npm run lint` (0 errors)
   - `npm test` (all Vitest suites passing)
   - `npm run import:acr -- --file supabase/seeds/philhealth_catalog.json --circular PC-2024-0037 --effective-from 2025-01-01 --dry-run` (smoke test)

---

## Related Documentation

- [Feature & Architecture Walkthrough](./features.md)
- [Technical & Healthcare Glossary](./glossary.md)
- [Frequently Asked Questions (Q&A)](./qna.md)
- [Collaborator Environment & Setup Guide](./setup.md)
- [Project Status](./status.md)
