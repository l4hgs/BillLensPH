import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import { detectSoaCreditRow } from "@/lib/billingClassification";
import {
  extractClinicalSearchTokens,
  loadCandidatePackagesForBill,
  loadPaginatedPackageCatalog,
  parseRatesPaginationParams,
} from "@/lib/packageCatalog";
import {
  inferPackageCategory,
  normalizeBulkRow,
  parseBulkCsv,
  reconcileBulkPackageSplit,
  subtractOneDay,
} from "../../../scripts/import-acr-bulk.mjs";

describe("Bulk ACR Importer (scripts/import-acr-bulk.mjs)", () => {
  it("preserves explicit splits including prof_fee === 0 (e.g. Hemodialysis 90935)", () => {
    const dialysis = reconcileBulkPackageSplit(6350, 0, 6350, "90935");
    expect(dialysis).toEqual({
      hci_fee: 6350,
      prof_fee: 0,
      total_case_rate: 6350,
    });

    const explicit = reconcileBulkPackageSplit(28080, 18720, 46800, "44950");
    expect(explicit).toEqual({
      hci_fee: 28080,
      prof_fee: 18720,
      total_case_rate: 46800,
    });
  });

  it("derives 60/40 for numeric RVS and 70/30 for ICD-10 only when both hci_fee and prof_fee are 0", () => {
    const rvs = reconcileBulkPackageSplit(0, 0, 46800, "44950");
    expect(rvs).toEqual({
      hci_fee: 28080,
      prof_fee: 18720,
      total_case_rate: 46800,
    });

    const icd = reconcileBulkPackageSplit(0, 0, 22500, "J18.9");
    expect(icd).toEqual({
      hci_fee: 15750,
      prof_fee: 6750,
      total_case_rate: 22500,
    });
  });

  it("parses CSV, infers category, populates default inclusive_items, and computes version closeout date", () => {
    const csv = [
      "case_code,procedure_keyword,total_case_rate,hci_fee,prof_fee",
      '90935,"Hemodialysis Session, 156-Session Package",6350,6350,0',
      "J18.9,Community-Acquired Pneumonia Moderate Risk,22500,0,0",
    ].join("\n");

    const parsed = parseBulkCsv(csv);
    expect(parsed).toHaveLength(2);

    const dialysisRow = normalizeBulkRow(parsed[0], {
      circular: "2024-0023",
      effectiveFrom: "2025-01-01",
    });
    expect(dialysisRow).toMatchObject({
      case_code: "90935",
      hci_fee: 6350,
      prof_fee: 0,
      total_case_rate: 6350,
      category: "Renal",
      circular_id: "2024-0023",
      circular_number: "PC-2024-0023",
      effective_from: "2025-01-01",
      is_verified: true,
    });
    expect(dialysisRow?.inclusive_items.length).toBeGreaterThan(0);

    const capRow = normalizeBulkRow(parsed[1], {
      circular: "PC-2024-0037",
      effectiveFrom: "2025-01-01",
    });
    expect(capRow).toMatchObject({
      case_code: "J18.9",
      hci_fee: 15750,
      prof_fee: 6750,
      total_case_rate: 22500,
      category: "Medical",
      circular_number: "PC-2024-0037",
    });

    expect(inferPackageCategory("Cesarean Section", "59510")).toBe("Maternal");
    expect(subtractOneDay("2025-01-01")).toBe("2024-12-31");
  });

  it("cleanly normalizes 3-column PhilHealth Annex A rows (A42.1 17,355.00 / 12,148.50 / 5,206.50)", () => {
    const csv = [
      "case_code,procedure_keyword,total_case_rate,hci_fee,prof_fee",
      'A42.1,"ABDOMINAL ACTINOMYCOSIS","17,355.00","12,148.50","5,206.50"',
      'O00.0,"ABDOMINAL PREGNANCY","15,210.00","10,647.00","4,563.00"',
    ].join("\n");

    const parsed = parseBulkCsv(csv);
    expect(parsed).toHaveLength(2);

    const a421 = normalizeBulkRow(parsed[0], {
      circular: "PC-2024-0037",
      effectiveFrom: "2025-01-01",
    });
    expect(a421).toMatchObject({
      case_code: "A42.1",
      procedure_keyword: "ABDOMINAL ACTINOMYCOSIS",
      total_case_rate: 17355,
      hci_fee: 12148.5,
      prof_fee: 5206.5,
      category: "Medical",
      is_verified: true,
    });
    expect(a421?.procedure_keyword).not.toMatch(/\d+\.\d{2}/);

    const o000 = normalizeBulkRow(parsed[1], {
      circular: "PC-2024-0037",
      effectiveFrom: "2025-01-01",
    });
    expect(o000).toMatchObject({
      case_code: "O00.0",
      procedure_keyword: "ABDOMINAL PREGNANCY",
      total_case_rate: 15210,
      hci_fee: 10647,
      prof_fee: 4563,
      category: "Maternal",
    });
  });
});

