<div align="center">
  <a href="https://billlens-ph-rccocantos.vercel.app/">
    <img src="public/logo-header-white.png" alt="BillLens PH" width="220" />
  </a>

  <h1>BillLens PH</h1>

  <p>
    <strong>Philippine Hospital Statement Auditor, PhilHealth ACR Verifier &amp; Billing Advocacy Workspace</strong>
  </p>

  <p>
    <a href="https://billlens-ph-rccocantos.vercel.app/"><strong>Live App</strong></a>
    &middot;
    <a href="https://github.com/l4hgs/BillLensPH">Repository</a>
    &middot;
    <a href="#screenshots">Screenshots</a>
    &middot;
    <a href="#documentation">Documentation</a>
    &middot;
    <a href="#getting-started">Getting Started</a>
    &middot;
    <a href="#key-screens--workflows">Key Screens</a>
  </p>

  <p>
    <img src="https://img.shields.io/badge/Next.js-16.4.6-0F172A?style=flat-square&logo=nextdotjs&logoColor=white" alt="Next.js 16.4.6" />
    <img src="https://img.shields.io/badge/React-19.3-2563EB?style=flat-square&logo=react&logoColor=white" alt="React 19.3" />
    <img src="https://img.shields.io/badge/TypeScript-5-0F172A?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript 5" />
    <img src="https://img.shields.io/badge/Tailwind_CSS-v4-2563EB?style=flat-square&logo=tailwindcss&logoColor=white" alt="Tailwind CSS v4" />
    <img src="https://img.shields.io/badge/Supabase-Postgres_&_RLS-0F172A?style=flat-square&logo=supabase&logoColor=white" alt="Supabase" />
    <img src="https://img.shields.io/badge/Google_Gemini-Vision_&_Chat-2563EB?style=flat-square&logo=googlegemini&logoColor=white" alt="Google Gemini" />
  </p>
</div>

---

## Table of Contents

