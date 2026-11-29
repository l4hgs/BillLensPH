# BillLens PH — Technical & Healthcare Glossary

Quick reference for the AI architecture, database, security, and Philippine healthcare billing terminology used across BillLens PH.

---

## Table of Contents

- [1. AI, Architecture & Token Efficiency Terms](#1-ai-architecture--token-efficiency-terms)
- [2. Database, Search & Backend Terms](#2-database-search--backend-terms)
- [3. Security & Data Privacy Terms (RA 10173 Compliance)](#3-security--data-privacy-terms-ra-10173-compliance)
- [4. Philippine Healthcare & PhilHealth Billing Terms](#4-philippine-healthcare--philhealth-billing-terms)
- [Related Documentation](#related-documentation)

---

## 1. AI, Architecture & Token Efficiency Terms

| Term | Definition |
| :--- | :--- |
| **Hybrid Neuro-Symbolic Architecture** | A system design that combines two approaches: **Neural AI** (Gemini Vision) handles perception—reading messy photos and PDFs—while **Symbolic Logic** (deterministic TypeScript rules) performs exact math and legal checks. This prevents the AI from guessing or hallucinating prices. |
| **Gemini Vision (JSON Mode)** | Google's multimodal AI model that reads images and PDFs directly and outputs structured JSON data (diagnosis codes, dates, line items, and totals) instead of free-form paragraphs. |
| **Tokens (Input & Output Tokens)** | The small chunks of text or image data that an AI model processes. High-resolution multi-page photos consume many vision tokens, which slows down responses and increases API cost. |
| **Client-Side Image Downscaling (`1600px` WebP/JPEG)** | Resizing large smartphone photos inside the user's browser before uploading them to the server. Keeping the width at `1600px` preserves tiny medical codes while drastically reducing file size and vision token usage. |
| **Document Classification Gate** | A fast check run by Gemini Vision before saving an audit to verify whether an uploaded file is genuinely a hospital Statement of Account. Non-medical photos (like selfies or restaurant receipts) are rejected immediately with `HTTP 422` so they never create fake audits. |
| **Targeted Candidate Retrieval (`loadCandidatePackagesForBill`)** | Instead of feeding all 8,900 PhilHealth packages into an AI prompt, the backend searches PostgreSQL for only the exact ICD-10 or RVS codes found on the bill and passes only those matching rules to the audit engine. |
| **Exponential Backoff (`429` / `503` Retry)** | An automatic retry strategy where the server waits progressively longer intervals (e.g., `1s`, `2s`, `4s`) if the Gemini API temporarily hits a rate limit (`429`) or busy error (`503`). |
| **Multi-Page Overlap Deduplication** | Logic that detects and merges duplicate line items when a user takes overlapping camera photos of a multi-page hospital statement. |

---

## 2. Database, Search & Backend Terms

| Term | Definition |
| :--- | :--- |
| **PostgreSQL (via Supabase)** | The open-source relational database storing user profiles, saved audits, line items, and the 8,900 official PhilHealth case rate packages. |
| **`pg_trgm` (Trigram GIN Index)** | A PostgreSQL search index that breaks medical names and codes into three-character chunks, allowing instant fuzzy search across thousands of PhilHealth packages even if a user makes a minor spelling typo. |
| **Circular Version Chaining (Effective-Date Time Travel)** | Storing both active (**Circular 2024-0037**) and historical pre-2025 PhilHealth case rates with effective dates so older 2024 hospital bills are audited against the rules active when the patient was admitted. |
| **Admin Circular Compiler** | An internal admin tool on the PhilHealth Rates page that parses new PhilHealth PDF circulars, previews price differences, and updates the live database atomically without needing a code redeploy. |
| **Vitest Automated Test Suite** | An automated testing framework running **61 unit and security tests** to verify that discount math, anti-unbundling rules, and upload guards never break when code is updated. |

---

## 3. Security & Data Privacy Terms (RA 10173 Compliance)

| Term | Definition |
| :--- | :--- |
| **RA 10173 (Philippine Data Privacy Act of 2012)** | The Philippine law protecting sensitive personal and health information (such as hospital diagnoses, PhilHealth PINs, and Senior/PWD IDs). BillLens PH enforces data minimization by immediately deleting rejected non-bill uploads and wiping browser chat transcripts on sign-out. |
| **Row-Level Security (RLS)** | A PostgreSQL database security rule ensuring every user can only read, edit, or delete rows belonging to their own user ID. |
| **Supabase SSR PKCE Cookies** | A secure authentication flow (Proof Key for Code Exchange) managed through Next.js middleware and HTTP cookies so user sessions stay protected against token interception. |
| **Magic-Byte File Verification** | Inspecting the raw binary header bytes of an uploaded file (`JPEG`, `PNG`, `WebP`, or `PDF`) on the server rather than trusting its filename extension, blocking disguised or corrupted files. |
| **Indirect Prompt Injection & XML Delimiters** | A security risk where malicious text hidden inside an uploaded bill tries to trick the AI chatbot into ignoring its rules. BillLens PH isolates untrusted bill data inside sanitized `<untrusted_bill_data>` XML tags and strips control characters so the AI treats bill text strictly as data, never as commands. |
| **Sliding-Window Rate Limiting (`HTTP 429`)** | A server guard that caps how many scans or chat requests a single user can send within a 10-minute window, preventing API abuse or runaway token spend. |
| **HTTP Security Headers (`CSP`, `HSTS`, `X-Frame-Options`)** | Browser security rules sent by Next.js: `Content-Security-Policy` (CSP) blocks unauthorized scripts, `HSTS` forces encrypted HTTPS connections, and `X-Frame-Options: DENY` prevents clickjacking embeds. |
| **`sessionStorage` vs. `localStorage`** | Browser storage modes. BillLens PH keeps Billy AI chat transcripts in tab-scoped `sessionStorage` (which clears automatically when the tab closes or user signs out) instead of permanent `localStorage` so medical conversations aren't left behind on shared devices. |
| **Database Role Anti-Escalation Trigger** | A PostgreSQL security trigger that blocks regular users from modifying their own `profiles.role` to `admin`, protecting the PhilHealth rate catalog from unauthorized changes. |

---

## 4. Philippine Healthcare & PhilHealth Billing Terms

| Term | Definition |
| :--- | :--- |
| **SOA / ISA (Statement of Account / Itemized Statement of Account)** | The hospital billing document listing every room charge, medicine, lab test, doctor fee, and deduction applied before discharge. |
| **PhilHealth All Case Rates (ACR) & Circular No. 2024-0037** | PhilHealth's fixed-benefit payment system where each medical condition (ICD-10 code) or surgical procedure (RVS code) has a set peso coverage cap—expanded by up to 50% under Circular 2024-0037. |
| **HCI (Health Care Institution Fee)** | The hospital facility's share of a PhilHealth case rate package, covering room and board, nursing care, routine labs, standard medications, and bundled operating room supplies. |
| **PF (Professional Fee)** | The accredited doctor's or surgeon's share of a PhilHealth case rate package. HCI and PF caps are legally separate—hospitals cannot use unused PF money to cover room charges. |
| **Anti-Unbundling Rule** | A PhilHealth regulation prohibiting hospitals from charging patients separately for routine surgical supplies, basic packs, or standard medicines that are already included inside the fixed All Case Rate tariff. |
| **No Balance Billing (NBB)** | A policy under the **Universal Health Care Act (RA 11223)** guaranteeing **₱0.00 out-of-pocket co-payment** for indigent, sponsored, 4Ps, and qualified Senior Citizen members confined in basic/ward accommodations at accredited government hospitals. |
| **Point-of-Service (POS) Enrollment** | A rule under **RA 11223** allowing Filipino patients without a printed PhilHealth ID or MDR at admission to be enrolled right at the hospital billing counter so their PhilHealth benefit is still deducted before discharge. |
| **Malasakit Center (RA 11463) & Assistance Programs (AICS, MAP, MAIP)** | Government medical financial assistance desks. **Malasakit Centers** consolidate PhilHealth, DSWD, PCSO, and DOH funds inside government hospitals, while **DSWD AICS**, **PCSO MAP**, and **DOH MAIP** provide guarantee letters for remaining balances in private hospitals. |

> [!IMPORTANT]
> **Mandatory Deduction Sequence (PhilHealth Advisory No. 2023-0036)**  
> The legal order hospitals must follow for **Senior Citizens (RA 9994)** and **PWDs (RA 10754)**:
> 1. **Strip 12% VAT first** (on VAT-inclusive pharmacy or outpatient supplies; inpatient hospital services are already VAT-exempt under **NIRC Section 109(G)**).
> 2. **Deduct the 20% Senior Citizen or PWD discount second.**
> 3. **Deduct the PhilHealth All Case Rate benefit last.**

---

## Related Documentation

- [Feature & Architecture Walkthrough](./features.md)
- [Frequently Asked Questions (Q&A)](./qna.md)
- [Collaborator Environment & Setup Guide](./setup.md)
- [PhilHealth ACR Scale-Up Plan](./acr-scale-plan.md)
- [Project Status](./status.md)
