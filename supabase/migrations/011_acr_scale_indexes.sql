-- ==============================================================================
-- Migration 011: PhilHealth ACR Scale Indexes & Package Category Column
-- ==============================================================================
-- Prepares `public.philhealth_packages` for 9,000+ official PhilHealth ACR rows:
-- 1. Enables `pg_trgm` for fast case-insensitive substring (`ILIKE`) search.
-- 2. Adds `category` column with CHECK constraint and deterministic backfill
--    so server-side category filtering and pagination counts run natively in SQL.
-- 3. Adds GIN trigram index on `procedure_keyword`, composite B-tree index on
--    `(case_code, effective_from DESC, effective_to)`, and B-tree index on
--    `(category, effective_to)`.
-- ==============================================================================

-- 1. Enable pg_trgm extension for fast trigram ILIKE search
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- 2. Add `category` column for server-side filtering & pagination
ALTER TABLE public.philhealth_packages
  ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'General'
  CHECK (category IN ('Surgical', 'Medical', 'Cardiovascular', 'Maternal', 'Renal', 'General'));

-- 3. Deterministic backfill of `category` on existing rows
UPDATE public.philhealth_packages
SET category = CASE
  WHEN procedure_keyword ~* '(cholecystectomy|appendectomy|cataract|hernia|herniorrhaphy|hysterectomy|repair|thyroidectomy|mastectomy|laparoscop|craniotomy|amputation|excision|resection|arthroplasty|fracture|debridement|tonsillectomy|prostatectomy)' THEN 'Surgical'
  WHEN procedure_keyword ~* '(coronary|angio|cardiac|hypertens|myocardial|arrhythmia|heart|aortic|pacemaker|stent|bypass|valve)' OR case_code ~* '^I[0-9]' THEN 'Cardiovascular'
  WHEN procedure_keyword ~* '(delivery|cesarean|caesarean|matern|nsd|obstetric|pregnan|ectopic|pre-?eclampsia|eclampsia|postpartum|abortion)' OR case_code ~* '^O[0-9]' OR case_code IN ('59400', '59510') THEN 'Maternal'
  WHEN procedure_keyword ~* '(dialysis|hemodialysis|peritoneal|renal|kidney|nephrit|nephrolith|ureter|urinary|pyelonephritis|uti)' OR case_code ~* '^N[0-3]' OR case_code = '90935' THEN 'Renal'
  WHEN case_code ~ '^[0-9]{5}$' THEN 'Surgical'
  WHEN case_code ~* '^[A-Z]' OR procedure_keyword ~* '(pneumonia|dengue|gastroenteritis|diabetes|asthma|sepsis|typhoid|tuberculosis|stroke|infarction|bronchitis|infection|fever)' THEN 'Medical'
  ELSE 'General'
END
WHERE category = 'General';

-- 4. Performance indexes for 10,000+ rows
CREATE INDEX IF NOT EXISTS idx_philhealth_packages_keyword_trgm
  ON public.philhealth_packages
  USING gin (procedure_keyword gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_philhealth_packages_code_effective
  ON public.philhealth_packages (case_code, effective_from DESC, effective_to);

CREATE INDEX IF NOT EXISTS idx_philhealth_packages_category_effective_to
  ON public.philhealth_packages (category, effective_to);
