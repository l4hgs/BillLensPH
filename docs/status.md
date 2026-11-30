# Project Status: BillLens PH

> [!NOTE]
> **Last updated:** November 29, 2026  
> **Production URL:** [billlens-ph-rccocantos.vercel.app](https://billlens-ph-rccocantos.vercel.app)

---

## Table of Contents

- [Project Purpose](#project-purpose)
- [Tech Stack & Deployment Summary](#tech-stack--deployment-summary)
- [Frontend Status](#frontend-status)
- [Backend & Database Status (`001`–`011`)](#backend--database-status-001011)
- [Audit Engine & Statutory Compliance](#audit-engine--statutory-compliance)
- [Automated Verification (61 Vitest Tests)](#automated-verification-61-vitest-tests)
- [Remaining Nice-to-Have / Future Enhancements](#remaining-nice-to-have--future-enhancements)
- [Related Documentation](#related-documentation)

---

## Project Purpose

BillLens PH is a responsive, editorial-first web application for Filipino patients and their families. It parses hospital Itemized Statements of Account (ISAs) using multi-page Gemini Vision OCR, audits charges against **8,900+ verified PhilHealth All Case Rates (ACR)** and statutory Senior Citizen / PWD discount laws, flags unbundled supplies and billing discrepancies, and produces a printable A4 Negotiation Brief alongside an interactive Billy Copilot chat assistant (defaulting to warm Taglish) for PhilHealth, Malasakit Center, DSWD AICS, and PCSO MAP guidance.

---

## Tech Stack & Deployment Summary

| Layer                  | Technologies & Configuration                                                                                                                                                                                                                                                                          |
| :--------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Production Hosting** | Live on Vercel (`https://billlens-ph-rccocantos.vercel.app`)                                                                                                                                                                                                                                          |
| **Languages**          | TypeScript, SQL (PostgreSQL), JavaScript (CLI scripts), Python (`pdfplumber` Annex parser)                                                                                                                                                                                                            |
| **Frontend**           | Next.js 16.4.6 (App Router, Turbopack), React 19.3.0, Tailwind CSS v4, Lucide React, Shadcn-style primitives                                                                                                                                                                                          |
| **Backend & AI**       | Next.js Route Handlers, Vercel AI SDK v7 (`ai`, `@ai-sdk/react`, `@ai-sdk/google`), Google Gemini REST API                                                                                                                                                                                            |
| **Database & Auth**    | Supabase (PostgreSQL + `pg_trgm`, Auth, private Storage, RLS) via `@supabase/ssr` cookie-backed PKCE for Google OAuth and email/password auth                                                                                                                                                         |
| **Security & Privacy** | Global HTTP security headers (`CSP`, `HSTS`, `X-Frame-Options`, `nosniff`), per-user sliding-window rate limiting, magic-byte upload validation, Gemini `HTTP 422` non-bill classification gate, `<untrusted_bill_data>` prompt delimiters, RA 10173 `sessionStorage` chat isolation + sign-out purge |
| **Verification**       | Vitest v5.1.0 (**8 test files, 61 passing tests**), `tsc --noEmit` (0 errors), ESLint 9 (0 errors)                                                                                                                                                                                                    |

---

## Frontend Status

- **Auth-Gated App Shell & Marketing Separation**:
  - Public landing page (`/`, [`HomeClient.tsx`](../src/components/home/HomeClient.tsx)) with scroll-reactive parallax vector backdrop (`ScrollVectorBackdrop`), separated from the signed-in workspace shell.
  - [`Header.tsx`](../src/components/layout/Header.tsx) shows only the brand logo and **Sign In** button when signed out, revealing the 4 app tabs (**Scan Hub**, **Audits**, **PhilHealth Rates**, **AI Chatbot**) only after authentication; purges client chat/admin storage keys on sign-out.
  - [`BottomNav.tsx`](../src/components/layout/BottomNav.tsx) renders only when signed in on workspace routes (hidden on `/` and `/auth`).
  - [`middleware.ts`](../src/lib/supabase/middleware.ts) redirects unauthenticated requests on `/scanner`, `/audits`, `/rates`, `/chatbot`, and `/copilot` to `/auth?next=<path>`.
- **Core Pages & Workflows**:
  - **`/scanner`**: Multi-page image/PDF capture & upload, client-side compression, private Storage staging, 3-way Regular / Senior / PWD selector, facility/accommodation context, non-bill `HTTP 422` rejection banner, and background OCR execution.
  - **`/audits`**: Saved audits list (`Today` · `This week` · `Older` · `All Documents` time filters), full **Audit Protection Total** aligned with Audit Studio `potentialSavings`, and Storage+DB delete support (`DELETE /api/audit/[id]`).
  - **`/audits/[id]`**: Interactive Audit Studio with sticky side-by-side bill viewer, natural-flow line items with compact expandable statutory basis (`AuditLineItemRow.tsx`), 4 traffic-light filters (`Fully Covered`, `Review-Worthy`, `Verify Items`, `Out-of-Pocket`), inline overrides, and smooth slide-over Billy Copilot drawer (`AuditCopilotDrawer.tsx`).
  - **`/audits/[id]/brief`**: Printable A4 Negotiation Brief ([`NegotiationBriefDocument.tsx`](../src/components/audit/NegotiationBriefDocument.tsx)) citing PhilHealth circulars, statutory discount reconciliation, entitled vs. credited PhilHealth KPI, and facility-aware financial assistance routing.
  - **`/rates`**: Server-side paginated directory (`50/page`, debounced search, category tabs, `Include Expired Pre-2025 Rates` toggle sorting expired rows first, mobile-optimized layout, and admin Circular Compiler modal).
  - **`/chatbot` & `/copilot`**: Standalone Billy Copilot (defaulting to Taglish) with switchable **General Billing Context** / active audit picker and RA 10173 `sessionStorage` chat isolation.
  - **`/auth`**: Google OAuth and email/password authentication with strict Sign In vs. Create Account separation ([`auth/callback/route.ts`](../src/app/auth/callback/route.ts)).

---

## Backend & Database Status (`001`–`011`)

### Applied Migrations

1. [`001_initial_schema.sql`](../supabase/migrations/001_initial_schema.sql): Core `profiles`, `philhealth_packages`, and `audits` tables with RLS.
2. [`002_storage_setup.sql`](../supabase/migrations/002_storage_setup.sql): Private `bill-uploads` Storage bucket (15 MB limit, MIME allowlist, `auth.uid()` folder RLS).
3. [`003_package_item_aliases.sql`](../supabase/migrations/003_package_item_aliases.sql): `package_item_aliases` table for normalized bundled-supply matching.
4. [`004_versioned_packages_and_statutory_rules.sql`](../supabase/migrations/004_versioned_packages_and_statutory_rules.sql): Date-versioned `(case_code, effective_from)` packages and `statutory_rules` table.
5. [`005_catalog_admin_rls.sql`](../supabase/migrations/005_catalog_admin_rls.sql): Initial catalog write RLS policies.
6. [`006_catalog_admin_and_verification.sql`](../supabase/migrations/006_catalog_admin_and_verification.sql): `profiles.role = 'admin'` enforcement, `is_verified`, and `audits.statutory_discount_type`.
7. [`007_member_eligibility_snapshot.sql`](../supabase/migrations/007_member_eligibility_snapshot.sql): `audits.eligibility_snapshot` (JSONB) and default eligibility fields on `profiles`.
8. [`008_protect_profile_role.sql`](../supabase/migrations/008_protect_profile_role.sql): `prevent_profile_role_escalation` trigger, `member`-locked profile insert policy, and admin-only `DELETE` RLS policies.
9. [`009_circular_versioning_and_facility_ownership.sql`](../supabase/migrations/009_circular_versioning_and_facility_ownership.sql): `circular_number`, `superseded_by`, `facility_ownership`, and `no_ward_bed_available`.
10. [`010_sync_2025_cardiac_dialysis_and_dedup.sql`](../supabase/migrations/010_sync_2025_cardiac_dialysis_and_dedup.sql): Deduplicates unverified AI rows against verified codes and syncs `2025-01-01` active rates for `93458`, `92920`, and `90935` (`PC-2024-0023`).
11. [`011_acr_scale_indexes.sql`](../supabase/migrations/011_acr_scale_indexes.sql): Enables `pg_trgm`, adds `category` column with deterministic backfill, and adds GIN trigram (`procedure_keyword`) + composite B-tree (`case_code, effective_from DESC, effective_to`, `category, effective_to`) indexes for 10,000+ rows.

### Production Catalog State

- **8,900 active verified** PhilHealth ACR rows (`PC-2024-0037` Annex A: 4,588 ICD-10 medical rates + Annex B: 4,303 RVS surgical rates + `PC-2024-0023` Hemodialysis).
- **17 expired pre-2025 verified** historical rows (`PC-2013-0035`) preserved for admission-date time travel.
- **0 unverified AI rows** (cleaned via `npm run cleanup:ai-rates -- --all`).

### API Route Handlers & Scale Architecture

- `POST /api/audit/ocr` (rate-limited `10/10m`, MIME + magic-byte validation, `isOwnedStoragePath` check, `HTTP 422` non-hospital classification gate + Storage purge, `loadCandidatePackagesForBill`).
- `DELETE /api/audit/[id]` (ownership-verified Storage + DB cleanup).
- `POST /api/audit/chat` (rate-limited `30/10m`, 30-message / 4,000-char caps, `<untrusted_bill_data>` delimiters, `loadCandidatePackagesForBill`).
- `GET/POST /api/rates` (auth-gated `GET` with server-side pagination + scoped aliases; admin-only `POST`).
- `POST /api/rates/compile` (admin-only, rate-limited `10/10m`, targeted candidate diffing), `POST /api/rates/publish` (admin-only atomic version chaining).

---

## Audit Engine & Statutory Compliance

Core modules: [`auditEngine.ts`](../src/lib/auditEngine.ts), [`packageCatalog.ts`](../src/lib/packageCatalog.ts), [`billingClassification.ts`](../src/lib/billingClassification.ts), [`itemMatcher.ts`](../src/lib/itemMatcher.ts):

- **Senior Citizen (RA 9994 / OSCA) & PWD (RA 10754 / PDAO)** differentiation end-to-end.
- **Two-Tier VAT Classification** (`NIRC Sec. 109(G)` VAT-exempt services vs. VAT-inclusive goods) and unified credit classification (`Less: 12% VAT Exemption` folded into `statutory_discount`, never double-counted as cash/HMO payment).
- **Mandatory Deduction Sequence** (`12% VAT Exemption` → `20% Senior/PWD Discount` → `PhilHealth Case Rate` last per **PhilHealth Advisory 2023-0036**).
- **Official ACR Splits & 2nd Case Rate Rule**: RVS `60/40` vs. ICD-10 `70/30` splits, `100% #1 + 50% #2` cap, HCI/PF shortfall subtraction in `fair_out_of_pocket`, and facility/room-aware NBB branching (Malasakit Center RA 11463 vs. DSWD AICS / PCSO MAP / DOH MAIP).

---

## Automated Verification (61 Vitest Tests)

- **`npm test`**: **8 test files / 61 tests passed**:
  - [`auditEngine.test.ts`](../src/lib/__tests__/auditEngine.test.ts) (28 tests)
  - [`acrScale.test.ts`](../src/lib/__tests__/acrScale.test.ts) (9 tests)
  - [`securityHardening.test.ts`](../src/lib/__tests__/securityHardening.test.ts) (8 tests — includes OCR document classification gate)
  - [`packageCatalog.test.ts`](../src/lib/__tests__/packageCatalog.test.ts) (4 tests)
  - [`routes.test.ts`](../src/app/api/__tests__/routes.test.ts) (4 tests)
  - [`auditOverrides.test.ts`](../src/lib/__tests__/auditOverrides.test.ts) (3 tests)
  - [`circularCompiler.test.ts`](../src/lib/__tests__/circularCompiler.test.ts) (3 tests)
  - [`chatbotGuardrails.test.ts`](../src/lib/__tests__/chatbotGuardrails.test.ts) (2 tests)
- **`npx tsc --noEmit`**: Passed (0 errors).
- **`npm run lint`**: Passed (0 errors).

---

## Remaining Nice-to-Have / Future Enhancements

- **Distributed Rate Limiting**: Swap the in-memory sliding window in [`src/lib/rateLimit.ts`](../src/lib/rateLimit.ts) to Upstash Redis for multi-region Vercel serverless instances.
- **Playwright E2E Smoke Tests**: Add end-to-end browser coverage for `/auth`, `/scanner`, `/audits/[id]`, `/audits/[id]/brief`, and `/rates`.
- **Next.js 16 `proxy.ts` Migration**: Evaluate migrating [`src/middleware.ts`](../src/middleware.ts) to Next.js 16's `proxy.ts` convention.
- **Server-Side Chat History (Optional)**: Move Billy chat transcripts from `sessionStorage` to an RLS-protected `chat_messages` table tied to `audits.id` cascade delete.

---

## Related Documentation

- [Feature & Architecture Walkthrough](./features.md)
- [Technical & Healthcare Glossary](./glossary.md)
- [Frequently Asked Questions (Q&A)](./qna.md)
- [Collaborator Environment & Setup Guide](./setup.md)
- [PhilHealth ACR Scale-Up Plan](./acr-scale-plan.md)
