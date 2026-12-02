import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import {
  normalizeEligibilitySnapshot,
  runAuditEngine,
} from "@/lib/auditEngine";
import {
  detectVatExemptFromDescription,
  extractCaseRateCodesFromText,
  inferFacilityOwnershipFromHospitalName,
  isNonChargeableSoaRow,
  mergeExtractedBills,
  parseInlineCourtesyDiscount,
  parsePatientAge,
  sanitizeExtractedBill,
} from "@/lib/gemini";
import {
  keywordCoverage,
  matchPackagesForDiagnosis,
} from "@/lib/itemMatcher";
import { buildPlainTextNegotiationBrief } from "@/components/audit/NegotiationBriefDocument";
import {
  extractClinicalSearchTokens,
  extractLineItemClinicalTokens,
  loadCandidatePackagesForBill,
  normalizeCaseCodeCandidates,
  normalizeServiceDate,
  selectActivePackagesForDate,
  selectStatutoryRuleForDate,
  toCatalogPackage,
} from "@/lib/packageCatalog";
import type {
  CatalogPackage,
  ExtractedBillData,
  StatutoryRule,
} from "@/types/audit";

type MockPackageRow = {
  id: string;
  case_code: string;
  procedure_keyword: string;
  hci_fee: number;
  prof_fee: number;
  total_case_rate: number;
  inclusive_items: string[];
  circular_id: string;
  circular_number: string;
  effective_from: string;
  effective_to: string | null;
  superseded_by: string | null;
  source_url: string | null;
  is_verified: boolean;
  category?: string;
};

/**
 * In-memory Supabase PostgREST mock that simulates `.in()`, `.lte()`, `.or()`,
 * `.order()`, and `.limit()` (including row truncation on broad `.ilike` matches)
 * so we can verify real PostgREST candidate retrieval behavior deterministically.
 */
function createMockCatalogSupabase(
  rows: MockPackageRow[],
  aliases: Array<{ package_id: string; alias: string; kind: string }> = []
) {
  const executedOrClauses: string[] = [];
  const executedInCodes: string[][] = [];

  const evalOrCondition = (row: MockPackageRow, clause: string): boolean => {
    const parts = clause
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    return parts.some((cond) => {
      const ilike = cond.match(/^(\w+)\.ilike\.%(.*)%$/i);
      if (ilike) {
        const field = ilike[1] as keyof MockPackageRow;
        const needle = ilike[2].toLowerCase();
        const val = String(row[field] ?? "").toLowerCase();
        return val.includes(needle);
      }
      const isNull = cond.match(/^(\w+)\.is\.null$/i);
      if (isNull) {
        const field = isNull[1] as keyof MockPackageRow;
        return row[field] === null || row[field] === undefined;
      }
      const gte = cond.match(/^(\w+)\.gte\.(.+)$/i);
      if (gte) {
        const field = gte[1] as keyof MockPackageRow;
        const val = row[field];
        return typeof val === "string" && val >= gte[2];
      }
      return false;
    });
  };

  const makeQuery = () => {
    let working = [...rows];
    const query = {
      in: vi.fn((col: string, vals: string[]) => {
        if (col === "case_code") executedInCodes.push([...vals]);
        const set = new Set(vals);
        const filtered = working.filter((r) =>
          set.has(String(r[col as keyof MockPackageRow] ?? ""))
        );
        return Promise.resolve({ data: filtered, error: null });
      }),
      lte: vi.fn((col: string, val: string) => {
        working = working.filter((r) => {
          const v = r[col as keyof MockPackageRow];
          return typeof v === "string" && v <= val;
        });
        return query;
      }),
      or: vi.fn((clause: string) => {
        executedOrClauses.push(clause);
        working = working.filter((r) => evalOrCondition(r, clause));
        return query;
      }),
      order: vi.fn((col: string, opts?: { ascending?: boolean }) => {
        const asc = opts?.ascending !== false;
        working = [...working].sort((a, b) => {
          const av = String(a[col as keyof MockPackageRow] ?? "");
          const bv = String(b[col as keyof MockPackageRow] ?? "");
          return asc ? av.localeCompare(bv) : bv.localeCompare(av);
        });
        return query;
      }),
      limit: vi.fn((n: number) =>
        Promise.resolve({ data: working.slice(0, n), error: null })
      ),
    };
    return query;
  };

  const supabase = {
    from: (table: string) => {
      if (table === "philhealth_packages") {
        return { select: () => makeQuery() };
      }
      if (table === "package_item_aliases") {
        return {
          select: () => ({
            in: (_col: string, ids: string[]) => {
              const idSet = new Set(ids);
              return Promise.resolve({
                data: aliases.filter((a) => idSet.has(a.package_id)),
                error: null,
              });
            },
          }),
        };
      }
      if (table === "statutory_rules") {
        return {
          select: vi.fn().mockResolvedValue({ data: [], error: null }),
        };
      }
      throw new Error(`Unexpected table: ${table}`);
    },
  } as unknown as SupabaseClient<Database>;

  return { supabase, executedOrClauses, executedInCodes };
}

// ============================================================================
// Scenario 1: Typhoid Fever (A01.0)
// ============================================================================
describe("Scenario 1 — Typhoid Fever (A01.0): clinical text matching & circular time travel", () => {
  const TYPHOID_2024_0023: MockPackageRow = {
    id: "pkg-a010-2024",
    case_code: "A01.0",
    procedure_keyword: "Typhoid fever",
    hci_fee: 9100,
    prof_fee: 3900,
    total_case_rate: 13000,
    inclusive_items: ["Widal test", "Typhidot", "Ceftriaxone", "CBC"],
    circular_id: "2024-0023",
    circular_number: "PC-2024-0023",
    effective_from: "2024-07-01",
    effective_to: "2024-12-31",
    superseded_by: "PC-2024-0037",
    source_url: "https://www.philhealth.gov.ph/circulars/2024/",
    is_verified: true,
    category: "Medical",
  };

  const TYPHOID_2024_0037: MockPackageRow = {
    id: "pkg-a010-2025",
    case_code: "A01.0",
    procedure_keyword: "Typhoid fever",
    hci_fee: 13650,
    prof_fee: 5850,
    total_case_rate: 19500,
    inclusive_items: ["Widal test", "Typhidot", "Ceftriaxone", "CBC"],
    circular_id: "2024-0037",
    circular_number: "PC-2024-0037",
    effective_from: "2025-01-01",
    effective_to: null,
    superseded_by: null,
    source_url: "https://www.philhealth.gov.ph/circulars/2024/",
    is_verified: true,
    category: "Medical",
  };

  it("matches Typhoid fever (A01.0) via clinical text without being crowded out by 150 generic 'fever' rows", async () => {
    // Seed 150 unrelated "fever" rows BEFORE Typhoid fever to simulate PostgREST row-limit crowding
    const fillerFeverRows: MockPackageRow[] = Array.from(
      { length: 150 },
      (_, idx) => ({
        id: `pkg-fever-${idx + 1}`,
        case_code: `B${String(idx).padStart(2, "0")}.9`,
        procedure_keyword: `Unspecified Viral Fever Variant ${idx + 1}`,
        hci_fee: 7000,
        prof_fee: 3000,
        total_case_rate: 10000,
        inclusive_items: [],
        circular_id: "2024-0037",
        circular_number: "PC-2024-0037",
        effective_from: "2025-01-01",
        effective_to: null,
        superseded_by: null,
        source_url: null,
        is_verified: true,
      })
    );

    const { supabase, executedOrClauses } = createMockCatalogSupabase([
      ...fillerFeverRows,
      TYPHOID_2024_0023,
      TYPHOID_2024_0037,
    ]);

    // Demotes broad "fever" so only specific "typhoid" is queried standalone
    expect(extractClinicalSearchTokens("Typhoid fever")).toEqual(["typhoid"]);

    const loaded = await loadCandidatePackagesForBill(supabase, {
      codes: [],
      diagnosisText: "Typhoid fever",
      serviceDate: "Feb 15, 2025",
      limit: 50,
    });

    expect(loaded.error).toBeNull();
    expect(loaded.packages.some((p) => p.code === "A01.0")).toBe(true);
    // Broad standalone "%fever%" query must NEVER have been issued
    expect(
      executedOrClauses.some((c) => c === "procedure_keyword.ilike.%fever%")
    ).toBe(false);

    const active2025 = selectActivePackagesForDate(
      loaded.packages,
      "Feb 15, 2025"
    );
    expect(active2025).toHaveLength(1);
    expect(active2025[0].code).toBe("A01.0");
    expect(active2025[0].circular_number).toBe("PC-2024-0037");
    expect(active2025[0].total_rate).toBe(19500);
  });

  it("selects PC-2024-0023 vs PC-2024-0037 by Philippine SOA admission date formats and resolves ties deterministically", () => {
    expect(normalizeServiceDate("10/15/2024")).toBe("2024-10-15");
    expect(normalizeServiceDate("Feb 15, 2025")).toBe("2025-02-15");
    expect(normalizeServiceDate("15-Feb-2025")).toBe("2025-02-15");
    expect(normalizeServiceDate("2025/02/15 08:30 AM")).toBe("2025-02-15");

    const catalog: CatalogPackage[] = [
      toCatalogPackage(TYPHOID_2024_0023),
      toCatalogPackage(TYPHOID_2024_0037),
    ];

    const oct2024 = selectActivePackagesForDate(catalog, "10/15/2024");
    expect(oct2024[0].circular_number).toBe("PC-2024-0023");
    expect(oct2024[0].total_rate).toBe(13000);

    const feb2025 = selectActivePackagesForDate(catalog, "15-Feb-2025");
    expect(feb2025[0].circular_number).toBe("PC-2024-0037");
    expect(feb2025[0].total_rate).toBe(19500);

    // Overlapping date windows tie-break: PC-2024-0037 beats PC-2024-0023 even if both open-ended
    const overlappingCatalog: CatalogPackage[] = [
      toCatalogPackage({
        ...TYPHOID_2024_0023,
        effective_to: null,
        superseded_by: null,
      }),
      toCatalogPackage(TYPHOID_2024_0037),
    ];
    const tieBroken = selectActivePackagesForDate(
      overlappingCatalog,
      "2025-03-01"
    );
    expect(tieBroken[0].circular_number).toBe("PC-2024-0037");
  });

  it("extracts embedded ICD-10 codes (A01.0 / ICD-10: A010) and audits a missing-code Typhoid fever bill end-to-end", () => {
    expect(
      extractCaseRateCodesFromText(
        "Typhoid fever (ICD-10: A010) - Ward Fee P50.00"
      )
    ).toEqual(["A01.0"]);
    expect(normalizeCaseCodeCandidates(["ICD-10: A010"])).toEqual([
      "A01.0",
      "A010",
    ]);

    // Missing case_rate_codes_detected, matched solely via primary_diagnosis ("Typhoid fever")
    const sanitized = sanitizeExtractedBill({
      hospital_name: "Cebu Doctors University Hospital",
      admission_date: "02/15/2025",
      discharge_date: "02/19/2025",
      encounter_type: "inpatient",
      primary_diagnosis: "Typhoid fever",
      case_rate_codes_detected: [],
      is_senior_or_pwd: false,
      line_items: [
        {
          id: "1",
          description: "Typhidot IgM/IgG Rapid Test",
          category: "Laboratory/Diagnostics",
          quantity: 1,
          unit_price: 1800,
          total_amount: 1800,
        },
        {
          id: "2",
          description: "Semi-Private Ward Room (4 Days)",
          category: "Room & Board",
          quantity: 4,
          unit_price: 4500,
          total_amount: 18000,
        },
        {
          id: "3",
          description: "Attending Internist Professional Fee",
          category: "Professional Fees",
          quantity: 1,
          unit_price: 8000,
          total_amount: 8000,
        },
      ],
      gross_total: 27800,
      philhealth_total: 0,
      senior_pwd_discount_total: 0,
      net_balance_due: 27800,
    });

    expect(sanitized.primary_diagnosis).toBe("Typhoid fever");

    const audit = runAuditEngine(sanitized, {
      auditId: "typhoid-missing-code",
      referencePackages: [
        toCatalogPackage(TYPHOID_2024_0023),
        toCatalogPackage(TYPHOID_2024_0037),
      ],
      statutoryDiscountType: "regular",
    });

    expect(audit.detected_case_packages).toHaveLength(1);
    expect(audit.detected_case_packages[0].code).toBe("A01.0");
    expect(audit.circular_number).toBe("PC-2024-0037");
    // Typhidot is a mandatory bundled test in A01.0 DEFAULT_CODE_ALIASES
    const typhidot = audit.line_items.find((i) =>
      i.description.includes("Typhidot")
    );
    expect(typhidot?.is_unbundled_overcharge).toBe(true);
    expect(audit.disputed_overcharge_total).toBe(1800);
    // Remaining HCI = 18,000 >= 13,650 HCI cap; PF = 8,000 >= 5,850 PF cap -> full 19,500 case rate shortfall
    expect(audit.case_rate_shortfall).toBe(19500);
    expect(audit.fair_out_of_pocket).toBe(6500);
  });
});

