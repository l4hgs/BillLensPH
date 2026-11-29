# BillLens PH — Frequently Asked Questions (Q&A)

Common technical, security, privacy, and Philippine healthcare billing questions about how BillLens PH works.

---

## Table of Contents

- [1. How Does BillLens PH Work Under the Hood? (Architecture & AI)](#1-how-does-billlens-ph-work-under-the-hood-architecture--ai)
- [2. Security Risks & Data Privacy (RA 10173 Compliance)](#2-security-risks--data-privacy-ra-10173-compliance)
- [3. Philippine Healthcare & Billing Logic](#3-philippine-healthcare--billing-logic)
- [Related Documentation](#related-documentation)

---

## 1. How Does BillLens PH Work Under the Hood? (Architecture & AI)

### Q: How do you prevent the AI from hallucinating or guessing PhilHealth prices?

We use a **Hybrid Neuro-Symbolic Architecture**. Google Gemini Vision is only used for perception—reading the uploaded Statement of Account and extracting diagnosis codes, line items, and deductions into structured JSON. Every single peso of financial math, discount ordering, and benefit matching is executed by deterministic TypeScript rules (`auditEngine.ts`) backed by our PostgreSQL database of **8,900 official PhilHealth Circular No. 2024-0037 packages**. The AI never guesses prices.

### Q: How does the system know which PhilHealth rate applies to a bill?

Once Gemini extracts the **ICD-10** diagnosis code, **RVS** procedure code, or clinical description, our backend runs a targeted PostgreSQL lookup (`loadCandidatePackagesForBill`) using `pg_trgm` trigram search indexes and checks the patient's admission date. Because our catalog supports **circular version chaining**, bills from 2024 are audited against 2024 rates, while 2025–2026 bills use the expanded **Circular 2024-0037** rates.

### Q: Why do you split benefits into HCI and PF?

Under PhilHealth All Case Rates, every package is legally divided into two separate caps:
- **HCI (Health Care Institution Fee):** Covers the hospital's room, nursing, routine labs, medicines, and supplies.
- **PF (Professional Fee):** Covers the accredited attending doctor.

Separating them prevents hospitals from using leftover doctor PF caps to pad room charges, or vice versa.

### Q: How do you keep AI token costs low and scanning fast?

Three ways:

1. **Client-side downscaling:** The browser resizes high-resolution phone photos to `1600px` in WebP or JPEG format before uploading, keeping tiny medical codes readable while cutting image token payloads dramatically.
2. **Targeted database retrieval:** Instead of stuffing 8,900 packages into the LLM prompt, we only retrieve the exact matching candidate packages from PostgreSQL.
3. **Bounded chat context:** Billy AI caps chat history at **30 messages** and **4,000 characters per turn**.

---

## 2. Security Risks & Data Privacy (RA 10173 Compliance)

### Q: Hospital bills contain sensitive patient medical and ID information. How do you secure them?

We comply with the **Philippine Data Privacy Act (RA 10173)** through defense-in-depth across database, storage, network, and browser layers:

- **Database & File Isolation:** Every user's audits, line items, and uploaded bill images are isolated using **Supabase Row-Level Security (RLS)** and user-owned storage paths (`<user_id>/...`), so no user can ever access another user's records.
- **Browser Hygiene:** Billy AI chat transcripts are stored strictly in tab-scoped `sessionStorage` rather than persistent `localStorage`, and all session keys wipe automatically when the user signs out.
- **Transport & HTTP Hardening:** We enforce `Content-Security-Policy` (CSP), `Strict-Transport-Security` (HSTS), `X-Frame-Options: DENY`, and `nosniff` headers.

### Q: What happens if someone uploads a fake image, a selfie, or a malicious file?

We have a two-layer upload defense:
1. **Server-Side Binary Inspection:** We verify allowed MIME types and inspect decoded file magic bytes (`JPEG`, `PNG`, `WebP`, `PDF`) so disguised files are blocked immediately.
2. **Gemini Document Classification Gate:** Before any audit is saved, Gemini Vision checks whether the upload is a genuine hospital Statement of Account or medical bill. If not, the backend rejects it with `HTTP 422` and immediately deletes both the staged file from Storage and the draft record—upholding **RA 10173** data minimization.

### Q: Could someone hide malicious instructions inside a hospital bill image or chat message (Prompt Injection)?

We defend against indirect prompt injection by wrapping all untrusted OCR text and bill fields inside sanitized `<untrusted_bill_data>` XML delimiters, stripping control characters and injected closing tags, capping field lengths, and enforcing strict system guardrails so Billy cannot override statutory rules or leak system instructions.

### Q: How do you prevent API abuse or unauthorized admin changes?

- **Sliding-Window Rate Limiting:** Expensive AI endpoints (`/api/audit/ocr`, `/api/audit/chat`, `/api/rates/compile`) are protected by per-user sliding-window rate limits (returning `HTTP 429` with `Retry-After` headers).
- **Database Anti-Escalation Trigger:** A PostgreSQL trigger prevents users from escalating their own `profiles.role` to `admin`, protecting the Circular Compiler from unauthorized rate edits.

---

## 3. Philippine Healthcare & Billing Logic

### Q: How does BillLens PH calculate Senior Citizen and PWD discounts?

Under **RA 9994**, **RA 10754**, and **PhilHealth Advisory No. 2023-0036**, hospitals must follow a strict sequence:

1. **Remove 12% VAT first** (for VAT-inclusive pharmacy or outpatient supplies; inpatient hospital services are already VAT-exempt under **NIRC Section 109(G)**).
2. **Deduct the 20% Senior Citizen or PWD discount second.**
3. **Deduct the PhilHealth All Case Rate benefit last.**

Many hospitals deduct PhilHealth first and take 20% only on the smaller leftover balance—BillLens PH automatically detects and flags that sequence violation.

### Q: How do the Profile & Eligibility Settings affect the total bill?

Settings like **PhilHealth Contributor Category** (Direct vs. Indirect/NBB), **Room Type** (Basic Ward vs. Private Room), **MDR/PIN status**, and **Hospital Facility Level** encode real PhilHealth rules. For example, indigent or sponsored members in a basic ward at an accredited government hospital qualify for **No Balance Billing (₱0.00 out-of-pocket)**, whereas choosing a private room legally waives zero co-pay while preserving regular PhilHealth and Senior/PWD discounts.

### Q: What if a patient is confined in a private hospital and still has a large balance after PhilHealth?

No Balance Billing only applies to accredited government hospitals in basic wards. For private hospital balances—or remaining co-pays—Billy AI guides families step-by-step on applying for government medical assistance guarantees such as **DSWD AICS**, **PCSO Medical Access Program (MAP)**, and **DOH MAIP**, while government hospital patients are routed to the on-site **Malasakit Center (RA 11463)**.

### Q: Is BillLens PH a replacement for a lawyer or hospital billing officer?

> [!NOTE]
> **No.** BillLens PH is a patient advocacy and financial transparency tool. It gives families verified circular citations, centavo-accurate recomputations, and a print-ready **A4 Negotiation Brief** so they can ask informed questions at the hospital billing counter or Malasakit Center—turning an intimidating discharge process into a transparent conversation.

---

## Related Documentation

- [Feature & Architecture Walkthrough](./features.md)
- [Technical & Healthcare Glossary](./glossary.md)
- [Collaborator Environment & Setup Guide](./setup.md)
- [PhilHealth ACR Scale-Up Plan](./acr-scale-plan.md)
- [Project Status](./status.md)
