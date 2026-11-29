-- ==============================================================================
-- Migration 010: Sync 2025 Cardiac & Dialysis Rates & Deduplicate AI Rows
-- ==============================================================================
-- 1. Removes unverified AI-discovered rows (`is_verified = false`) when an
--    official verified (`is_verified = true`) package already exists for the
--    same `case_code`.
-- 2. Idempotently ensures active 2025-01-01 rows exist for:
--    - 93458 (Coronary Angiography, PC-2024-0037: ₱71,250.00)
--    - 92920 (PCI / Angioplasty, PC-2024-0037: ₱135,000.00)
--    - 90935 (Hemodialysis Session, PC-2024-0023: ₱6,350.00)
-- ==============================================================================

-- 1. Clean up any unverified AI-discovered duplicates where a verified row exists
DELETE FROM public.philhealth_packages AS unverified
WHERE unverified.is_verified = false
  AND EXISTS (
    SELECT 1
    FROM public.philhealth_packages AS verified
    WHERE UPPER(TRIM(verified.case_code)) = UPPER(TRIM(unverified.case_code))
      AND verified.is_verified = true
  );

-- 2. Ensure pre-2025 90935 points to PC-2024-0023 if closed out
UPDATE public.philhealth_packages
SET
  effective_to = COALESCE(effective_to, '2024-12-31'),
  superseded_by = 'PC-2024-0023'
WHERE case_code = '90935'
  AND effective_from < '2025-01-01';

-- 3. Insert active 2025-01-01 rows for 93458, 92920, and 90935
INSERT INTO public.philhealth_packages (
  case_code,
  procedure_keyword,
  total_case_rate,
  hci_fee,
  prof_fee,
  effective_from,
  effective_to,
  circular_id,
  circular_number,
  is_verified,
  source_url,
  inclusive_items
)
VALUES
  (
    '93458',
    'Coronary Angiography (Cardiac Catheterization)',
    71250.00,
    42750.00,
    28500.00,
    '2025-01-01',
    NULL,
    '2024-0037',
    'PC-2024-0037',
    true,
    'https://www.philhealth.gov.ph/circulars/2024/',
    ARRAY[
      'Cardiac catheterization lab fee',
      'Routine contrast media and diagnostic supplies',
      'ECG monitoring',
      'Attending cardiologist professional fee'
    ]
  ),
  (
    '92920',
    'Percutaneous Coronary Intervention (PCI / Angioplasty)',
    135000.00,
    81000.00,
    54000.00,
    '2025-01-01',
    NULL,
    '2024-0037',
    'PC-2024-0037',
    true,
    'https://www.philhealth.gov.ph/circulars/2024/',
    ARRAY[
      'Cath lab procedure room',
      'Routine guidewires, balloons, and standard catheter supplies',
      'Post-PCI recovery monitoring',
      'Interventional cardiologist professional fee'
    ]
  ),
  (
    '90935',
    'Hemodialysis Session (156-Session Package)',
    6350.00,
    6350.00,
    0.00,
    '2025-01-01',
    NULL,
    '2024-0023',
    'PC-2024-0023',
    true,
    'https://www.philhealth.gov.ph/circulars/2024/',
    ARRAY[
      'Dialysis machine usage and dialyzer',
      'Standard bloodlines, fistula needles, and normal saline',
      'Routine dialysis nursing care'
    ]
  )
ON CONFLICT (case_code, effective_from) DO UPDATE SET
  procedure_keyword = EXCLUDED.procedure_keyword,
  total_case_rate = EXCLUDED.total_case_rate,
  hci_fee = EXCLUDED.hci_fee,
  prof_fee = EXCLUDED.prof_fee,
  effective_to = EXCLUDED.effective_to,
  circular_id = EXCLUDED.circular_id,
  circular_number = EXCLUDED.circular_number,
  is_verified = EXCLUDED.is_verified,
  source_url = EXCLUDED.source_url,
  inclusive_items = EXCLUDED.inclusive_items;