// ============================================================================
// Scenario 2: Appendectomy (RVS 44950)
// ============================================================================
describe("Scenario 2 — Appendectomy (RVS 44950): code normalization, separate HCI/PF caps, anti-unbundling", () => {
  const APPENDECTOMY_44950_ROW: MockPackageRow = {
    id: "pkg-44950-2025",
    case_code: "44950",
    procedure_keyword: "Open Appendectomy",
    hci_fee: 28080,
    prof_fee: 18720,
    total_case_rate: 46800,
    inclusive_items: [
      "Standard surgical drape pack",
      "Vicryl sutures",
      "PACU recovery room",
    ],
    circular_id: "2024-0037",
    circular_number: "PC-2024-0037",
    effective_from: "2025-01-01",
    effective_to: null,
    superseded_by: null,
    source_url: "https://www.philhealth.gov.ph/circulars/2024/",
    is_verified: true,
    category: "Surgical",
  };

  it("normalizes 'RVS 44950' across OCR, candidate lookup, and line-item clinical fallback", async () => {
    expect(normalizeCaseCodeCandidates(["RVS 44950", "Case Rate: 44950"])).toEqual([
      "44950",
    ]);

    const sanitized = sanitizeExtractedBill({
      hospital_name: "Makati Medical Center",
      case_rate_codes_detected: ["RVS 44950"],
      diagnosis_or_procedure: "Acute Appendicitis - Open Appendectomy (RVS 44950)",
      line_items: [
        {
          id: "1",
          description: "Operating Room - Appendectomy",
          category: "Operating Room",
          quantity: 1,
          unit_price: 45000,
          total_amount: 45000,
        },
      ],
      gross_total: 45000,
      philhealth_total: 0,
      senior_pwd_discount_total: 0,
      net_balance_due: 45000,
    });
    expect(sanitized.case_rate_codes_detected).toEqual(["44950"]);

    // Verify line-item fallback when BOTH codes and diagnosisText are missing
    expect(
      extractLineItemClinicalTokens([
        "Room & Board - Private",
        "Operating Room - Open Appendectomy",
        "Cefazolin 1g IV Vial",
      ])
    ).toContain("appendectomy");

    const { supabase } = createMockCatalogSupabase([APPENDECTOMY_44950_ROW]);
    const fallbackLoaded = await loadCandidatePackagesForBill(supabase, {
      codes: [],
      diagnosisText: null,
      lineItemDescriptions: ["Operating Room - Open Appendectomy"],
      serviceDate: "2025-05-10",
    });
    expect(fallbackLoaded.packages).toHaveLength(1);
    expect(fallbackLoaded.packages[0].code).toBe("44950");
  });

  it("enforces separate HCI vs. PF caps, caps PF shortfall to actual billed PF, flags HCI/PF misallocation, and catches unbundled 44950 supplies", () => {
    const pkg44950 = toCatalogPackage(APPENDECTOMY_44950_ROW);

    // Case A: Actual PF billed (₱10,000) is BELOW circular PF cap (₱18,720), plus unbundled Vicryl Suture & PACU
    const lowPfBill: ExtractedBillData = {
      hospital_name: "St. Luke's Medical Center",
      admission_date: "2025-05-10",
      discharge_date: "2025-05-13",
      case_rate_codes_detected: ["RVS 44950"],
      is_senior_or_pwd: false,
      line_items: [
        {
          id: "item-1",
          description: "Vicryl 2-0 Suture Pack (2 pcs)",
          category: "Medical Supplies",
          quantity: 2,
          unit_price: 1200,
          total_amount: 2400,
        },
        {
          id: "item-2",
          description: "PACU Recovery Room Monitoring",
          category: "Operating Room",
          quantity: 1,
          unit_price: 3600,
          total_amount: 3600,
        },
        {
          id: "item-3",
          description: "Operating Room & Private Room Charges",
          category: "Operating Room",
          quantity: 1,
          unit_price: 44000,
          total_amount: 44000,
        },
        {
          id: "item-4",
          description: "Surgeon Professional Fee",
          category: "Professional Fees",
          quantity: 1,
          unit_price: 10000, // Lower than ₱18,720 circular PF cap!
          total_amount: 10000,
        },
      ],
      gross_total: 60000,
      philhealth_total: 0,
      senior_pwd_discount_total: 0,
      net_balance_due: 60000,
    };

    const lowPfAudit = runAuditEngine(lowPfBill, {
      auditId: "appendectomy-low-pf",
      referencePackages: [pkg44950],
      statutoryDiscountType: "regular",
    });

    // Unbundled: Vicryl Suture (2,400) + PACU (3,600) = 6,000
    expect(lowPfAudit.disputed_overcharge_total).toBe(6000);
    // Effective HCI cap = min(28,080, 44,000) = 28,080; Effective PF cap = min(18,720, 10,000) = 10,000
    expect(lowPfAudit.case_rate_shortfall).toBe(38080);
    // Fair OOP = 60,000 - 6,000 - 38,080 = 15,920
    expect(lowPfAudit.fair_out_of_pocket).toBe(15920);

    // Case B: Hospital misallocated PhilHealth — deducted ₱35,000 on HCI (> ₱28,080 HCI cap) and ₱0 on PF
    const misallocatedBill: ExtractedBillData = {
      hospital_name: "The Medical City",
      admission_date: "2025-05-10",
      case_rate_codes_detected: ["RVS 44950"],
      is_senior_or_pwd: false,
      line_items: [
        {
          id: "item-1",
          description: "Operating Room & Hospital Facility Charges",
          category: "Operating Room",
          quantity: 1,
          unit_price: 60000,
          total_amount: 60000,
          philhealth_deducted: 35000, // Over-allocated above ₱28,080 HCI cap
          balance: 25000,
        },
        {
          id: "item-2",
          description: "Surgeon & Anesthesiologist Professional Fee",
          category: "Professional Fees",
          quantity: 1,
          unit_price: 25000,
          total_amount: 25000,
          philhealth_deducted: 0, // Zero PF deduction!
          balance: 25000,
        },
      ],
      gross_total: 85000,
      philhealth_total: 35000,
      senior_pwd_discount_total: 0,
      net_balance_due: 50000,
    };

    const misallocAudit = runAuditEngine(misallocatedBill, {
      auditId: "appendectomy-misalloc",
      referencePackages: [pkg44950],
      statutoryDiscountType: "regular",
    });

    const pfFlag = misallocAudit.flags.find((f) =>
      f.title.includes("Professional Fee (PF)")
    );
    expect(pfFlag).toBeDefined();
    expect(pfFlag?.description).toContain("Claim Form 2");
    // Remaining claimable pool = 46,800 - 35,000 = 11,800 (never double-credits above total 46,800 cap)
    expect(misallocAudit.case_rate_shortfall).toBe(11800);
    expect(misallocAudit.fair_out_of_pocket).toBe(38200);
  });
});