describe("Paginated /api/rates & loadCandidatePackagesForBill", () => {
  it("parses and clamps pagination query params safely", () => {
    const defaults = parseRatesPaginationParams(new URLSearchParams());
    expect(defaults).toEqual({
      q: "",
      category: "All",
      page: 1,
      limit: 50,
      includeHistorical: false,
    });

    const clamped = parseRatesPaginationParams(
      new URLSearchParams(
        "q=appendectomy&category=Surgical&page=-2&limit=500&includeHistorical=true"
      )
    );
    expect(clamped).toEqual({
      q: "appendectomy",
      category: "Surgical",
      page: 1,
      limit: 100,
      includeHistorical: true,
    });

    const invalidCat = parseRatesPaginationParams(
      new URLSearchParams("category=InvalidCat&page=3&limit=25")
    );
    expect(invalidCat.category).toBe("All");
    expect(invalidCat.page).toBe(3);
    expect(invalidCat.limit).toBe(25);
  });

  it("loads paginated packages with exact count, totalPages, and scoped aliases", async () => {
    const aliasInSpy = vi.fn().mockResolvedValue({
      data: [{ package_id: "pkg-1", alias: "suture", kind: "token" }],
    });

    const mockSupabase = {
      from: (table: string) => {
        if (table === "philhealth_packages") {
          return {
            select: (_cols: string, opts?: { count?: string; head?: boolean }) => {
              if (opts?.head) {
                return {
                  lt: vi.fn().mockResolvedValue({ count: 12, error: null }),
                };
              }
              const chain = {
                or: vi.fn().mockReturnThis(),
                eq: vi.fn().mockReturnThis(),
                order: vi.fn().mockReturnThis(),
                range: vi.fn().mockResolvedValue({
                  data: [
                    {
                      id: "pkg-1",
                      case_code: "44950",
                      procedure_keyword: "Open Appendectomy",
                      hci_fee: 28080,
                      prof_fee: 18720,
                      total_case_rate: 46800,
                      inclusive_items: ["Standard drapes"],
                      circular_id: "2024-0037",
                      circular_number: "PC-2024-0037",
                      effective_from: "2025-01-01",
                      effective_to: null,
                      superseded_by: null,
                      source_url: "https://www.philhealth.gov.ph/circulars/2024/",
                      is_verified: true,
                      category: "Surgical",
                    },
                  ],
                  count: 125,
                  error: null,
                }),
              };
              return chain;
            },
          };
        }
        if (table === "package_item_aliases") {
          return {
            select: () => ({
              in: aliasInSpy,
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

    const result = await loadPaginatedPackageCatalog(
      mockSupabase,
      {
        q: "appendectomy",
        category: "Surgical",
        page: 2,
        limit: 50,
        includeHistorical: false,
      },
      "2026-11-29"
    );

    expect(result.error).toBeNull();
    expect(result.packages).toHaveLength(1);
    expect(result.packages[0].code).toBe("44950");
    expect(result.packages[0].category).toBe("Surgical");
    expect(result.totalCount).toBe(125);
    expect(result.totalPages).toBe(3);
    expect(result.historicalCount).toBe(12);
    expect(aliasInSpy).toHaveBeenCalledWith("package_id", ["pkg-1"]);
  });

  it("sorts expired pre-2025 rows first when includeHistorical=true and no search query is active", async () => {
    const orderSpy = vi.fn().mockReturnThis();
    const mockSupabase = {
      from: (table: string) => {
        if (table === "philhealth_packages") {
          return {
            select: (_cols: string, opts?: { count?: string; head?: boolean }) => {
              if (opts?.head) {
                return {
                  lt: vi.fn().mockResolvedValue({ count: 21, error: null }),
                };
              }
              return {
                or: vi.fn().mockReturnThis(),
                eq: vi.fn().mockReturnThis(),
                order: orderSpy,
                range: vi.fn().mockResolvedValue({
                  data: [],
                  count: 21,
                  error: null,
                }),
              };
            },
          };
        }
        if (table === "package_item_aliases") {
          return {
            select: () => ({ in: vi.fn().mockResolvedValue({ data: [] }) }),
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

    await loadPaginatedPackageCatalog(
      mockSupabase,
      {
        q: "",
        category: "All",
        page: 1,
        limit: 50,
        includeHistorical: true,
      },
      "2026-11-29"
    );

    expect(orderSpy).toHaveBeenNthCalledWith(1, "effective_to", {
      ascending: false,
      nullsFirst: false,
    });
  });

  it("extracts clinical tokens and queries targeted candidates in loadCandidatePackagesForBill", async () => {
    expect(
      extractClinicalSearchTokens(
        "Acute Community-Acquired Pneumonia, Moderate Risk (Right)"
      )
    ).toEqual(["community-acquired", "pneumonia"]);

    const codeInSpy = vi.fn().mockResolvedValue({
      data: [
        {
          id: "pkg-44950",
          case_code: "44950",
          procedure_keyword: "Open Appendectomy",
          hci_fee: 28080,
          prof_fee: 18720,
          total_case_rate: 46800,
          inclusive_items: ["Standard drapes"],
          circular_id: "2024-0037",
          circular_number: "PC-2024-0037",
          effective_from: "2025-01-01",
          effective_to: null,
          superseded_by: null,
          source_url: "https://www.philhealth.gov.ph/circulars/2024/",
          is_verified: true,
        },
      ],
      error: null,
    });
    const keywordLimitSpy = vi.fn().mockResolvedValue({
      data: [],
      error: null,
    });
    const aliasInSpy = vi.fn().mockResolvedValue({
      data: [{ package_id: "pkg-44950", alias: "gauze", kind: "token" }],
    });

    const mockSupabase = {
      from: (table: string) => {
        if (table === "philhealth_packages") {
          return {
            select: () => ({
              in: codeInSpy,
              or: () => ({ limit: keywordLimitSpy }),
              limit: keywordLimitSpy,
            }),
          };
        }
        if (table === "package_item_aliases") {
          return {
            select: () => ({ in: aliasInSpy }),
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

    const catalog = await loadCandidatePackagesForBill(mockSupabase, {
      codes: ["44950"],
      diagnosisText: "Acute Appendicitis",
      limit: 100,
    });

    expect(catalog.error).toBeNull();
    expect(catalog.packages).toHaveLength(1);
    expect(catalog.packages[0].code).toBe("44950");
    expect(codeInSpy).toHaveBeenCalledWith("case_code", ["44950"]);
    expect(keywordLimitSpy).toHaveBeenCalledWith(100);
    expect(aliasInSpy).toHaveBeenCalledWith("package_id", ["pkg-44950"]);
  });

  it("classifies standalone 12% VAT Exemption credit rows as statutory_discount rather than cash/HMO payment", () => {
    expect(detectSoaCreditRow("Less: 12% VAT Exemption")).toBe(
      "statutory_discount"
    );
    expect(detectSoaCreditRow("12% VAT Exemption")).toBe("statutory_discount");
    expect(detectSoaCreditRow("VAT Exempt Discount")).toBe("statutory_discount");
    expect(detectSoaCreditRow("Less: Cash Payment")).toBe("payment");
  });
});
