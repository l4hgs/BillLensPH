# BillLens PH — Feature & Architecture Walkthrough

A technical walkthrough of BillLens PH's five core modules—from token-efficient multimodal OCR and deterministic PhilHealth auditing to the 8,900-package case rate directory, Billy AI Copilot, and Philippine healthcare policy defaults.

---

## Table of Contents

- [1. Scan Hub — Token-Efficient Multimodal OCR & Security Gate](#1-scan-hub--token-efficient-multimodal-ocr--security-gate)
- [2. Audit Workspace — Hybrid Neuro-Symbolic Engine & HCI vs. PF Splits](#2-audit-workspace--hybrid-neuro-symbolic-engine--hci-vs-pf-splits)
- [3. Benefit Case Rates Directory — 8,900 Verified Packages & Circular Versioning](#3-benefit-case-rates-directory--8900-verified-packages--circular-versioning)
- [4. Billy AI Copilot — Taglish, Token-Bounded & Privacy-First](#4-billy-ai-copilot--taglish-token-bounded--privacy-first)
- [5. Profile & Eligibility Defaults — Encoding Philippine Healthcare Policy](#5-profile--eligibility-defaults--encoding-philippine-healthcare-policy)
- [Related Documentation](#related-documentation)

---

## 1. Scan Hub — Token-Efficient Multimodal OCR & Security Gate

Once signed in—protected by **Next.js middleware** and **Supabase SSR PKCE cookies**—users arrive at the **Scan Hub**, where they upload multi-page PDFs or snap photos of an **Itemized Statement of Account (ISA)** or **PhilHealth Claim Form 2 (CF2)**.

High-resolution multi-page hospital photos can quickly burn vision tokens and stall inference, so we engineered a token-efficient ingestion pipeline:

- **Client-Side Image Downscaling:** The browser downscales images to `1600px` in WebP or JPEG format—keeping tiny RVS and ICD-10 codes legible while cutting payload size dramatically.
- **Server-Side Security Enforcement (`POST /api/audit/ocr`):** Enforces per-user sliding-window rate limiting, MIME and decoded magic-byte validation, and Supabase Storage ownership checks under Row-Level Security (RLS).
- **Gemini Vision Classification Gate:** Runs in strict JSON mode with a `25s` timeout and `429`/`503` exponential backoff. If someone uploads a non-bill image (such as a selfie or restaurant receipt), the backend rejects it immediately with `HTTP 422`, deletes the uploaded file and draft record to uphold **RA 10173** data minimization, and saves downstream tokens.
- **Multi-Page Overlap Deduplication:** For valid multi-page statements, Gemini extracts compact structured JSON and deduplicates overlapping camera shots across pages before handing off to the deterministic rule engine.

---

## 2. Audit Workspace — Hybrid Neuro-Symbolic Engine & HCI vs. PF Splits

Once extraction completes, users enter the **Audit Workspace**, powered by a **Hybrid Neuro-Symbolic Architecture**—Gemini handles perception, while deterministic TypeScript (`auditEngine.ts`) handles every peso of math, verified by **61 automated Vitest tests**.

Instead of stuffing all 8,900 PhilHealth packages into an LLM prompt—or hitting Supabase PostgREST's 1,000-row query cap—the backend extracts detected **ICD-10** or **RVS** codes and clinical keywords to run a targeted PostgreSQL lookup (`loadCandidatePackagesForBill`), pulling only matching packages and their scoped supply aliases.

For example, on a **Typhoid Fever (`A01.0`)** statement, the engine resolves the official **PhilHealth Circular No. 2024-0037** benefit of **₱19,500.00** and enforces its two legally separate caps:

| Component | Share (Example: `A01.0`) | What It Covers |
| :--- | :---: | :--- |
| **HCI (Health Care Institution Fee)** | **₱13,650.00** | The hospital's share covering room and board, nursing, routine labs, standard medications, and bundled supplies. |
| **PF (Professional Fee)** | **₱5,850.00** | The accredited physician's share for consultations and procedures. |

> [!IMPORTANT]
> Separating **HCI** from **PF** matters because hospitals cannot use unused doctor PF caps to pad facility charges, or vice versa. If a hospital only credits an outdated ₱13,000.00 rate, BillLens PH flags the exact **₱6,500.00 shortfall**, reconciles the **RA 9994 Senior Citizen** discount and **NIRC Sec. 109(G)** VAT rules in the legally mandated **PhilHealth Advisory 2023-0036** sequence (`VAT first → 20% discount second → PhilHealth last`), and lets the patient edit any OCR misread non-destructively or click **Export Brief** for a print-ready **A4 Negotiation Brief**.

---

## 3. Benefit Case Rates Directory — 8,900 Verified Packages & Circular Versioning

Every audit is backed by the **Benefit Case Rates Directory**—**8,900 active verified packages** parsed from **Annex A (ICD-10)** and **Annex B (RVS)** of **PhilHealth Circular No. 2024-0037**, plus the updated **₱6,350 Hemodialysis** rate under **PC-2024-0023**, with zero unverified AI clutter.

Each entry displays the fixed benefit, explicit **HCI** and **PF** caps, and bundled inclusions. Under the hood:

- **Sub-Second Search & Pagination:** PostgreSQL is indexed with `pg_trgm` trigram GIN indexes, category B-tree indexes, and server-side pagination (`50` rows per page).
- **Admission-Date Time Travel:** Expired pre-2025 circular rows are retained behind the **Include Expired Pre-2025 Rates** toggle so older 2024 bills are audited against 2024 rules.
- **Admin Circular Compiler:** An admin-only tool (protected by a Postgres `profiles.role` anti-escalation trigger) ingests future circulars with diff previews and atomic version chaining—no code deploy required.

---

## 4. Billy AI Copilot — Taglish, Token-Bounded & Privacy-First

**Billy** is a context-aware billing and subsidy navigator that responds in warm, accessible **Taglish** by default—guiding families step-by-step on:

- **PhilHealth All Case Rates (ACR)** and Z-Benefits
- **Malasakit Centers (RA 11463)** for accredited government hospitals
- **DSWD AICS, PCSO MAP, and DOH MAIP** for private hospital balances
- Switchable **General Billing Context** when no specific bill is attached

> [!NOTE]
> **Token & Prompt-Injection Guardrails:** To keep token costs predictable and defend against indirect prompt injection from malicious bill text, Billy caps chat history at **30 messages** and **4,000 characters per turn**, sanitizes and truncates OCR fields, and isolates the active audit summary inside `<untrusted_bill_data>` XML delimiters. For **RA 10173** privacy on shared devices, transcripts stay strictly in tab-scoped `sessionStorage` and wipe automatically on sign-out.

---

## 5. Profile & Eligibility Defaults — Encoding Philippine Healthcare Policy

Profile settings encode real Philippine healthcare policy directly into the deterministic audit engine:

- **Contributor Category, Room Type & Inferred Facility Ownership (Government vs. Private):** Determine **No Balance Billing (₱0.00 co-pay)** eligibility—NBB applies to accredited government hospitals in basic wards (with an involuntary no-ward-bed exception), whereas choosing a private room or private facility waives zero co-pay while preserving PhilHealth and Senior/PWD discounts.
- **MDR / PIN Presented:** Triggers **Universal Health Care (RA 11223) Point-of-Service** guidance so families know how to retrieve their PIN before discharge.
- **Facility Level:** Aligns audit logic with DOH hospital accreditation tiers.

> [!TIP]
> Leaving defaults on **Auto / Not Sure** keeps onboarding frictionless: patients aren't blocked if they don't know their DOH facility class, and Gemini Vision infers ownership and ward context directly from the uploaded statement whenever printed.

---

## Related Documentation

- [Technical & Healthcare Glossary](./glossary.md)
- [Frequently Asked Questions (Q&A)](./qna.md)
- [Collaborator Environment & Setup Guide](./setup.md)
- [PhilHealth ACR Scale-Up Plan](./acr-scale-plan.md)
- [Project Status](./status.md)