// ============================================================================
// Scenario 3: Hemodialysis (90935)
// ============================================================================
describe("Scenario 3 — Hemodialysis (90935): VAT-exempt dialysate/medicines (no double VAT stripping) & package matching", () => {
  const DIALYSIS_90935 = toCatalogPackage({
    case_code: "90935",
    procedure_keyword: "Hemodialysis Session, 156-Session Package",
    hci_fee: 6350,
    prof_fee: 0,
    total_case_rate: 6350,
    inclusive_items: ["Dialyzer", "Blood tubing", "Dialysate", "AVF needles"],
    circular_id: "2024-0023",
    circular_number: "PC-2024-0023",
    effective_from: "2024-10-09",
    effective_to: null,
    is_verified: true,
    category: "Renal",
  });

  it("detects VAT-exempt dialysis drugs/markers without double VAT stripping while still stripping 12% VAT on VAT-inclusive outpatient retail drugs", () => {
    expect(detectVatExemptFromDescription("Bicarbonate Dialysate Concentrate")).toBe(true);
    expect(detectVatExemptFromDescription("Epoetin Alfa 4000 IU Syringe")).toBe(true);
    expect(detectVatExemptFromDescription("Sevelamer Carbonate 800mg Tab")).toBe(true);
    expect(detectVatExemptFromDescription("Ketoanalogues 600mg Tablet")).toBe(true);
    expect(detectVatExemptFromDescription("Heparin Lock Solution (NV)")).toBe(true);
    expect(detectVatExemptFromDescription("Vitamin B-Complex [Exempt]")).toBe(true);
    // Clinical "N/V" (nausea/vomiting) and "Non-Exempt" must NOT false-positive
    expect(detectVatExemptFromDescription("Ondansetron for N/V Relief")).toBe(false);
    expect(detectVatExemptFromDescription("Non-Exempt Bandage Roll")).toBe(false);

    const sanitized = sanitizeExtractedBill({
      hospital_name: "Metro Renal & Dialysis Center",
      encounter_type: "outpatient",
      statement_date: "2025-03-10",
      case_rate_codes_detected: ["90935"],
      primary_diagnosis: "End-Stage Renal Disease - Hemodialysis Session",
      is_senior_or_pwd: true,
      statutory_discount_type: "senior",
      line_items: [
        {
          id: "1",
          description: "Hemodialysis Machine & Treatment Session",
          category: "Operating Room",
          quantity: 1,
          unit_price: 6350,
          total_amount: 6350,
          philhealth_deducted: 6350,
          balance: 0,
        },
        {
          id: "2",
          description: "Epoetin Alfa 4000 IU Pre-Filled Syringe",
          category: "Drugs/Medicines",
          quantity: 1,
          unit_price: 1500,
          total_amount: 1500,
          philhealth_deducted: 0,
          discount_applied: 0,
          balance: 1500,
        },
        {
          id: "3",
          description: "Sevelamer Carbonate 800mg [NV]",
          category: "Drugs/Medicines",
          quantity: 1,
          unit_price: 1000,
          total_amount: 1000,
          philhealth_deducted: 0,
          discount_applied: 0,
          balance: 1000,
        },
        {
          id: "4",
          description: "Amoxicillin 500mg Capsule (OPD Retail)",
          category: "Drugs/Medicines",
          quantity: 1,
          unit_price: 1120,
          total_amount: 1120,
          philhealth_deducted: 0,
          discount_applied: 0,
          balance: 1120,
        },
      ],
      gross_total: 9970,
      philhealth_total: 6350,
      senior_pwd_discount_total: 0,
      net_balance_due: 3620,
    });

    const audit = runAuditEngine(sanitized, {
      auditId: "hemodialysis-90935",
      referencePackages: [DIALYSIS_90935],
      statutoryDiscountType: "senior",
    });

    expect(audit.detected_case_packages).toHaveLength(1);
    expect(audit.detected_case_packages[0].code).toBe("90935");
    expect(audit.detected_case_packages[0].prof_fee).toBe(0);
    // No spurious PF shortfall flag because prof_fee === 0 and full 6,350 HCI was deducted
    expect(audit.case_rate_shortfall).toBe(0);
    expect(audit.flags.some((f) => f.type === "excess_hci_charge")).toBe(false);

    const epo = audit.line_items.find((i) => i.description.includes("Epoetin"));
    const sev = audit.line_items.find((i) => i.description.includes("Sevelamer"));
    const amox = audit.line_items.find((i) => i.description.includes("Amoxicillin"));

    // Epoetin (₱1,500) & Sevelamer [NV] (₱1,000) are VAT-exempt -> straight 20% (NO /1.12!)
    expect(epo?.vat_treatment).toBe("vat_exempt_service");
    expect(epo?.suggested_deduction).toBeCloseTo(300, 2);
    expect(sev?.vat_treatment).toBe("vat_exempt_service");
    expect(sev?.suggested_deduction).toBeCloseTo(200, 2);

    // Outpatient regular Amoxicillin (₱1,120) -> /1.12 VAT removal + 20% = ₱320
    expect(amox?.vat_treatment).toBe("vat_inclusive_goods");
    expect(amox?.suggested_deduction).toBeCloseTo(320, 2);

    // Total statutory savings = 300 + 200 + 320 = 820 -> Fair OOP = 3,620 - 820 = 2,800
    expect(audit.senior_pwd_savings).toBeCloseTo(820, 2);
    expect(audit.fair_out_of_pocket).toBeCloseTo(2800, 2);
  });
});