- [Overview](#overview)
- [Screenshots](#screenshots)
- [Key Screens & Workflows](#key-screens--workflows)
- [Documentation](#documentation)
- [Tech Stack](#tech-stack)
- [Project Structure](#project-structure)
- [Getting Started](#getting-started)
- [Official Reference Portals](#official-reference-portals)
- [Data Privacy & Disclaimer](#data-privacy--disclaimer)

---

## Overview

**BillLens PH** translates complex Philippine hospital Itemized Statements of Account (ISAs) and Statements of Account (SOAs) into transparent, line-by-line financial audits using a **Hybrid Neuro-Symbolic Architecture**—Google Gemini Vision handles perception while deterministic TypeScript rules handle every peso of math (verified by **82 automated Vitest tests**).

- **PhilHealth Case Rate Verification:** Cross-references procedures and diagnoses against **8,900+ verified official PhilHealth All-Case-Rates (ACR)** packages (Annex A ICD-10 + Annex B RVS), including **Circular 2024-0037** (+50% ACR) tariff updates, historical pre-2025 circular time travel, and explicit HCI/PF splits.
- **Anti-Unbundling Enforcement:** Flags routine operating room supplies, basic packs, and standard medications that are prohibited from separate out-of-pocket billing when bundled into a claimed case rate.
- **Statutory Discount Sequencing:** Enforces legal deduction order under **RA 9994** (Expanded Senior Citizens Act), **RA 10754** (PWD Act), and **NIRC Sec. 109(G)** (12% VAT exemption → 20% discount → PhilHealth deduction last per **PhilHealth Advisory 2023-0036**).
- **Billy AI Copilot (Taglish):** Context-aware billing and subsidy navigator guiding families on PhilHealth ACR, **Malasakit Centers (RA 11463)**, **DSWD AICS**, **PCSO MAP**, and **DOH MAIP**—with a switchable General Billing Context.
- **A4 Negotiation & Subsidy Briefs:** Generates formal, print-ready hospital billing dispute letters and Malasakit Center assistance briefs.

---

## Screenshots

<p align="center">
  <strong>Interactive Landing Hero &amp; Convex Magnifying Lens</strong><br />
  <img src="public/screenshots/landing.jpg" alt="BillLens PH Landing Page Hero" width="100%" />
</p>

<p align="center">
  <strong>Audit Studio — Side-by-Side Statement Viewer, Traffic-Light Triage &amp; Ask Billy Drawer</strong><br />
  <img src="public/screenshots/audit-studio.jpg" alt="BillLens PH Audit Studio" width="100%" />
</p>

<table>
  <tr>
    <td align="center" width="50%">
      <strong>Audited Hospital Statements &amp; Protection Total</strong><br /><br />
      <img src="public/screenshots/audits-list.jpg" alt="BillLens PH Audited Hospital Statements" width="100%" />
    </td>
    <td align="center" width="50%">
      <strong>PhilHealth Case Rates Directory (8,900+ Verified)</strong><br /><br />
      <img src="public/screenshots/rates-directory.jpg" alt="BillLens PH PhilHealth Case Rates Directory" width="100%" />
    </td>
  </tr>
</table>

<p align="center">
  <strong>Billy AI Billing Navigator — Context-Aware Hospital &amp; Subsidy Copilot</strong><br />
  <img src="public/screenshots/billy-chatbot.jpg" alt="BillLens PH Billy AI Billing Navigator" width="100%" />
</p>

---

## Key Screens & Workflows

| Screen                 | Route                                                           | Purpose                                                                                                                                                                                        |
| :--------------------- | :-------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Landing Page**       | [`/`](https://billlens-ph-rccocantos.vercel.app/)               | Public marketing overview with an interactive convex magnifying-lens hero, scroll-reactive vector backdrop, and statutory inspection showcase.                                                 |
| **Scan Hub**           | [`/scanner`](https://billlens-ph-rccocantos.vercel.app/scanner) | Auth-gated camera capture and multi-page dropzone with client-side `1600px` WebP/JPEG compression, pre-scan PhilHealth/ward parameters, `HTTP 422` non-bill rejection gate, and persistent background OCR/audit progress. |
| **Audits**             | [`/audits`](https://billlens-ph-rccocantos.vercel.app/audits)   | Searchable, time-filtered list (`Today`, `This week`, `Older`, `All Documents`) of audited statements with total protection savings, thumbnails, and layout-matched skeletons.                 |
| **Audit Studio**       | `/audits/[id]`                                                  | Split-screen statement viewer paired with 4-tier Traffic-Light categorization (`Fully Covered`, `Review-Worthy`, `Verify Items`, `Out-of-Pocket`), inline overrides, and **Ask Billy** drawer. |
| **Negotiation Brief**  | `/audits/[id]/brief`                                            | Formal A4 portrait printable (`@media print`) dispute and Malasakit Center cover letter with signatory customization and plain-text copy.                                                      |
| **PhilHealth Rates**   | [`/rates`](https://billlens-ph-rccocantos.vercel.app/rates)     | Server-side paginated directory of 8,900+ verified PhilHealth ACR packages with category tabs, expired pre-2025 rate toggle, and admin Circular Compiler.                        |
| **AI Chatbot (Billy)** | [`/chatbot`](https://billlens-ph-rccocantos.vercel.app/chatbot) | Full-height (`dvh`-aware) conversational billing navigator responding in warm Taglish by default, with switchable General Billing Context, active audit grounding, and `sessionStorage` privacy. |
| **Profile & Account**  | [`/auth`](https://billlens-ph-rccocantos.vercel.app/auth)       | Single-screen Sign In / Create Account view (Google OAuth & Email) and saved member defaults for contributor category, ward type, MDR/PIN, and facility level.                                 |

---

## Documentation

Detailed technical, security, setup, and Philippine healthcare reference guides live in [`docs/`](./docs):

| Guide | Description |
| :--- | :--- |
| [Feature & Architecture Walkthrough](./docs/features.md) | Deep dive into Scan Hub OCR, Audit Workspace HCI/PF splits, 8,900+ ACR directory, Billy Copilot, and eligibility defaults. |
| [Technical & Healthcare Glossary](./docs/glossary.md) | Reference definitions for AI/token-efficiency, Postgres/search, RA 10173 security, and Philippine healthcare billing terms. |
| [Frequently Asked Questions (Q&A)](./docs/qna.md) | Answers on Hybrid Neuro-Symbolic architecture, prompt-injection/upload defenses, and Senior/PWD/NBB billing rules. |
| [Collaborator Environment & Setup Guide](./docs/setup.md) | Step-by-step local setup, Supabase migrations (`001`–`011`), Google OAuth config, and ACR bulk import commands. |
| [8,900+ PhilHealth ACR Scale-Up Plan](./docs/acr-scale-plan.md) | Architecture for `pg_trgm` indexing, bulk CLI ingestion, server-side pagination, and targeted candidate querying. |
| [Project Status](./docs/status.md) | Current deployment state, applied migrations, API route inventory, and automated verification ledger (`59` Vitest tests). |

---

## Tech Stack

| Layer                       | Technologies                                                                                                                                                                 |
| :-------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Framework & Language**    | [Next.js 16.4.6](https://nextjs.org/) (App Router, Turbopack), [React 19.3](https://react.dev/), [TypeScript 5](https://www.typescriptlang.org/)                             |
| **Styling & UI**            | [Tailwind CSS v4](https://tailwindcss.com/), [Lucide React](https://lucide.dev/) (full-width non-bento editorial layout, `44px` tap targets, unified auto-dismissing toasts) |
| **Backend, Auth & Storage** | [Supabase](https://supabase.com/) (PostgreSQL, SSR Cookie Auth, Row-Level Security, private `bill-uploads` bucket)                                                           |
| **AI & Streaming**          | Google Gemini via [Vercel AI SDK](https://sdk.vercel.ai/) (`ai`, `@ai-sdk/google`, `@ai-sdk/react`)                                                                          |
| **Quality & Testing**       | [Vitest 5](https://vitest.dev/), [ESLint 9](https://eslint.org/) (`eslint-config-next`)                                                                                      |

---

## Project Structure

```text
BillLensPH/
├── data/                                   # Official PhilHealth Annex A & B PDFs and parsed CSVs
├── docs/                                   # Architecture walkthrough, glossary, Q&A, setup, ACR plan & status
├── public/                                 # Brand logos, screenshots, Billy assets & icons
├── scripts/
│   ├── import-acr-bulk.mjs                 # Deterministic 500-row batch PhilHealth ACR CSV/JSON importer
│   ├── parse-acr-pdf.py                    # Official PhilHealth Annex A & B PDF parser (pdfplumber)
│   ├── cleanup-unverified-ai.mjs           # Catalog audit & unverified AI row cleanup CLI
│   └── seed-packages.mjs                   # Baseline 18-package PhilHealth ACR seed script
├── supabase/
│   ├── migrations/                         # Reproducible SQL migrations (001–011)
│   ├── seeds/                              # PhilHealth ACR seed SQL datasets
│   └── seed_circular_2024_0037.sql         # Circular 2024-0037 (+50% ACR) seed script
└── src/
    ├── app/
    │   ├── (auth)/auth/page.tsx            # Server entry for Sign In / Create Account & Profile defaults
    │   ├── api/
    │   │   ├── __tests__/routes.test.ts    # Vitest API route auth, role, OCR & validation tests
    │   │   ├── audit/ocr/route.ts          # Multimodal Gemini Vision OCR, 422 bill gate & audit engine
    │   │   ├── audit/[id]/route.ts         # Ownership-verified audit & Storage deletion endpoint
    │   │   ├── audit/chat/route.ts         # Taglish Billy streaming chat with <untrusted_bill_data> guards
    │   │   ├── auth/signin/route.ts        # Email/password sign-in API handler
    │   │   ├── rates/route.ts              # Server-side paginated ACR catalog API (GET/POST)
    │   │   ├── rates/compile/route.ts      # Admin Circular Compiler PDF diff endpoint
    │   │   └── rates/publish/route.ts      # Admin atomic circular version-chaining publisher
    │   ├── audits/
    │   │   ├── (list)/                     # Document Archive route & route loading skeleton
    │   │   └── [id]/                       # Audit Studio & printable A4 Negotiation Brief routes
    │   ├── auth/callback/route.ts          # Supabase OAuth PKCE callback handler
    │   ├── chatbot/page.tsx                # Full-screen AI Chatbot ("Billy") view
    │   ├── copilot/page.tsx                # Copilot redirect / entry view
    │   ├── rates/page.tsx                  # PhilHealth ACR directory & circular manager
    │   ├── scanner/page.tsx                # Scan Hub ingestion & staging controller
    │   ├── globals.css                     # Tailwind CSS v4, print A4 rules & reduced-motion animations
    │   ├── layout.tsx                      # Root layout (Header + MobileContainer + BottomNav + AppProviders)
    │   └── page.tsx                        # Server entry for Home landing view
    ├── components/
    │   ├── audit/                          # AuditChatbotDrawer, AuditCopilotDrawer, AuditLineItemRow,
    │   │                                   # AuditParametersModal, AuditSkeletons, NegotiationBriefDocument,
    │   │                                   # OverrideModal, SideBySideBillViewer, TrafficLight
    │   ├── auth/                           # AuthClient (single-screen auth + profile defaults)
    │   ├── home/                           # HomeClient (interactive convex lens hero & inspection tabs)
    │   ├── layout/                         # Header, BottomNav, MobileContainer
    │   ├── providers/                      # AppProviders, ToastProvider, BackgroundScanToast,
    │   │                                   # ScanBackgroundProvider, ChatbotBackgroundProvider
    │   ├── rates/                          # CircularCompilerModal (admin PDF circular diff & publisher)
    │   ├── scanner/                        # ScannerViewfinder, StatementStagingCard
    │   └── ui/                             # button, badge, card, select-menu
    ├── data/
    │   └── philhealth_catalog.json         # Baseline PhilHealth ACR catalog JSON
    ├── lib/
    │   ├── supabase/                       # Browser, Server, Middleware clients & clockSkewFetch
    │   ├── __tests__/                      # 8 Vitest suites (audit math, SOA scenarios, security, ACR, Billy)
    │   ├── auditEngine.ts                  # PhilHealth ACR matching, unbundling & Senior/PWD engine
    │   ├── auditOverrides.ts               # Non-destructive manual override diffing & recalculation
    │   ├── billingClassification.ts        # Billing line & two-tier VAT classification helpers
    │   ├── chatbotPrompt.ts                # Billy Taglish system prompt & indirect prompt-injection guards
    │   ├── circularCompiler.ts             # PhilHealth circular PDF parser & tariff diff compiler
    │   ├── gemini.ts                       # Gemini Vision extraction, 422 validation & retry helpers
    │   ├── imageCompression.ts             # Client-side canvas downscaler (max 1600px, WebP/JPEG)
    │   ├── itemMatcher.ts                  # ACR inclusion & alias matching
    │   ├── packageCatalog.ts               # Targeted Postgres ACR loader (loadCandidatePackagesForBill)
    │   ├── rateLimit.ts                    # Per-user sliding-window rate limiter (HTTP 429)
    │   ├── sampleAudits.ts                 # Built-in hospital ISA fixtures
    │   ├── uploadSecurity.ts               # Magic-byte validation & storage ownership checks
    │   └── utils.ts                        # PHP currency formatting (formatPHP) & class utilities
    ├── types/
    │   └── audit.ts                        # Shared audit, OCR, eligibility & override TypeScript types
    └── middleware.ts                       # SSR auth session refresh & protected route middleware
```

---

## Getting Started

### Prerequisites

- Node.js `>= 20`
- A [Supabase](https://supabase.com/) project with the SQL migrations in `supabase/` applied
- A Google Gemini API key

### Installation & Local Development

1. **Install dependencies:**

   ```bash
   npm install
   ```

2. **Configure environment variables:**

   Copy `.env.local.example` to `.env.local` and supply values for:
   - `NEXT_PUBLIC_SUPABASE_URL`
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY`
   - `SUPABASE_SERVICE_ROLE_KEY` *(server-only; used by auth callback cleanup & CLI bulk importers)*
   - `GEMINI_API_KEY`

   For full database migrations (`001`–`011`), Google OAuth configuration, and 8,900+ ACR bulk import steps, see the [Collaborator Environment & Setup Guide](./docs/setup.md).

3. **Run the development server:**

   ```bash
   npm run dev
   ```

   Open [http://localhost:3000](http://localhost:3000) in your browser.

4. **Run verification checks:**

   ```bash
   npm run lint
   npm test
   npx tsc --noEmit
   ```

---

## Official Reference Portals

- [PhilHealth Member Portal](https://memberinquiry.philhealth.gov.ph)
- [Department of Health (DOH)](https://doh.gov.ph)
- [National Commission of Senior Citizens (NCSC)](https://ncsc.gov.ph)

---

## Data Privacy & Disclaimer

> [!NOTE]
> BillLens PH is designed in alignment with the **Philippine Data Privacy Act of 2012 (RA 10173)**, featuring user-isolated Row-Level Security, private statement storage (`bill-uploads`), automatic purging of rejected non-bill uploads (`HTTP 422`), and tab-scoped `sessionStorage` chat isolation that wipes on sign-out. All audit breakdowns, case-rate estimates, and Billy responses are provided for hospital billing transparency and financial assistance navigation only, and do not constitute formal medical, legal, or official PhilHealth adjudication.
