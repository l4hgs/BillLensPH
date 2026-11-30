# BillLens PH — Collaborator Environment & Setup Guide

Welcome to **BillLens PH**! This guide walks you through setting up your local development environment, connecting Supabase (Database, Auth, and Storage), importing the PhilHealth ACR catalog, and running the application from scratch.

---

## Table of Contents

- [1. Prerequisites](#1-prerequisites)
- [2. Clone & Install Dependencies](#2-clone--install-dependencies)
- [3. Configure Environment Variables (`.env.local`)](#3-configure-environment-variables-envlocal)
- [4. Database, Storage & Catalog Setup (Fresh Supabase Projects)](#4-database-storage--catalog-setup-fresh-supabase-projects)
- [5. Authentication Configuration (Google OAuth & Email)](#5-authentication-configuration-google-oauth--email)
- [6. Running & Verifying Locally](#6-running--verifying-locally)
- [Related Documentation](#related-documentation)

---

## 1. Prerequisites

Ensure the following tools are installed on your machine:
* **Node.js**: `v20.x` or later (`node -v`)
* **npm**: `v10.x` or later (`npm -v`)
* **Git**: `v2.x` or later (`git --version`)
* **Python 3.10+** *(optional, only needed to re-parse official PhilHealth Annex PDFs with `pdfplumber`)*
* **Supabase Account**: Access to the team Supabase project (or your own project at [supabase.com](https://supabase.com))
* **Google AI Studio Account**: A Gemini API key from [aistudio.google.com](https://aistudio.google.com)

---

## 2. Clone & Install Dependencies

```bash
git clone https://github.com/l4hgs/BillLensPH.git
cd BillLensPH
npm install
```

---

## 3. Configure Environment Variables (`.env.local`)

Copy the example environment file to create your local `.env.local`:

```bash
cp .env.local.example .env.local
```

Open `.env.local` and configure the required variables:

```env
# Supabase Configuration
NEXT_PUBLIC_SUPABASE_URL=https://<your-project-ref>.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=<your-anon-public-jwt-key>

# Server-Only Supabase Service Role Key (used by auth callback cleanup & CLI bulk importers)
SUPABASE_SERVICE_ROLE_KEY=<your-service-role-key>

# Google Gemini API Key (AI Vision OCR, Case Rate Discovery & Billy Copilot)
GEMINI_API_KEY=<your-gemini-api-key>
```

> [!IMPORTANT]
> Never commit `.env.local` or `/data/` to Git. Both are listed in `.gitignore`.

---

## 4. Database, Storage & Catalog Setup (Fresh Supabase Projects)

If connecting to the shared team Supabase project, migrations and the 8,900-row PhilHealth ACR catalog are already live.

For a **brand-new Supabase instance**, open **Supabase Dashboard → SQL Editor** and run all migrations inside `supabase/migrations/` in numerical order (`001` through `011`):
1. `001_initial_schema.sql` — Core tables (`profiles`, `audits`, `philhealth_packages`) & RLS
2. `002_storage_setup.sql` — Private `bill-uploads` bucket & `auth.uid()` folder RLS
3. `003_package_item_aliases.sql` — Normalized bundled-supply matcher aliases
4. `004_versioned_packages_and_statutory_rules.sql` — Date-versioned packages & `statutory_rules`
5. `005_catalog_admin_rls.sql` — Initial catalog write policies
6. `006_catalog_admin_and_verification.sql` — Admin role enforcement, `is_verified`, `statutory_discount_type`
7. `007_member_eligibility_snapshot.sql` — `eligibility_snapshot` & NBB member fields
8. `008_protect_profile_role.sql` — Privilege-escalation trigger on `profiles.role` & admin `DELETE` policies
9. `009_circular_versioning_and_facility_ownership.sql` — `circular_number`, `superseded_by`, `facility_ownership`
10. `010_sync_2025_cardiac_dialysis_and_dedup.sql` — Deduplicates AI rows & syncs `93458`, `92920`, `90935`
11. `011_acr_scale_indexes.sql` — `pg_trgm`, `category` column + backfill, and scale indexes

Then seed baseline rates or import the full PhilHealth Circular No. 2024-0037 Annex CSVs (see [acr-scale-plan.md](./acr-scale-plan.md)):

```bash
# Baseline seed (18 core packages + aliases)
npm run seed:packages

# Full 8,900+ ACR bulk import (requires SUPABASE_SERVICE_ROLE_KEY in .env.local)
npm run import:acr -- --file data/annex_a.csv --circular PC-2024-0037 --effective-from 2025-01-01
npm run import:acr -- --file data/annex_b.csv --circular PC-2024-0037 --effective-from 2025-01-01
```

---

## 5. Authentication Configuration (Google OAuth & Email)

In **Supabase Dashboard → Authentication → URL Configuration**:
* Set **Site URL** to `http://localhost:3000` (or your Vercel production URL).
* Add `http://localhost:3000/auth/callback` under **Redirect URLs**.
* For Google OAuth, enable **Google** under **Authentication → Providers** and register `https://<your-project-ref>.supabase.co/auth/v1/callback` in Google Cloud Console.

---

## 6. Running & Verifying Locally

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) in your browser.

### Available Scripts
| Command | Description |
| :--- | :--- |
| `npm run dev` | Starts Next.js 16 Turbopack dev server on port `3000` |
| `npm run build` | Builds the production bundle |
| `npm run start` | Runs the compiled production server |
| `npm run lint` | Runs ESLint across the codebase |
| `npm test` | Runs the full Vitest test suite (`59` tests across `8` files) |
| `npx tsc --noEmit` | Runs full TypeScript type checking |
| `npm run seed:packages` | Syncs the 18 baseline packages & aliases |
| `npm run import:acr -- ...` | Bulk-imports PhilHealth ACR CSV/JSON annexes in 500-row batches |
| `npm run cleanup:ai-rates -- --dry-run` | Audits/removes unverified AI-discovered rows from `philhealth_packages` |

---

## Related Documentation

- [Feature & Architecture Walkthrough](./features.md)
- [Technical & Healthcare Glossary](./glossary.md)
- [Frequently Asked Questions (Q&A)](./qna.md)
- [PhilHealth ACR Scale-Up Plan](./acr-scale-plan.md)
- [Project Status](./status.md)