// ============================================================================
// Scenario 4: Senior Citizen Reversed Discount Order, Inpatient vs. Outpatient VAT,
//             and Summary Credit Reconciliation
// ============================================================================
describe("Scenario 4 — Senior Citizen: Advisory 2023-0036 reversed order, inpatient vs outpatient VAT, summary credit cleanup", () => {
  it("flags statement-summary reversed order (with cash deposit) and suppresses stale per-line missing_statutory_discount flags", () => {
    // Inpatient Senior Citizen SOA:
    // Gross = ₱50,000 (all inpatient VAT-exempt under NIRC Sec. 109(G)) -> legal 20% SC = ₱10,000
    // PhilHealth = ₱15,000, Cash Deposit = ₱5,000 -> Legal net due = 50,000 - 10,000 - 15,000 - 5,000 = ₱20,000
    // Hospital WRONGLY subtracted PhilHealth first: (50,000 - 15,000) * 20% = ₱7,000 -> printed net due = ₱23,000
    const bill: ExtractedBillData = {
      hospital_name: "Manila Doctors Hospital",
      admission_date: "2025-03-01",
      discharge_date: "2025-03-04",
      encounter_type: "inpatient",
      case_rate_codes_detected: [],
      is_senior_or_pwd: true,
      statutory_discount_type: "senior",
      line_items: [
        {
          id: "item-1",
          description: "Private Room Accommodation (3 Days)",
          category: "Room & Board",
          quantity: 3,
          unit_price: 10000,
          total_amount: 30000,
          philhealth_deducted: 0,
          discount_applied: 0,
          balance: 30000,
        },
        {
          id: "item-2",
          description: "Inpatient Pharmacy - IV Antibiotics",
          category: "Drugs/Medicines",
          quantity: 1,
          unit_price: 10000,
          total_amount: 10000,
          philhealth_deducted: 0,
          discount_applied: 0,
          balance: 10000,
        },
        {
          id: "item-3",
          description: "Attending Physician Professional Fee",
          category: "Professional Fees",
          quantity: 1,
          unit_price: 10000,
          total_amount: 10000,
          philhealth_deducted: 0,
          discount_applied: 0,
          balance: 10000,
        },
      ],
      gross_total: 50000,
      philhealth_total: 15000,
      senior_pwd_discount_total: 7000,
      cash_or_hmo_payments_total: 5000,
      net_balance_due: 23000,
    };

    const audit = runAuditEngine(bill, {
      auditId: "senior-summary-reversed-2023-0036",
      referencePackages: [],
      statutoryDiscountType: "senior",
    });

    const seqFlags = audit.flags.filter(
      (f) => f.type === "wrong_deduction_sequence"
    );
    expect(seqFlags).toHaveLength(1);
    expect(seqFlags[0].potential_savings).toBeCloseTo(3000, 2);
    expect(seqFlags[0].description).toContain("2023-0036");

    // Stale per-line missing_statutory_discount flags must be suppressed
    expect(
      audit.flags.some((f) => f.type === "missing_statutory_discount")
    ).toBe(false);
    expect(audit.senior_pwd_savings).toBeCloseTo(3000, 2);
    expect(audit.fair_out_of_pocket).toBeCloseTo(20000, 2);
  });

  it("applies inpatient NIRC Sec. 109(G) straight 20% vs outpatient pharmacy / 1.12 VAT removal", () => {
    const basePharmacyLine = {
      id: "item-1",
      description: "Ceftriaxone 1g Vial",
      category: "Drugs/Medicines" as const,
      quantity: 1,
      unit_price: 11200,
      total_amount: 11200,
      philhealth_deducted: 0,
      discount_applied: 0,
      balance: 11200,
    };

    const inpatientAudit = runAuditEngine(
      {
        hospital_name: "Cardinal Santos Medical Center",
        encounter_type: "inpatient",
        admission_date: "2025-03-01",
        discharge_date: "2025-03-03",
        case_rate_codes_detected: [],
        is_senior_or_pwd: true,
        statutory_discount_type: "senior",
        line_items: [basePharmacyLine],
        gross_total: 11200,
        philhealth_total: 0,
        senior_pwd_discount_total: 0,
        net_balance_due: 11200,
      },
      {
        auditId: "inpatient-vat-exempt-pharmacy",
        referencePackages: [],
        statutoryDiscountType: "senior",
      }
    );
    expect(inpatientAudit.line_items[0].vat_treatment).toBe("vat_exempt_service");
    expect(inpatientAudit.senior_pwd_savings).toBeCloseTo(2240, 2);
    expect(inpatientAudit.fair_out_of_pocket).toBeCloseTo(8960, 2);

    const outpatientAudit = runAuditEngine(
      {
        hospital_name: "Cardinal Santos OPD Pharmacy",
        encounter_type: "outpatient",
        statement_date: "2025-03-01",
        case_rate_codes_detected: [],
        is_senior_or_pwd: true,
        statutory_discount_type: "senior",
        line_items: [basePharmacyLine],
        gross_total: 11200,
        philhealth_total: 0,
        senior_pwd_discount_total: 0,
        net_balance_due: 11200,
      },
      {
        auditId: "outpatient-vat-inclusive-pharmacy",
        referencePackages: [],
        statutoryDiscountType: "senior",
      }
    );
    expect(outpatientAudit.line_items[0].vat_treatment).toBe("vat_inclusive_goods");
    expect(outpatientAudit.senior_pwd_savings).toBeCloseTo(3200, 2);
    expect(outpatientAudit.fair_out_of_pocket).toBeCloseTo(8000, 2);
  });

  it("reconciles summary-level SOA statutory credits (and separate SC + 12% VAT rows) cleanly with zero stale per-line flags", () => {
    // OCR returned header senior_pwd_discount_total = 2,000 (SC Discount only) AND left
    // "Less: 12% VAT Exemption" (1,200) inside line_items on an outpatient ₱11,200 bill (net ₱8,000).
    const sanitized = sanitizeExtractedBill({
      hospital_name: "Mercury Hospital OPD Pharmacy",
      encounter_type: "outpatient",
      case_rate_codes_detected: [],
      is_senior_or_pwd: true,
      statutory_discount_type: "senior",
      line_items: [
        {
          id: "raw-1",
          description: "Antibiotic Regimen Pack",
          category: "Drugs/Medicines",
          quantity: 1,
          unit_price: 11200,
          total_amount: 11200,
          discount_applied: 0,
        },
        {
          id: "raw-vat-credit",
          description: "Less: 12% VAT Exemption",
          category: "Miscellaneous",
          quantity: 1,
          unit_price: 1200,
          total_amount: 1200,
        },
      ],
      gross_total: 11200,
      philhealth_total: 0,
      senior_pwd_discount_total: 2000,
      net_balance_due: 8000,
    });

    // Credit row folded into senior_pwd_discount_total (2,000 + 1,200 = 3,200) without dropping or double-counting
    expect(sanitized.line_items).toHaveLength(1);
    expect(sanitized.senior_pwd_discount_total).toBeCloseTo(3200, 2);

    const audit = runAuditEngine(sanitized, {
      auditId: "summary-credit-fully-covered",
      referencePackages: [],
      statutoryDiscountType: "senior",
    });

    // Summary credit of ₱3,200 fully satisfies the ₱3,200 statutory entitlement -> 0 stale flags!
    expect(audit.senior_pwd_savings).toBe(0);
    expect(audit.flags.some((f) => f.type === "missing_statutory_discount")).toBe(false);
    expect(audit.line_items[0].status).toBe("out_of_pocket");
    expect(audit.line_items[0].suggested_deduction).toBeUndefined();
    expect(audit.line_items[0].statutory_credit_applied).toBeCloseTo(3200, 2);
    expect(audit.fair_out_of_pocket).toBeCloseTo(8000, 2);
  });

  it("does not double-count when both header senior_pwd_discount_total and per-line discount_applied are populated", () => {
    const bill: ExtractedBillData = {
      hospital_name: "Makati Medical Center",
      encounter_type: "inpatient",
      case_rate_codes_detected: [],
      is_senior_or_pwd: true,
      statutory_discount_type: "senior",
      line_items: [
        {
          id: "item-1",
          description: "Private Room (2 Days)",
          category: "Room & Board",
          quantity: 2,
          unit_price: 5000,
          total_amount: 10000,
          discount_applied: 2000,
          balance: 8000,
        },
        {
          id: "item-2",
          description: "Attending Physician PF",
          category: "Professional Fees",
          quantity: 1,
          unit_price: 5000,
          total_amount: 5000,
          discount_applied: 0, // Missing ₱1,000 SC discount on PF
          balance: 5000,
        },
      ],
      gross_total: 15000,
      philhealth_total: 0,
      // Statement header repeats the ₱2,000 already printed on item-1 (NOT an extra ₱2,000!)
      senior_pwd_discount_total: 2000,
      net_balance_due: 13000,
    };

    const audit = runAuditEngine(bill, {
      auditId: "header-plus-line-dedup",
      referencePackages: [],
      statutoryDiscountType: "senior",
    });

    expect(audit.statutory_reconciliation?.already_credited).toBeCloseTo(2000, 2);
    expect(audit.senior_pwd_savings).toBeCloseTo(1000, 2);
    expect(audit.fair_out_of_pocket).toBeCloseTo(12000, 2);
  });
});

// ============================================================================
// Scenario 5: Non-Senior Private Hospital / Private Ward
// ============================================================================
describe("Scenario 5 — Non-Senior Private Hospital / Private Ward: itemized & summary bills, sanitization, no NBB", () => {
  it("filters SOA subtotal/grand-total/BIR VAT rows, restores mixed net-in-total gross amounts, and preserves medical 'Total ...' labs", () => {
    expect(isNonChargeableSoaRow("Subtotal")).toBe(true);
    expect(isNonChargeableSoaRow("Total Hospital Charges")).toBe(true);
    expect(isNonChargeableSoaRow("Grand Total")).toBe(true);
    expect(isNonChargeableSoaRow("Balance Due")).toBe(true);
    expect(isNonChargeableSoaRow("12% VAT")).toBe(true);
    expect(isNonChargeableSoaRow("VATable Sales")).toBe(true);
    // Genuine medical tests & solutions must NEVER be filtered out
    expect(isNonChargeableSoaRow("Total Bilirubin")).toBe(false);
    expect(isNonChargeableSoaRow("Total Protein")).toBe(false);
    expect(isNonChargeableSoaRow("Total Cholesterol")).toBe(false);
    expect(isNonChargeableSoaRow("Balanced Salt Solution")).toBe(false);

    const sanitized = sanitizeExtractedBill({
      hospital_name: "Asian Hospital and Medical Center",
      encounter_type: "inpatient",
      is_senior_or_pwd: false,
      statutory_discount_type: "regular",
      case_rate_codes_detected: [],
      line_items: [
        {
          id: "1",
          description: "Total Bilirubin Assay",
          category: "Laboratory/Diagnostics",
          quantity: 1,
          unit_price: 950,
          total_amount: 950,
        },
        {
          id: "2",
          description: "Private Suite Room (2 Days)",
          category: "Room & Board",
          quantity: 2,
          unit_price: 10000,
          // Simulate OCR accidentally putting net-after-PhilHealth (15,000) in total_amount
          total_amount: 15000,
          philhealth_deducted: 5000,
          balance: 15000,
        },
        {
          id: "sub-1",
          description: "Subtotal",
          category: "Miscellaneous",
          quantity: 1,
          unit_price: 20950,
          total_amount: 20950,
        },
        {
          id: "vat-1",
          description: "VATable Sales",
          category: "Miscellaneous",
          quantity: 1,
          unit_price: 18705.36,
          total_amount: 18705.36,
        },
        {
          id: "hmo-1",
          description: "Maxicare HMO Coverage",
          category: "Miscellaneous",
          quantity: 1,
          unit_price: 10000,
          total_amount: 10000,
        },
      ],
      gross_total: 20950,
      philhealth_total: 5000,
      senior_pwd_discount_total: 0,
      net_balance_due: 5950,
    });

    expect(sanitized.facility_ownership).toBe("private");
    expect(sanitized.line_items).toHaveLength(2);
    expect(sanitized.line_items[0].description).toBe("Total Bilirubin Assay");
    // Mixed net-in-total restored back to pre-discount gross (2 * 10,000 = 20,000)
    expect(sanitized.line_items[1].total_amount).toBe(20000);
    // Maxicare HMO row moved cleanly to cash_or_hmo_payments_total
    expect(sanitized.cash_or_hmo_payments_total).toBe(10000);
    expect(sanitized.net_balance_due).toBe(5950);
  });

  it("keeps lump-sum department charges as itemized_verification (₱0 auto adjustment) with no NBB and deduplicates summary recap pages", () => {
    const pkgJ189 = toCatalogPackage({
      case_code: "J18.9",
      procedure_keyword: "Community-Acquired Pneumonia Moderate Risk",
      hci_fee: 15750,
      prof_fee: 6750,
      total_case_rate: 22500,
      inclusive_items: ["CBC", "Chest X-Ray", "IV Antibiotics"],
      circular_id: "2024-0037",
      circular_number: "PC-2024-0037",
      effective_from: "2025-01-01",
      is_verified: true,
    });

    // Multi-page SOA: Page 1 itemized lines + Page 2 department summary recap
    const page1 = sanitizeExtractedBill({
      hospital_name: "The Medical City",
      encounter_type: "inpatient",
      admission_date: "2025-04-01",
      discharge_date: "2025-04-04",
      case_rate_codes_detected: ["J18.9"],
      is_senior_or_pwd: false,
      line_items: [
        {
          id: "1",
          description: "Private Room 402 (3 Days)",
          category: "Room & Board",
          quantity: 3,
          unit_price: 8000,
          total_amount: 24000,
        },
        {
          id: "2",
          description: "Central Supply Room",
          category: "Medical Supplies",
          quantity: 1,
          unit_price: 8500,
          total_amount: 8500,
        },
        {
          id: "3",
          description: "Pulmonologist Professional Fee",
          category: "Professional Fees",
          quantity: 1,
          unit_price: 15000,
          total_amount: 15000,
        },
      ],
      gross_total: 47500,
      philhealth_total: 0,
      senior_pwd_discount_total: 0,
      net_balance_due: 47500,
    });

    const page2Summary = sanitizeExtractedBill({
      hospital_name: "The Medical City",
      detected_document_type: "Summary Statement of Account",
      case_rate_codes_detected: ["J18.9"],
      is_senior_or_pwd: false,
      line_items: [
        {
          id: "s1",
          description: "Room & Board",
          category: "Room & Board",
          quantity: 1,
          unit_price: 24000,
          total_amount: 24000,
        },
        {
          id: "s2",
          description: "Medical Supplies",
          category: "Medical Supplies",
          quantity: 1,
          unit_price: 23500,
          total_amount: 23500,
        },
      ],
      gross_total: 47500,
      philhealth_total: 22500,
      senior_pwd_discount_total: 0,
      net_balance_due: 25000,
    });

    const merged = mergeExtractedBills([page1, page2Summary]);
    // Page 2 department recap skipped from line_items so charges aren't double-counted!
    expect(merged.line_items).toHaveLength(3);
    expect(merged.gross_total).toBe(47500);
    expect(merged.philhealth_total).toBe(22500);
    expect(merged.net_balance_due).toBe(25000);

    const audit = runAuditEngine(merged, {
      auditId: "non-senior-private-ward",
      referencePackages: [pkgJ189],
      statutoryDiscountType: "regular",
      eligibilitySnapshot: {
        facility_ownership: "private",
        accommodation_type: "non_basic_private",
        contributor_type: "direct",
        has_mdr_or_pin: true,
        facility_level: "level_3",
      },
    });

    expect(audit.is_nbb_eligible).toBe(false);
    expect(audit.nbb_savings).toBe(0);
    expect(audit.flags.some((f) => f.type === "nbb_violation")).toBe(false);
    const csr = audit.line_items.find(
      (i) => i.description === "Central Supply Room"
    );
    expect(csr?.status).toBe("itemized_verification");
    expect(csr?.requested_adjustment).toBe(0);
    expect(audit.disputed_overcharge_total).toBe(0);
    expect(audit.case_rate_shortfall).toBe(0);
    expect(audit.fair_out_of_pocket).toBe(25000);
  });
});

// ============================================================================
// Scenario 6: NBB Government Ward, Eligibility Gates & Explicit Zero Balance
// ============================================================================
describe("Scenario 6 — NBB Government Ward: strict 3-gate eligibility, Direct Senior non-NBB, zero-balance preservation", () => {
  const GOV_WARD_BILL: ExtractedBillData = {
    hospital_name: "Philippine General Hospital",
    facility_ownership: "government",
    admission_date: "2025-05-01",
    discharge_date: "2025-05-05",
    encounter_type: "inpatient",
    case_rate_codes_detected: ["44950"],
    is_senior_or_pwd: true,
    statutory_discount_type: "senior",
    line_items: [
      {
        id: "item-1",
        description: "Basic Ward Accommodation (4 Days)",
        category: "Room & Board",
        quantity: 4,
        unit_price: 2500,
        total_amount: 10000,
        philhealth_deducted: 0,
        discount_applied: 0,
        balance: 10000,
      },
      {
        id: "item-2",
        description: "Operating Room & Surgical Services",
        category: "Operating Room",
        quantity: 1,
        unit_price: 46800,
        total_amount: 46800,
        philhealth_deducted: 46800,
        discount_applied: 0,
        balance: 0,
      },
    ],
    gross_total: 56800,
    philhealth_total: 46800,
    senior_pwd_discount_total: 0,
    net_balance_due: 10000,
  };

  const PKG_44950 = toCatalogPackage({
    case_code: "44950",
    procedure_keyword: "Open Appendectomy",
    hci_fee: 28080,
    prof_fee: 18720,
    total_case_rate: 46800,
    inclusive_items: [],
    circular_id: "2024-0037",
    circular_number: "PC-2024-0037",
    effective_from: "2025-01-01",
    is_verified: true,
  });

  it("enforces all 3 NBB gates: Indirect/NBB gov ward (NBB) vs Direct Senior gov ward (NOT NBB) vs voluntary private (NOT NBB) vs no-ward-bed exception (NBB)", () => {
    // 1. Indirect/NBB + Basic/Ward + Government -> NBB eligible -> ₱0 OOP
    const nbbGovWard = runAuditEngine(GOV_WARD_BILL, {
      auditId: "nbb-gov-ward",
      referencePackages: [PKG_44950],
      statutoryDiscountType: "senior",
      eligibilitySnapshot: {
        facility_ownership: "government",
        contributor_type: "indirect_nbb",
        accommodation_type: "basic_ward",
        has_mdr_or_pin: true,
        facility_level: "level_3",
      },
    });
    expect(nbbGovWard.is_nbb_eligible).toBe(true);
    expect(nbbGovWard.flags.some((f) => f.type === "nbb_violation")).toBe(true);
    expect(nbbGovWard.fair_out_of_pocket).toBe(0);

    // 2. Direct contributor Senior Citizen at Government Basic/Ward -> NEVER NBB!
    const directSeniorGovWard = runAuditEngine(GOV_WARD_BILL, {
      auditId: "direct-senior-gov-ward",
      referencePackages: [PKG_44950],
      statutoryDiscountType: "senior",
      eligibilitySnapshot: {
        facility_ownership: "government",
        contributor_type: "direct",
        accommodation_type: "basic_ward",
        has_mdr_or_pin: true,
        facility_level: "level_3",
      },
    });
    expect(directSeniorGovWard.is_nbb_eligible).toBe(false);
    expect(directSeniorGovWard.nbb_savings).toBe(0);
    expect(
      directSeniorGovWard.flags.some((f) => f.type === "nbb_violation")
    ).toBe(false);
    // Senior 20% discount on ₱10,000 ward charge still applies (₱2,000) -> Fair OOP = ₱8,000
    expect(directSeniorGovWard.senior_pwd_savings).toBeCloseTo(2000, 2);
    expect(directSeniorGovWard.fair_out_of_pocket).toBeCloseTo(8000, 2);

    // 3. Indirect/NBB voluntary Private Room at Government hospital (no_ward_bed_available: false) -> NOT NBB
    const voluntaryPrivate = runAuditEngine(GOV_WARD_BILL, {
      auditId: "nbb-voluntary-private",
      referencePackages: [PKG_44950],
      statutoryDiscountType: "senior",
      eligibilitySnapshot: {
        facility_ownership: "government",
        contributor_type: "indirect_nbb",
        accommodation_type: "non_basic_private",
        no_ward_bed_available: false,
        has_mdr_or_pin: true,
        facility_level: "level_3",
      },
    });
    expect(voluntaryPrivate.is_nbb_eligible).toBe(false);
    expect(voluntaryPrivate.nbb_savings).toBe(0);
    expect(
      voluntaryPrivate.flags.some((f) =>
        f.title.includes("Private Room Co-Payment Applies")
      )
    ).toBe(true);
    expect(voluntaryPrivate.fair_out_of_pocket).toBeCloseTo(8000, 2);

    // 4. Indirect/NBB in Private Room WITH no_ward_bed_available: true at Government hospital -> NBB eligible!
    const noWardBedException = runAuditEngine(GOV_WARD_BILL, {
      auditId: "nbb-no-ward-bed",
      referencePackages: [PKG_44950],
      statutoryDiscountType: "senior",
      eligibilitySnapshot: {
        facility_ownership: "government",
        contributor_type: "indirect_nbb",
        accommodation_type: "non_basic_private",
        no_ward_bed_available: true,
        has_mdr_or_pin: true,
        facility_level: "level_3",
      },
    });
    expect(noWardBedException.is_nbb_eligible).toBe(true);
    expect(noWardBedException.flags.some((f) => f.type === "nbb_violation")).toBe(
      true
    );
    expect(noWardBedException.fair_out_of_pocket).toBe(0);
  });

  it("preserves explicit net_balance_due: 0 and government facility_ownership across sanitization, merge, eligibility normalization, and audit", () => {
    expect(
      inferFacilityOwnershipFromHospitalName(
        "Vicente Sotto Memorial Medical Center — DOH Regional Hospital"
      )
    ).toBe("government");

    // NBB zero-balance SOA where printed net_balance_due is explicitly 0
    const sanitizedZero = sanitizeExtractedBill({
      hospital_name: "Philippine General Hospital",
      admission_date: "2025-05-01",
      discharge_date: "2025-05-04",
      case_rate_codes_detected: ["44950"],
      is_senior_or_pwd: false,
      line_items: [
        {
          id: "1",
          description: "Basic Charity Ward (3 Days)",
          category: "Room & Board",
          quantity: 3,
          unit_price: 2000,
          total_amount: 6000,
        },
        {
          id: "2",
          description: "Operating Room & Surgical Care",
          category: "Operating Room",
          quantity: 1,
          unit_price: 46800,
          total_amount: 46800,
        },
        {
          id: "3",
          description: "Less: NBB Write-Off",
          category: "Miscellaneous",
          quantity: 1,
          unit_price: 6000,
          total_amount: 6000,
        },
      ],
      gross_total: 52800,
      philhealth_total: 46800,
      senior_pwd_discount_total: 0,
      net_balance_due: 0, // Explicit zero must NEVER be clobbered to 6,000!
    });

    expect(sanitizedZero.facility_ownership).toBe("government");
    expect(sanitizedZero.line_items).toHaveLength(2); // "Less: NBB Write-Off" stripped
    expect(sanitizedZero.net_balance_due).toBe(0);

    // Preserves government ownership when eligibility snapshot omits facility_ownership
    const normalizedEligibility = normalizeEligibilitySnapshot(
      {
        contributor_type: "indirect_nbb",
        accommodation_type: "basic_ward",
        has_mdr_or_pin: true,
        facility_level: "level_3",
      },
      sanitizedZero.facility_ownership
    );
    expect(normalizedEligibility.facility_ownership).toBe("government");

    // Audit on an already zero-balance NBB SOA produces ₱0 OOP and zero false nbb_violation flags
    const zeroAudit = runAuditEngine(sanitizedZero, {
      auditId: "nbb-already-zero",
      referencePackages: [PKG_44950],
      eligibilitySnapshot: normalizedEligibility,
    });
    expect(zeroAudit.is_nbb_eligible).toBe(true);
    expect(zeroAudit.actual_out_of_pocket).toBe(0);
    expect(zeroAudit.fair_out_of_pocket).toBe(0);
    expect(zeroAudit.nbb_savings).toBe(0);
    expect(zeroAudit.flags.some((f) => f.type === "nbb_violation")).toBe(false);
    expect(zeroAudit.line_items.every((i) => i.status === "covered")).toBe(true);

    // Multi-page merge also preserves explicit net_balance_due: 0 on final summary page
    const mergedZero = mergeExtractedBills([
      {
        hospital_name: "Philippine General Hospital",
        facility_ownership: "government",
        case_rate_codes_detected: ["44950"],
        line_items: [
          {
            id: "item-1",
            description: "Basic Charity Ward",
            category: "Room & Board",
            quantity: 1,
            unit_price: 6000,
            total_amount: 6000,
          },
        ],
        gross_total: 6000,
        philhealth_total: 0,
        senior_pwd_discount_total: 0,
        net_balance_due: 6000,
      },
      {
        hospital_name: "Philippine General Hospital",
        facility_ownership: "government",
        case_rate_codes_detected: [],
        line_items: [
          {
            id: "item-1",
            description: "Operating Room",
            category: "Operating Room",
            quantity: 1,
            unit_price: 46800,
            total_amount: 46800,
          },
        ],
        gross_total: 52800,
        philhealth_total: 46800,
        senior_pwd_discount_total: 0,
        net_balance_due: 0,
      },
    ]);
    expect(mergedZero.facility_ownership).toBe("government");
    expect(mergedZero.net_balance_due).toBe(0);
  });
});

// ============================================================================
// Bonus: Statutory Rule Date Matching with Philippine SOA Date Formats
// ============================================================================
describe("Date normalization across selectStatutoryRuleForDate", () => {
  it("resolves versioned statutory_rules using MM/DD/YYYY and MMM DD, YYYY formats", () => {
    const rules: StatutoryRule[] = [
      {
        rule_code: "SENIOR_PWD",
        label: "Legacy 20% Rule",
        vat_divisor: 1.12,
        discount_rate: 0.2,
        incomplete_threshold: 0.8,
        eligible_categories: ["Drugs/Medicines"],
        citation: "RA 9994",
        effective_from: "2016-03-23",
        effective_to: "2024-12-31",
        superseded_by: "PC-2025-0001",
      },
      {
        rule_code: "SENIOR_PWD",
        label: "2025 Updated Rule",
        vat_divisor: 1.12,
        discount_rate: 0.25,
        incomplete_threshold: 0.8,
        eligible_categories: ["Drugs/Medicines"],
        citation: "RA 9994 (2025)",
        effective_from: "2025-01-01",
        effective_to: null,
      },
    ];

    expect(selectStatutoryRuleForDate(rules, "10/15/2024")?.discount_rate).toBe(
      0.2
    );
    expect(
      selectStatutoryRuleForDate(rules, "Feb 15, 2025")?.discount_rate
    ).toBe(0.25);
  });
});

// ============================================================================
// Scenario 7: Manila Doctors Hospital Cardiovascular Catheterization Lab SOA
// (Arazo, Edna C. 54/F — Coronary angiogram + Angioplasty, Oct 20, 2020, ₱350k)
// ============================================================================
describe("Scenario 7: Manila Doctors Hospital Cath Lab SOA (54/F, Coronary angiogram + Angioplasty)", () => {
  const PKG_92920_PCI: CatalogPackage = toCatalogPackage({
    case_code: "92920",
    procedure_keyword: "Percutaneous Coronary Intervention (PCI / Angioplasty)",
    hci_fee: 81000,
    prof_fee: 54000,
    total_case_rate: 135000,
    inclusive_items: [
      "Cath lab procedure room",
      "Routine guidewires, balloons, and standard catheter supplies",
      "Post-PCI recovery monitoring",
      "Interventional cardiologist professional fee",
    ],
    circular_id: "2024-0037",
    circular_number: "PC-2024-0037",
    effective_from: "2025-01-01",
    effective_to: null,
    is_verified: true,
  });

  const PKG_93458_ANGIOGRAM: CatalogPackage = toCatalogPackage({
    case_code: "93458",
    procedure_keyword: "Coronary Angiography (Cardiac Catheterization)",
    hci_fee: 42750,
    prof_fee: 28500,
    total_case_rate: 71250,
    inclusive_items: [
      "Cardiac catheterization lab fee",
      "Routine contrast media and diagnostic supplies",
      "ECG monitoring",
      "Attending cardiologist professional fee",
    ],
    circular_id: "2024-0037",
    circular_number: "PC-2024-0037",
    effective_from: "2025-01-01",
    effective_to: null,
    is_verified: true,
  });

  it("matches compound 'Coronary angiogram + Angioplasty' to both 92920 & 93458 via synonym & clinical token lookup", async () => {
    // 1. Morphological & Cath Lab synonym coverage
    expect(
      keywordCoverage(
        "Coronary angiogram",
        PKG_93458_ANGIOGRAM.keyword
      )
    ).toBeGreaterThanOrEqual(0.6);
    expect(
      keywordCoverage("Angioplasty", PKG_92920_PCI.keyword)
    ).toBeGreaterThanOrEqual(0.6);

    const matched = matchPackagesForDiagnosis(
      "Coronary angiogram + Angioplasty",
      [PKG_93458_ANGIOGRAM, PKG_92920_PCI]
    );
    expect(matched.map((p) => p.code).sort()).toEqual(["92920", "93458"]);

    // 2. extractClinicalSearchTokens expands angiogram -> angiography & angioplasty -> pci
    const tokens = extractClinicalSearchTokens(
      "Coronary angiogram + Angioplasty"
    );
    expect(tokens).toContain("angiography");
    expect(tokens).toContain("angioplasty");

    // 3. loadCandidatePackagesForBill loads both 92920 & 93458 with zero ICD/RVS codes on SOA
    const rows: MockPackageRow[] = [
      {
        id: "pkg-92920",
        case_code: "92920",
        procedure_keyword:
          "Percutaneous Coronary Intervention (PCI / Angioplasty)",
        hci_fee: 81000,
        prof_fee: 54000,
        total_case_rate: 135000,
        inclusive_items: PKG_92920_PCI.inclusive_items,
        circular_id: "2024-0037",
        circular_number: "PC-2024-0037",
        effective_from: "2025-01-01",
        effective_to: null,
        superseded_by: null,
        source_url: "https://www.philhealth.gov.ph/circulars/2024/",
        is_verified: true,
      },
      {
        id: "pkg-93458",
        case_code: "93458",
        procedure_keyword: "Coronary Angiography (Cardiac Catheterization)",
        hci_fee: 42750,
        prof_fee: 28500,
        total_case_rate: 71250,
        inclusive_items: PKG_93458_ANGIOGRAM.inclusive_items,
        circular_id: "2024-0037",
        circular_number: "PC-2024-0037",
        effective_from: "2025-01-01",
        effective_to: null,
        superseded_by: null,
        source_url: "https://www.philhealth.gov.ph/circulars/2024/",
        is_verified: true,
      },
    ];
    const { supabase: mockSupabase } = createMockCatalogSupabase(rows);
    const catalog = await loadCandidatePackagesForBill(mockSupabase, {
      codes: [],
      diagnosisText: "Coronary angiogram + Angioplasty",
      serviceDate: "October 20, 2020",
      lineItemDescriptions: [
        "2 pcs Drug Eluting stent",
        "6 pcs PTCA balloon",
        "2 pcs PTCA wire",
        "2 pcs Guiding catheter",
        "Professional fee - Php 170,000 less discount",
      ],
    });
    expect(catalog.error).toBeNull();
    expect(catalog.packages.map((p) => p.code).sort()).toEqual([
      "92920",
      "93458",
    ]);
  });

  it("sanitizes Arazo 54/F Cath Lab SOA: parses age 54 (non-Senior), procedure date, and PF courtesy discount without double-counting", () => {
    expect(parsePatientAge("Arazo, Edna C. 54/F")).toBe(54);
    expect(parsePatientAge("Date: 10/20/2020")).toBeUndefined();
    expect(
      parseInlineCourtesyDiscount(
        "Professional fee - Php 170,000 less discount",
        110000
      )
    ).toEqual({
      isCourtesy: true,
      originalGross: 170000,
      courtesyDiscount: 60000,
    });

    // Simulate OCR that mistakenly set is_senior_or_pwd: true and put ₱60k courtesy discount into senior_pwd_discount_total
    const sanitized = sanitizeExtractedBill({
      hospital_name:
        "Manila Doctors Hospital - Cardiovascular Catheterization Laboratory",
      patient_name: "Arazo, Edna C. 54/F",
      date_of_procedure: "October 20, 2020",
      diagnosis_or_procedure: "Coronary angiogram + Angioplasty",
      case_rate_codes_detected: [],
      is_senior_or_pwd: true,
      statutory_discount_type: "senior",
      line_items: [
        {
          id: "1",
          description: "2 pcs Drug Eluting stent",
          category: "Medical Supplies",
          quantity: 2,
          unit_price: 65000,
          total_amount: 130000,
        },
        {
          id: "2",
          description: "6 pcs PTCA balloon",
          category: "Medical Supplies",
          quantity: 6,
          unit_price: 15000,
          total_amount: 90000,
        },
        {
          id: "3",
          description: "2 pcs PTCA wire",
          category: "Medical Supplies",
          quantity: 2,
          unit_price: 0,
          total_amount: 0,
        },
        {
          id: "4",
          description: "2 pcs Guiding catheter",
          category: "Medical Supplies",
          quantity: 2,
          unit_price: 10000,
          total_amount: 20000,
        },
        {
          id: "5",
          description: "Professional fee - Php 170,000 less discount",
          category: "Professional Fees",
          quantity: 1,
          unit_price: 110000,
          total_amount: 110000,
          discount_applied: 60000,
          balance: 110000,
        },
      ],
      gross_total: 350000,
      philhealth_total: 0,
      senior_pwd_discount_total: 60000,
      net_balance_due: 350000,
    } as Partial<ExtractedBillData>);

    expect(sanitized.patient_age).toBe(54);
    expect(sanitized.admission_date).toBe("2020-10-20");
    expect(sanitized.statutory_discount_type).toBe("regular");
    expect(sanitized.is_senior_or_pwd).toBe(false);
    expect(sanitized.senior_pwd_discount_total).toBe(0);
    expect(sanitized.non_statutory_discount_total).toBe(60000);
    // Keep printed SOA TOTAL PAYABLES (₱350,000) as headline gross_total; pre-discount ₱410,000 is secondary only
    expect(sanitized.gross_total).toBe(350000);
    expect(sanitized.pre_discount_gross_total).toBe(410000);
    expect(sanitized.net_balance_due).toBe(350000);

    const pfLine = sanitized.line_items[4];
    expect(pfLine.total_amount).toBe(110000);
    expect(pfLine.original_gross_amount).toBe(170000);
    expect(pfLine.courtesy_discount).toBe(60000);
    expect(pfLine.discount_applied).toBe(0);
    expect(pfLine.balance).toBe(110000);
    expect(pfLine.already_net_discount).toBe(true);

    // Run full audit engine — even if a stale saved DB "senior" flag is passed on re-analyze,
    // patient_age < 60 MUST force statutory_discount_type = "regular"
    const audit = runAuditEngine(sanitized, {
      auditId: "manila-doctors-cath-lab-arazo",
      statutoryDiscountType: "senior",
      isSeniorOrPwdOverride: true,
      referencePackages: [PKG_93458_ANGIOGRAM, PKG_92920_PCI],
    });

    // 1. Both 92920 (PCI/Angioplasty) & 93458 (Coronary Angiography) detected + 2nd Case Rate rule
    expect(audit.detected_case_packages.map((p) => p.code).sort()).toEqual([
      "92920",
      "93458",
    ]);
    // 2. Non-Senior (54/F) -> stale "senior" overridden to "regular", zero statutory Senior discount
    expect(audit.statutory_discount_type).toBe("regular");
    expect(audit.senior_pwd_savings).toBe(0);
    expect(audit.statutory_reconciliation).toBeUndefined();

    // 3. Anti-unbundling against 92920: PTCA balloon (90k) + Guiding catheter (20k) = 110k;
    //    PTCA wire (FREE = 0) is covered; Drug Eluting stent (130k) stays out_of_pocket;
    //    Line 5 PF stays at net ₱110,000 with courtesy discount note
    expect(audit.line_items[0].status).toBe("out_of_pocket"); // Drug Eluting stent
    expect(audit.line_items[1].status).toBe("review_worthy"); // PTCA balloon
    expect(audit.line_items[1].is_unbundled_overcharge).toBe(true);
    expect(audit.line_items[2].status).toBe("covered"); // PTCA wire FREE
    expect(audit.line_items[3].status).toBe("review_worthy"); // Guiding catheter
    expect(audit.line_items[3].is_unbundled_overcharge).toBe(true);
    expect(audit.line_items[4].status).toBe("out_of_pocket"); // Professional fee
    expect(audit.line_items[4].total_amount).toBe(110000);
    expect(audit.line_items[4].flag_reason).toContain(
      "Original PF ₱170,000.00 less ₱60,000.00 courtesy discount"
    );
    expect(audit.disputed_overcharge_total).toBe(110000);

    // 4. 2nd Case Rate rule: 100% of 92920 (135,000: 81k HCI / 54k PF) + 50% of 93458 (35,625: 21,375 HCI / 14,250 PF)
    //    Total PhilHealth benefit entitled = 170,625 vs. 0 credited
    expect(audit.philhealth_credited).toBe(0);
    expect(audit.philhealth_coverage_total).toBe(170625);
    expect(audit.case_rate_shortfall).toBe(170625);

    // 5. Headline Total Billed = ₱350,000 (pre-discount ₱410,000 secondary), no double-subtraction of ₱60k:
    //    Total Requested Adjustments = ₱110,000 + ₱170,625 = ₱280,625
    //    Fair Balance Due = ₱350,000 - ₱280,625 = ₱69,375
    expect(audit.gross_total).toBe(350000);
    expect(audit.pre_discount_gross_total).toBe(410000);
    expect(audit.actual_out_of_pocket).toBe(350000);
    expect(audit.arithmetic_discrepancy ?? 0).toBe(0);
    expect(audit.fair_out_of_pocket).toBe(69375);

    // 6. Verify Negotiation Brief does NOT double PhilHealth Benefit (₱170,625 vs ₱0.00 credited, NOT ₱341,250)
    const briefText = buildPlainTextNegotiationBrief(audit, {
      representativeName: "Arazo, Edna C.",
      relationship: "Patient",
      contactInfo: "",
      preparedDate: "December 2, 2026",
      isSeniorOrPwd: false,
      statutoryDiscountType: "regular",
    });
    expect(briefText).toContain("Total Billed (SOA Payable):         ₱350,000.00");
    expect(briefText).not.toContain("410,000");
    expect(briefText).not.toContain("Pre-discount gross");
    expect(briefText).toContain("₱170,625.00 (vs. ₱0.00 credited on SOA)");
    expect(briefText).not.toContain("341,250");
    expect(briefText).toContain("₱280,625.00");
    expect(briefText).toContain("₱69,375.00");

    // 7. Historical procedure date note surfaced (2020-10-20 predates PC-2024-0037 effective 2025-01-01)
    expect(
      audit.flags.some(
        (f) =>
          f.type === "compliance_note" &&
          f.title.includes("Procedure Date Precedes Matched Circular")
      )
    ).toBe(true);
    expect(audit.negotiation_brief_summary).toContain("2020-10-20");
  });

  it("enforces NIRC Sec. 109(G) straight 20% on Senior Cath Lab supplies, guards PF from hospitalBundledVatInDiscount, and keeps footer math consistent", () => {
    const seniorCathBill: ExtractedBillData = {
      hospital_name:
        "Manila Doctors Hospital - Cardiovascular Catheterization Laboratory",
      patient_name: "Santos, Roberto M. 68/M",
      patient_age: 68,
      admission_date: "2025-05-10",
      diagnosis_or_procedure: "Coronary angiogram + Angioplasty",
      case_rate_codes_detected: [],
      is_senior_or_pwd: true,
      statutory_discount_type: "senior",
      line_items: [
        {
          id: "item-1",
          description: "2 pcs Drug Eluting stent",
          category: "Medical Supplies",
          quantity: 2,
          unit_price: 65000,
          total_amount: 130000,
          discount_applied: 0,
        },
        {
          id: "item-2",
          description: "Professional Fee - Interventional Cardiologist",
          category: "Professional Fees",
          quantity: 1,
          unit_price: 110000,
          total_amount: 110000,
          // Large discount exceeding 20% on PF must NEVER flip PF to vat_inclusive_goods
          discount_applied: 35000,
          balance: 75000,
        },
      ],
      gross_total: 240000,
      philhealth_total: 0,
      senior_pwd_discount_total: 35000,
      net_balance_due: 205000,
    };

    const audit = runAuditEngine(seniorCathBill, {
      auditId: "senior-cath-lab-footer-consistency",
      referencePackages: [],
    });

    // Cath Lab supplies are hospital-administered -> straight 20% (26,000), NOT / 1.12 (37,142.86)
    expect(audit.line_items[0].vat_treatment).toBe("vat_exempt_service");
    expect(audit.line_items[0].expected_statutory_relief).toBe(26000);

    // Professional Fee is ALWAYS NIRC Sec. 109(G) vat_exempt_service -> straight 20% (22,000)
    expect(audit.line_items[1].vat_treatment).toBe("vat_exempt_service");
    expect(audit.line_items[1].expected_statutory_relief).toBe(22000);

    // Footer reconciliation strictly satisfies: net_additional = max(0, total_entitled - already_credited)
    expect(audit.statutory_reconciliation).toBeDefined();
    expect(audit.statutory_reconciliation?.total_entitled).toBe(48000);
    expect(audit.statutory_reconciliation?.already_credited).toBe(35000);
    expect(audit.statutory_reconciliation?.net_additional).toBe(13000);
    expect(audit.senior_pwd_savings).toBe(13000);
    expect(audit.fair_out_of_pocket).toBe(192000);
  });
});

// ============================================================================
// Scenario 8: St. Mary's General Hospital - Batangas City (Typhoid Fever A01.0)
// Juan Dela Cruz (Age 68 Senior), ₱39,000 gross, ₱13,000 old PhilHealth rate,
// ₱5,200 + ₱2,785.71 = ₱7,985.71 statutory credit, ₱18,014.29 net balance due
// ============================================================================
describe("Scenario 8: St. Mary's General Hospital Typhoid SOA (A01.0, header ₱0.00 filtering & valid private facility lines)", () => {
  const PKG_A010_2025: CatalogPackage = toCatalogPackage({
    case_code: "A01.0",
    procedure_keyword: "TYPHOID FEVER",
    hci_fee: 13650,
    prof_fee: 5850,
    total_case_rate: 19500,
    inclusive_items: [
      "Hospital room, routine IV fluids, antibiotics, and typhoid laboratory workup",
    ],
    circular_id: "2024-0037",
    circular_number: "PC-2024-0037",
    effective_from: "2025-01-01",
    effective_to: null,
    is_verified: true,
  });

  it("drops ₱0.00 OCR header/diagnosis rows, keeps IV Fluids & Lab Workup as valid facility charges, and reconciles ₱11,514.29", () => {
    const sanitized = sanitizeExtractedBill({
      hospital_name: "ST. MARY'S GENERAL HOSPITAL - BATANGAS CITY",
      patient_name: "Juan Dela Cruz (Age: 68 - Senior Citizen ID #SC-2026-8841)",
      admission_date: "2026-11-15",
      discharge_date: "2026-11-19",
      primary_diagnosis: "Typhoid Fever",
      diagnosis_or_procedure: "Typhoid Fever (ICD-10: A01.0)",
      case_rate_codes_detected: ["A01.0"],
      is_senior_or_pwd: true,
      statutory_discount_type: "senior",
      line_items: [
        {
          id: "1",
          description: "Semi-Private Room & Board (4 days @ P2,500)",
          category: "Room & Board",
          quantity: 4,
          unit_price: 2500,
          total_amount: 10000,
        },
        {
          id: "2",
          description: "IV Fluids & Medications (Ceftriaxone, Paracetamol)",
          category: "Drugs/Medicines",
          quantity: 1,
          unit_price: 12400,
          total_amount: 12400,
        },
        {
          id: "3",
          description: "Laboratory & Blood Culture Workup",
          category: "Laboratory/Diagnostics",
          quantity: 1,
          unit_price: 6600,
          total_amount: 6600,
        },
        {
          id: "4",
          description: "Attending Physician Professional Fee",
          category: "Professional Fees",
          quantity: 1,
          unit_price: 10000,
          total_amount: 10000,
        },
        // Two hallucinated ₱0.00 OCR rows from SOA section & diagnosis headers
        {
          id: "5",
          description: "5. Hospital charges:",
          category: "Miscellaneous",
          quantity: 1,
          unit_price: 0,
          total_amount: 0,
        },
        {
          id: "6",
          description: "6. Typhoid Fever",
          category: "Miscellaneous",
          quantity: 1,
          unit_price: 0,
          total_amount: 0,
        },
      ],
      gross_total: 39000,
      philhealth_total: 13000,
      senior_pwd_discount_total: 7985.71, // 5,200.00 SC + 2,785.71 12% VAT
      net_balance_due: 18014.29,
    });

    // Issue 1 fixed: exact 4 real charge lines remain (₱0.00 header & diagnosis rows stripped)
    expect(sanitized.line_items).toHaveLength(4);
    expect(sanitized.line_items.map((i) => i.description)).toEqual([
      "Semi-Private Room & Board (4 days @ P2,500)",
      "IV Fluids & Medications (Ceftriaxone, Paracetamol)",
      "Laboratory & Blood Culture Workup",
      "Attending Physician Professional Fee",
    ]);
    expect(sanitized.patient_age).toBe(68);
    expect(sanitized.statutory_discount_type).toBe("senior");

    const audit = runAuditEngine(sanitized, {
      auditId: "st-marys-typhoid-a010",
      referencePackages: [PKG_A010_2025],
    });

    // Issue 2 fixed: Lines 2 & 3 are valid private-hospital facility charges (out_of_pocket, 0 review_worthy, 0 ₱0 warnings)
    expect(audit.line_items).toHaveLength(4);
    for (const item of audit.line_items) {
      expect(item.status).toBe("out_of_pocket");
      expect(item.is_unbundled_overcharge).toBe(false);
      expect(item.suggested_deduction).toBeUndefined();
    }
    expect(audit.disputed_overcharge_total).toBe(0);

    // Main reconciled calculations: ₱19,500 A01.0 vs ₱13,000 credited = ₱6,500 shortfall; ₱11,514.29 reconciled balance
    expect(audit.detected_case_packages.map((p) => p.code)).toEqual(["A01.0"]);
    expect(audit.gross_total).toBe(39000);
    expect(audit.actual_out_of_pocket).toBeCloseTo(18014.29, 2);
    expect(audit.philhealth_credited).toBe(13000);
    expect(audit.case_rate_shortfall).toBe(6500);
    expect(audit.senior_pwd_savings).toBe(0);
    expect(audit.fair_out_of_pocket).toBeCloseTo(11514.29, 2);

    const briefText = buildPlainTextNegotiationBrief(audit, {
      representativeName: "Juan Dela Cruz",
      relationship: "Patient",
      contactInfo: "",
      preparedDate: "December 2, 2026",
      isSeniorOrPwd: true,
      statutoryDiscountType: "senior",
    });
    expect(briefText).toContain("Total Billed (SOA Payable):         ₱39,000.00");
    expect(briefText).toContain("Hospital Stated Net Balance:        ₱18,014.29");
    expect(briefText).toContain("₱19,500.00 (vs. ₱13,000.00 credited on SOA)");
    expect(briefText).toContain("Total Identified Adjustments:       ₱6,500.00");
    expect(briefText).toContain("₱11,514.29");
  });

  it("auto-detects Senior privilege from Age 68 / SC ID + credit rows and never turns ₱7,985.71 into a fake ₱7,990 payment (+₱4.29 error)", () => {
    // Simulate fresh OCR where Gemini omitted is_senior_or_pwd and placed SC Discount + 12% VAT in credit rows
    const sanitized = sanitizeExtractedBill({
      hospital_name: "ST. MARY'S GENERAL HOSPITAL - BATANGAS CITY",
      patient_name: "Juan Dela Cruz (Age: 68 - Senior Citizen ID #SC-2026-8841)",
      admission_date: "2026-11-15",
      discharge_date: "2026-11-19",
      primary_diagnosis: "Typhoid Fever",
      diagnosis_or_procedure: "Typhoid Fever (ICD-10: A01.0)",
      case_rate_codes_detected: ["A01.0"],
      is_senior_or_pwd: false,
      statutory_discount_type: "regular",
      line_items: [
        {
          id: "1",
          description: "Semi-Private Room & Board (4 days @ P2,500)",
          category: "Room & Board",
          quantity: 4,
          unit_price: 2500,
          total_amount: 10000,
        },
        {
          id: "2",
          description: "IV Fluids & Medications (Ceftriaxone, Paracetamol)",
          category: "Drugs/Medicines",
          quantity: 1,
          unit_price: 12400,
          total_amount: 12400,
        },
        {
          id: "3",
          description: "Laboratory & Blood Culture Workup",
          category: "Laboratory/Diagnostics",
          quantity: 1,
          unit_price: 6600,
          total_amount: 6600,
        },
        {
          id: "4",
          description: "Attending Physician Professional Fee",
          category: "Professional Fees",
          quantity: 1,
          unit_price: 10000,
          total_amount: 10000,
        },
        {
          id: "c1",
          description: "Less: 20% Senior Citizen Discount (after PhilHealth)",
          category: "Miscellaneous",
          quantity: 1,
          unit_price: 5200,
          total_amount: 5200,
        },
        {
          id: "c2",
          description: "Less: 12% VAT Exemption",
          category: "Miscellaneous",
          quantity: 1,
          unit_price: 2785.71,
          total_amount: 2785.71,
        },
      ],
      gross_total: 39000,
      philhealth_total: 13000,
      senior_pwd_discount_total: 0,
      net_balance_due: 18014.29,
    });

    // Auto-detected Senior Citizen privilege & combined ₱7,985.71 statutory credit (NOT cash payment!)
    expect(sanitized.patient_age).toBe(68);
    expect(sanitized.statutory_discount_type).toBe("senior");
    expect(sanitized.is_senior_or_pwd).toBe(true);
    expect(sanitized.senior_pwd_discount_total).toBeCloseTo(7985.71, 2);
    expect(sanitized.cash_or_hmo_payments_total).toBeUndefined();

    // Auto-audit (no explicit override): resolves Senior, ₱7,985.71 statutory credit, ₱0 arithmetic error, ₱11,514.29 fair balance
    const autoAudit = runAuditEngine(sanitized, {
      auditId: "st-marys-auto-senior",
      referencePackages: [PKG_A010_2025],
    });
    expect(autoAudit.statutory_discount_type).toBe("senior");
    expect(autoAudit.statutory_reconciliation?.already_credited).toBeCloseTo(
      7985.71,
      2
    );
    expect(autoAudit.statutory_reconciliation?.cash_or_hmo_payments).toBe(0);
    expect(autoAudit.arithmetic_discrepancy ?? 0).toBe(0);
    expect(
      autoAudit.flags.some((f) => f.type === "arithmetic_discrepancy")
    ).toBe(false);
    expect(autoAudit.case_rate_shortfall).toBe(6500);
    expect(autoAudit.fair_out_of_pocket).toBeCloseTo(11514.29, 2);

    // Even if manually forced to "regular", ₱7,985.71 must NEVER become a fake ₱7,990 payment (+₱4.29 error)
    const manualRegularAudit = runAuditEngine(sanitized, {
      auditId: "st-marys-manual-regular",
      statutoryDiscountType: "regular",
      referencePackages: [PKG_A010_2025],
    });
    expect(manualRegularAudit.arithmetic_discrepancy ?? 0).toBe(0);
    expect(
      manualRegularAudit.flags.some((f) => f.type === "arithmetic_discrepancy")
    ).toBe(false);
    expect(manualRegularAudit.case_rate_shortfall).toBe(6500);
    expect(manualRegularAudit.fair_out_of_pocket).toBeCloseTo(11514.29, 2);
  });
});
