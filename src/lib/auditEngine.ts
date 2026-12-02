import type {
  AccommodationType,
  ExtractedBillData,
  AuditEngineResult,
  AuditedLineItem,
  AuditFlag,
  AuditTier,
  CatalogPackage,
  EligibilitySnapshot,
  FacilityLevel,
  FacilityOwnership,
  FacilityOwnershipSelection,
  MatchedCasePackage,
  PhilHealthContributorType,
  StatutoryDiscountSelection,
  StatutoryDiscountType,
  StatutoryReconciliation,
  StatutoryRule,
} from "@/types/audit";
import { formatPHP } from "./utils";
import {
  detectVatExemptFromDescription,
  inferFacilityOwnershipFromHospitalName,
  isNonChargeableSoaRow,
  isZeroAmountHeaderOrDiagnosisRow,
  parseInlineCourtesyDiscount,
  parsePatientAge,
} from "./gemini";
import {
  FACILITY_SERVICE_CATEGORIES,
  computeStatutoryRelief,
  resolveBillingCategory,
  round2,
  vatTreatmentFor,
} from "./billingClassification";
import {
  containsPhrase,
  findMatchingAlias,
  matchPackagesForDiagnosis,
  normalizeText,
} from "./itemMatcher";
import {
  defaultAliasesForCode,
  normalizeServiceDate,
  selectActivePackagesForDate,
  selectStatutoryRuleForDate,
  toCatalogPackage,
  toMatchedPackage,
} from "./packageCatalog";

export { toCatalogPackage, toMatchedPackage };

export function normalizeStatutoryDiscountSelection(
  value?: unknown,
  fallbackIsSeniorOrPwd?: boolean
): StatutoryDiscountSelection {
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "auto") return "auto";
    if (normalized === "pwd") return "pwd";
    if (normalized === "senior") return "senior";
    if (normalized === "regular" || normalized === "none") return "regular";
  }
  if (typeof fallbackIsSeniorOrPwd === "boolean") {
    return fallbackIsSeniorOrPwd ? "senior" : "regular";
  }
  return "auto";
}

export function normalizeStatutoryDiscountType(
  value?: unknown,
  fallbackIsSeniorOrPwd?: boolean
): StatutoryDiscountType {
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "pwd") return "pwd";
    if (normalized === "senior") return "senior";
    if (normalized === "regular" || normalized === "none") return "regular";
  }
  if (typeof fallbackIsSeniorOrPwd === "boolean") {
    return fallbackIsSeniorOrPwd ? "senior" : "regular";
  }
  return "regular";
}

export const DEFAULT_ELIGIBILITY_SNAPSHOT: EligibilitySnapshot = {
  contributor_type: "unknown",
  accommodation_type: "unknown",
  has_mdr_or_pin: true,
  facility_level: "unknown",
  facility_ownership: "auto",
  no_ward_bed_available: false,
};

export function normalizeEligibilitySnapshot(
  raw?: unknown,
  fallbackFacilityOwnership: FacilityOwnershipSelection = "auto"
): EligibilitySnapshot {
  if (!raw || typeof raw !== "object") {
    return {
      ...DEFAULT_ELIGIBILITY_SNAPSHOT,
      facility_ownership: fallbackFacilityOwnership,
    };
  }
  const rec = raw as Record<string, unknown>;

  const validContributor: PhilHealthContributorType[] = [
    "direct",
    "indirect_nbb",
    "lifetime",
    "unknown",
  ];
  const contributor_type: PhilHealthContributorType =
    typeof rec.contributor_type === "string" &&
    validContributor.includes(rec.contributor_type as PhilHealthContributorType)
      ? (rec.contributor_type as PhilHealthContributorType)
      : "unknown";

  const validAccommodation: AccommodationType[] = [
    "basic_ward",
    "non_basic_private",
    "unknown",
  ];
  const accommodation_type: AccommodationType =
    typeof rec.accommodation_type === "string" &&
    validAccommodation.includes(rec.accommodation_type as AccommodationType)
      ? (rec.accommodation_type as AccommodationType)
      : "unknown";

  const has_mdr_or_pin =
    typeof rec.has_mdr_or_pin === "boolean" ? rec.has_mdr_or_pin : true;

  const validFacility: FacilityLevel[] = [
    "level_1",
    "level_2",
    "level_3",
    "asc",
    "unknown",
  ];
  const facility_level: FacilityLevel =
    typeof rec.facility_level === "string" &&
    validFacility.includes(rec.facility_level as FacilityLevel)
      ? (rec.facility_level as FacilityLevel)
      : "unknown";

  const rawFacilityOwnership =
    typeof rec.facility_ownership === "string"
      ? rec.facility_ownership.trim().toLowerCase()
      : undefined;
  const facility_ownership: FacilityOwnershipSelection =
    rawFacilityOwnership === "government" || rawFacilityOwnership === "private"
      ? rawFacilityOwnership
      : fallbackFacilityOwnership;

  const no_ward_bed_available =
    typeof rec.no_ward_bed_available === "boolean"
      ? rec.no_ward_bed_available
      : false;

  return {
    contributor_type,
    accommodation_type,
    has_mdr_or_pin,
    facility_level,
    facility_ownership,
    no_ward_bed_available,
  };
}

const LUMP_SUM_DEPARTMENT_PATTERN =
  /^\s*(central\s+suppl(?:y|ies)(\s+room)?(\s*[/(-].*)?|csr(\s*[/(-].*)?|medical\s+suppl(?:y|ies)(\s*(charges?|fees?|room|[/(-].*))?|suppl(?:y|ies)(\s*(charges?|fees?))?|laborator(?:y|ies)(\s*(charges?|fees?|&?\s*diagnostics?|[/(-].*))?|lab(\s+charges?|\s+fees?|\s*[/(-].*)?|dept\.?\s+of\s+(clinical\s+)?laborator(?:y|ies).*|clinical\s+laborator(?:y|ies).*|pharmacy(\s*[-–—/(-].*|\s+(charges?|fees?))?|drugs?\s*(?:&|and)\s*medicines?(\s*(charges?|fees?|[/(-].*))?)\s*$/i;

function isLumpSumDepartmentCharge(description: string): boolean {
  return LUMP_SUM_DEPARTMENT_PATTERN.test((description || "").trim());
}

/**
 * Matches described multi-item clinical/facility summary lines on private
 * hospital medical confinements (e.g., `"IV Fluids & Medications (Ceftriaxone, Paracetamol)"`,
 * `"Laboratory & Blood Culture Workup"`). On a non-NBB private admission, these
 * are legitimate facility charges covered via the fixed PhilHealth Case Rate
 * deduction rather than single-item unbundled surgical consumables.
 */
const PRIVATE_FACILITY_BUNDLE_PATTERN =
  /^\s*(?:iv\s+fluids?\s*(?:&|and|\+)\s*(?:medications?|medicines?|drugs?)|(?:medications?|medicines?|drugs?)\s*(?:&|and|\+)\s*iv\s+fluids?|laborator(?:y|ies)\s*(?:&|and|\+)\s*[\w\s/-]*\bworkup\b|(?:clinical\s+)?(?:lab(?:oratory)?|diagnostic)\s+workup\b)/i;

function isPrivateFacilityBundleSummary(description: string): boolean {
  return PRIVATE_FACILITY_BUNDLE_PATTERN.test((description || "").trim());
}

/**
 * Matches Emergency Room-only descriptions that map to the `Room & Board`
 * category (ROOM_AND_ER) without indicating an inpatient ward/room confinement.
 */
const EMERGENCY_ONLY_ROOM_PATTERN =
  /^\s*(emergency(\s+(room|dept|department|services?|fees?|charges?))?|er(\s+(fees?|charges?|services?|room))?|e\.r\.(\s*(fees?|charges?|room))?)\s*$/i;

/**
 * Normalizes PhilHealth RVS / ICD-10 case-rate codes so prefixes like
 * `"RVS 44950"` or `"ICD-10 A01.0"` and dotless variants (`"A010"` <-> `"A01.0"`)
 * compare identically.
 */
function normalizeCaseCode(raw: string): string {
  const stripped = (raw || "")
    .trim()
    .replace(/^(?:rvs|icd[-\s]?10|case\s*rate|code|cr)\s*[:#-]?\s*/i, "");
  return stripped.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Determines whether a bill represents an inpatient hospital confinement vs.
 * an outpatient / ER / retail pharmacy encounter for NIRC Sec. 109(G) &
 * BIR RR 16-2005 Sec. 4.109-1(B)(1)(g) / RR 7-2010 / RMC 71-2022 VAT rules:
 *
 * - Inpatient hospital confinement: Drugs/Medicines & Medical Supplies dispensed
 *   by the hospital pharmacy/CSR as part of inpatient services are VAT-exempt
 *   hospital services (straight 20% Senior/PWD discount, no `/ 1.12` stripping),
 *   unless the SOA itself shows 12% VAT was billed & stripped.
 * - Outpatient / ER walk-in / retail pharmacy: Drugs/Medicines & Medical Supplies
 *   are subject to 12% VAT (`Billed / 1.12 * 0.80`), unless the specific item is
 *   already VAT-exempt under TRAIN/CREATE (`is_vat_exempt` / `detectVatExemptFromDescription`).
 */
const HOSPITAL_PROCEDURE_FACILITY_PATTERN =
  /\b(catheterization\s+lab(?:oratory)?|cath\s*lab|heart\s+institute|cardiovascular\s+center|surgical\s+center|operating\s+room|endoscopy\s+unit)\b/i;

const HOSPITAL_INVASIVE_PROCEDURE_PATTERN =
  /\b(angiogram|angiography|angioplasty|ptca|pci|catheterization|appendectomy|cholecystectomy|cesarean|caesarean|hysterectomy|laparotomy|cabg|coronary\s+bypass|stenting)\b/i;

const HOSPITAL_INVASIVE_SUPPLY_PATTERN =
  /\b(drug\s+eluting\s+stent|bare\s+metal\s+stent|ptca\s+balloon|ptca\s+wire|guiding\s+catheter|introducer\s+sheath|pacemaker|trocar|spinal\s+anesthesia)\b/i;

function isInpatientConfinementBill(
  extracted: ExtractedBillData,
  normalizedLineItems: ExtractedBillData["line_items"],
  eligibilitySnapshot: EligibilitySnapshot
): boolean {
  const explicitEncounter = (
    extracted as ExtractedBillData & { encounter_type?: string }
  ).encounter_type
    ?.trim()
    .toLowerCase();
  if (explicitEncounter === "inpatient") return true;
  if (explicitEncounter === "outpatient") return false;

  // Inpatient accommodation explicitly selected (basic ward or private room)
  if (
    eligibilitySnapshot.accommodation_type === "basic_ward" ||
    eligibilitySnapshot.accommodation_type === "non_basic_private"
  ) {
    return true;
  }

  // Operating Room / Delivery Room / PACU line item
  if (normalizedLineItems.some((item) => item.category === "Operating Room")) {
    return true;
  }

  // Non-ER Room & Board line item (ward, private room, ICU, accommodation, etc.)
  if (
    normalizedLineItems.some(
      (item) =>
        item.category === "Room & Board" &&
        !EMERGENCY_ONLY_ROOM_PATTERN.test((item.description || "").trim())
    )
  ) {
    return true;
  }

  // Multi-day confinement dates (admission_date and discharge_date both present and distinct)
  const admit = extracted.admission_date?.trim();
  const discharge = extracted.discharge_date?.trim();
  if (admit && discharge && admit !== discharge) {
    return true;
  }

  // Hospital-administered interventional / surgical procedures (e.g., Cath Lab angiogram/angioplasty,
  // coronary stenting, surgical procedures) are hospital services under NIRC Sec. 109(G), not retail pharmacy.
  const facilityContext = `${extracted.hospital_name || ""} ${extracted.detected_document_type || ""}`;
  if (HOSPITAL_PROCEDURE_FACILITY_PATTERN.test(facilityContext)) {
    return true;
  }
  const clinicalContext = `${extracted.diagnosis_or_procedure || ""} ${extracted.primary_diagnosis || ""}`;
  if (HOSPITAL_INVASIVE_PROCEDURE_PATTERN.test(clinicalContext)) {
    return true;
  }
  if (
    normalizedLineItems.some((item) =>
      HOSPITAL_INVASIVE_SUPPLY_PATTERN.test(item.description || "")
    )
  ) {
    return true;
  }

  return false;
}

/**
 * Rule engine for a single bill. Pure function: the PhilHealth package catalog
 * is passed in (see `packageCatalog.ts`) and nothing here holds peso rates,
 * so changing a case rate or circular is a data change, not a code change.
 */

export interface AuditOptions {
  auditId: string;
  isSeniorOrPwdOverride?: boolean;
  /** Mutually exclusive statutory privilege ('auto' | 'regular' | 'senior' | 'pwd' — no double-stacking per RA 9994 IRR). */
  statutoryDiscountType?: StatutoryDiscountSelection;
  /** Optional explicit hospital ownership override ('auto' | 'private' | 'government'). */
  facilityType?: FacilityOwnershipSelection;
  /** Packages from the `philhealth_packages` catalog (may omit `aliases` if mapped from UI state). */
  referencePackages?: Array<CatalogPackage | MatchedCasePackage>;
  /** Optional parameterized Senior/PWD statutory rule from `statutory_rules`. */
  statutoryRule?: StatutoryRule;
  /** Optional list of versioned `statutory_rules` rows to date-select by the bill's statement/discharge date. */
  statutoryRules?: StatutoryRule[];
  /** Optional PhilHealth Member Eligibility & Ward Accommodation snapshot (Migration 007). */
  eligibilitySnapshot?: Partial<EligibilitySnapshot> | null;
  /** Per-item tier chosen by the user in the Audit Studio, keyed by line item id. */
  manualStatusOverrides?: Record<string, AuditTier>;
}

const DEFAULT_STATUTORY_RULE: StatutoryRule = {
  rule_code: "SENIOR_PWD",
  label: "Senior Citizen (60+) & PWD Statutory Relief",
  vat_divisor: 1.12,
  discount_rate: 0.2,
  incomplete_threshold: 0.8,
  eligible_categories: [
    "Drugs/Medicines",
    "Medical Supplies",
    "Laboratory/Diagnostics",
    "Professional Fees",
    "Room & Board",
    "Operating Room",
  ],
  citation: "RA 9994 / RA 10754",
};

/** Categories that are never treated as bundled HCI supplies (PF is its own bucket). */
const NEVER_UNBUNDLED: ReadonlySet<string> = new Set(["Professional Fees"]);

function ensureCatalogPackage(
  pkg: CatalogPackage | MatchedCasePackage
): CatalogPackage {
  if ("aliases" in pkg && Array.isArray(pkg.aliases)) {
    return pkg;
  }
  return {
    ...pkg,
    aliases: defaultAliasesForCode(pkg.code),
  };
}

/** Drops matcher-only data before a package is stored in audit results. */
function toPublicPackage(pkg: CatalogPackage): MatchedCasePackage {
  const isVerified =
    typeof pkg.is_verified === "boolean"
      ? pkg.is_verified
      : !Boolean(pkg.source_url?.startsWith("ai_grounded"));
  return {
    code: pkg.code,
    keyword: pkg.keyword,
    total_rate: pkg.total_rate,
    hci_fee: pkg.hci_fee,
    prof_fee: pkg.prof_fee,
    inclusive_items: pkg.inclusive_items,
    is_verified: isVerified,
    ...(pkg.circular_id ? { circular_id: pkg.circular_id } : {}),
    ...(pkg.circular_number ? { circular_number: pkg.circular_number } : {}),
    ...(pkg.effective_from ? { effective_from: pkg.effective_from } : {}),
    ...(pkg.effective_to !== undefined
      ? { effective_to: pkg.effective_to }
      : {}),
    ...(pkg.superseded_by !== undefined
      ? { superseded_by: pkg.superseded_by }
      : {}),
    ...(pkg.source_url !== undefined ? { source_url: pkg.source_url } : {}),
    ...(pkg.is_estimated_split ? { is_estimated_split: true } : {}),
  };
}

/**
 * Finds the case-rate packages that apply to a bill, in priority order:
 * explicit case codes, then the diagnosis text, then a line item that names
 * the procedure or its code.
 */
function matchPackages(
  extracted: ExtractedBillData,
  catalog: CatalogPackage[]
): CatalogPackage[] {
  const matched: CatalogPackage[] = [];
  const add = (pkg: CatalogPackage) => {
    if (
      !matched.some(
        (m) => normalizeCaseCode(m.code) === normalizeCaseCode(pkg.code)
      )
    ) {
      matched.push(pkg);
    }
  };

  for (const code of extracted.case_rate_codes_detected) {
    const wanted = normalizeCaseCode(code);
    if (!wanted) continue;
    const pkg = catalog.find((p) => normalizeCaseCode(p.code) === wanted);
    if (pkg) add(pkg);
  }
  if (matched.length > 0) return matched;

  const diagnosisCandidates = [
    extracted.diagnosis_or_procedure?.trim(),
    extracted.primary_diagnosis?.trim(),
  ].filter((v): v is string => Boolean(v));

  // Check if a catalog code is explicitly embedded in diagnosis text (e.g. "Typhoid fever (A01.0)" or "RVS 44950")
  if (diagnosisCandidates.length > 0) {
    const combinedDiagnosis = diagnosisCandidates.join(" ");
    const diagTokens = new Set(
      normalizeText(combinedDiagnosis)
        .split(" ")
        .filter((t) => t.length >= 3)
    );
    for (const pkg of catalog) {
      const normCode = normalizeCaseCode(pkg.code);
      if (
        containsPhrase(combinedDiagnosis, pkg.code) ||
        (normCode.length >= 4 && diagTokens.has(normCode))
      ) {
        add(pkg);
      }
    }
    if (matched.length > 0) return matched;

    for (const diag of diagnosisCandidates) {
      const hits = matchPackagesForDiagnosis(diag, catalog);
      for (const pkg of hits) {
        add(pkg);
      }
      if (matched.length > 0) return matched;
    }

    if (diagnosisCandidates.length > 1) {
      const hits = matchPackagesForDiagnosis(combinedDiagnosis, catalog);
      for (const pkg of hits) {
        add(pkg);
      }
      if (matched.length > 0) return matched;
    }
  }

  for (const item of extracted.line_items) {
    for (const pkg of catalog) {
      if (
        containsPhrase(item.description, pkg.keyword) ||
        containsPhrase(item.description, pkg.code)
      ) {
        add(pkg);
      }
    }
  }
  return matched;
}

export function runAuditEngine(
  extracted: ExtractedBillData,
  options: AuditOptions
): AuditEngineResult {
  const extractedDiscountType = normalizeStatutoryDiscountType(
    extracted.statutory_discount_type,
    extracted.is_senior_or_pwd
  );

  // Guard against false Senior Citizen (60+) inference when the SOA explicitly prints
  // an age under 60 (e.g. "Arazo, Edna C. 54/F") — including stale saved DB values passed
  // through on re-analyze or page reload — unless explicit Senior/OSCA wording appears on
  // the SOA. PWD (RA 10754) has no minimum age requirement and is always allowed.
  const parsedPatientAge =
    typeof extracted.patient_age === "number" &&
    Number.isFinite(extracted.patient_age) &&
    extracted.patient_age >= 0 &&
    extracted.patient_age <= 120
      ? Math.floor(extracted.patient_age)
      : parsePatientAge(extracted.patient_name);
  const hasExplicitSeniorLineOrHeaderText =
    extracted.line_items.some((item) =>
      /\b(senior(\s+citizens?)?|osca|ra\s*9994)\b/i.test(item.description || "")
    ) ||
    /\b(senior(\s+citizens?)?|osca|sc[\s#-]*\d|ra\s*9994)\b/i.test(
      extracted.patient_name || ""
    );
  const hasExplicitPwdLineOrHeaderText =
    extracted.line_items.some((item) =>
      /\b(pwd(\s*id)?|persons?\s+with\s+disabilit(?:y|ies)|pdao|ra\s*10754)\b/i.test(
        item.description || ""
      )
    ) ||
    /\b(pwd(\s*id)?|persons?\s+with\s+disabilit(?:y|ies)|pdao|ra\s*10754)\b/i.test(
      extracted.patient_name || ""
    );
  const isUnderageForSenior =
    parsedPatientAge !== undefined &&
    parsedPatientAge < 60 &&
    !hasExplicitSeniorLineOrHeaderText;
  const isOcrDetectedPwd =
    extractedDiscountType === "pwd" || hasExplicitPwdLineOrHeaderText;
  const isOcrDetectedSenior =
    !isUnderageForSenior &&
    !isOcrDetectedPwd &&
    (extractedDiscountType === "senior" ||
      (parsedPatientAge !== undefined && parsedPatientAge >= 60) ||
      hasExplicitSeniorLineOrHeaderText ||
      (extracted.senior_pwd_discount_total || 0) > 0);
  const effectiveExtractedDiscountType: StatutoryDiscountType =
    isOcrDetectedPwd
      ? "pwd"
      : isOcrDetectedSenior
        ? "senior"
        : "regular";

  const requestedPrivilegeSelection: StatutoryDiscountSelection | undefined =
    options.statutoryDiscountType !== undefined
      ? normalizeStatutoryDiscountSelection(options.statutoryDiscountType)
      : undefined;

  const rawResolvedDiscountType: StatutoryDiscountType =
    requestedPrivilegeSelection === "auto"
      ? effectiveExtractedDiscountType
      : requestedPrivilegeSelection !== undefined
        ? requestedPrivilegeSelection
        : options.isSeniorOrPwdOverride === false
          ? "regular"
          : options.isSeniorOrPwdOverride === true
            ? effectiveExtractedDiscountType !== "regular"
              ? effectiveExtractedDiscountType
              : "senior"
            : effectiveExtractedDiscountType;

  const resolvedDiscountType: StatutoryDiscountType =
    rawResolvedDiscountType === "senior" && isUnderageForSenior
      ? "regular"
      : rawResolvedDiscountType;

  const isSeniorOrPwd = resolvedDiscountType !== "regular";
  const privilegeLabel =
    resolvedDiscountType === "pwd"
      ? "PWD (RA 10754)"
      : "Senior Citizen (RA 9994)";
  const escalationAgency =
    resolvedDiscountType === "pwd"
      ? "Persons with Disability Affairs Office (PDAO)"
      : "Office for Senior Citizens Affairs (OSCA)";

  // Admission-date time travel: resolve active circulars by admission_date first
  const rawExplicitServiceDate =
    extracted.admission_date ||
    extracted.discharge_date ||
    extracted.statement_date;
  const serviceDate =
    normalizeServiceDate(rawExplicitServiceDate) ||
    rawExplicitServiceDate ||
    new Date().toISOString().slice(0, 10);

  const inferredFacilityOwnership: FacilityOwnership =
    extracted.facility_ownership === "government" ||
    extracted.facility_ownership === "private"
      ? extracted.facility_ownership
      : inferFacilityOwnershipFromHospitalName(extracted.hospital_name);
  const explicitFacilityOverride: FacilityOwnership | undefined =
    options.facilityType === "government" || options.facilityType === "private"
      ? options.facilityType
      : options.eligibilitySnapshot?.facility_ownership === "government" ||
          options.eligibilitySnapshot?.facility_ownership === "private"
        ? options.eligibilitySnapshot.facility_ownership
        : undefined;
  const baseEligibilityInput =
    options.eligibilitySnapshot ?? extracted.eligibility_snapshot;
  const eligibilitySnapshot = normalizeEligibilitySnapshot(
    explicitFacilityOverride
      ? {
          ...(baseEligibilityInput ?? {}),
          facility_ownership: explicitFacilityOverride,
        }
      : baseEligibilityInput,
    inferredFacilityOwnership
  );
  const facilityOwnership: FacilityOwnership =
    eligibilitySnapshot.facility_ownership === "government" ||
    eligibilitySnapshot.facility_ownership === "private"
      ? eligibilitySnapshot.facility_ownership
      : inferredFacilityOwnership;
  const noWardBedAvailable = Boolean(eligibilitySnapshot.no_ward_bed_available);
  // Explicit `direct` contributors are NEVER NBB-eligible (even if Senior/PWD).
  // Only `indirect_nbb`, `lifetime`, or `unknown` + Senior/PWD (RA 10645 / RA 11228) qualify.
  const isNbbQualifiedMember =
    eligibilitySnapshot.contributor_type === "indirect_nbb" ||
    eligibilitySnapshot.contributor_type === "lifetime" ||
    (eligibilitySnapshot.contributor_type === "unknown" && isSeniorOrPwd);
  const isNbbEligible =
    facilityOwnership === "government" &&
    isNbbQualifiedMember &&
    (eligibilitySnapshot.accommodation_type === "basic_ward" ||
      (eligibilitySnapshot.accommodation_type === "non_basic_private" &&
        noWardBedAvailable));

  const statutoryRule =
    (options.statutoryRules && options.statutoryRules.length > 0
      ? selectStatutoryRuleForDate(options.statutoryRules, serviceDate)
      : undefined) ??
    options.statutoryRule ??
    DEFAULT_STATUTORY_RULE;

  const effectiveCitation =
    resolvedDiscountType === "pwd"
      ? statutoryRule.citation === "RA 9994 / RA 10754"
        ? "RA 10754 (Expanded Benefits and Privileges of Persons with Disability) & PDAO Guidelines"
        : statutoryRule.citation.includes("10754")
          ? `${statutoryRule.citation} & PDAO Guidelines`
          : `${statutoryRule.citation} / RA 10754 (PDAO Guidelines)`
      : statutoryRule.citation === "RA 9994 / RA 10754"
        ? "RA 9994 (Expanded Senior Citizens Act) & OSCA Guidelines"
        : statutoryRule.citation;

  const normalizedCatalog = (options.referencePackages ?? []).map(
    ensureCatalogPackage
  );
  const catalog = selectActivePackagesForDate(normalizedCatalog, serviceDate);

  const flags: AuditFlag[] = [];

  if (catalog.length === 0) {
    flags.push({
      type: "compliance_note",
      severity: "low",
      title: "PhilHealth package catalog unavailable",
      description:
        "No PhilHealth case-rate packages were loaded, so case-rate matching and unbundling checks were skipped. Only Senior/PWD checks were applied.",
      potential_savings: 0,
    });
  }

  // 1. Identify active PhilHealth case rate packages
  const matchedPackages = matchPackages(extracted, catalog);

  for (const pkg of matchedPackages) {
    if (pkg.aliases.length === 0) {
      flags.push({
        type: "compliance_note",
        severity: "low",
        title: `No matching terms for ${pkg.keyword} (${pkg.code})`,
        description: `Package ${pkg.code} has no item aliases in the catalog, so bundled-supply checks were skipped for it.`,
        potential_savings: 0,
      });
    }
  }

  let disputedOverchargeTotal = 0;
  let estimatedSeniorSavings = 0;
  let totalExpectedStatutoryRelief = 0;
  let hasLineLevelSequenceFlag = false;

  // Normalize line item categories up front so cost centers like "Emergency Room"
  // or "Operating Room" are never stranded in "Miscellaneous" on legacy saved bills.
  // Also normalize inline physician/hospital courtesy discounts defensively so callers
  // bypassing `sanitizeExtractedBill` keep the printed net line amount (e.g. ₱110,000)
  // and printed SOA total payables (e.g. ₱350,000) as headline `gross_total`, while
  // recording `original_gross_amount` / `pre_discount_gross_total` only as secondary
  // metadata and never subtracting the courtesy discount a second time.
  let defensiveCourtesySum = 0;
  let alreadyNetCourtesySum = 0;
  const filteredRawLineItems = extracted.line_items.filter((rawItem) => {
    const desc = String(rawItem?.description || "").trim();
    if (isNonChargeableSoaRow(desc)) return false;
    if (
      isZeroAmountHeaderOrDiagnosisRow(
        desc,
        rawItem,
        extracted.primary_diagnosis,
        extracted.diagnosis_or_procedure
      )
    ) {
      return false;
    }
    return true;
  });
  const normalizedLineItems = filteredRawLineItems.map((rawItem) => {
    const item = {
      ...rawItem,
      category: resolveBillingCategory(rawItem.description, rawItem.category),
    };
    let courtesy = Math.max(0, round2(item.courtesy_discount || 0));
    let originalGross =
      typeof item.original_gross_amount === "number" &&
      Number.isFinite(item.original_gross_amount) &&
      item.original_gross_amount > 0
        ? round2(item.original_gross_amount)
        : undefined;
    let discountApplied = Math.max(0, round2(item.discount_applied || 0));
    let totalAmount = item.total_amount;
    let unitPrice = item.unit_price;
    let balance = item.balance;
    let alreadyNetDiscount = Boolean(item.already_net_discount);

    const netReference =
      balance !== undefined && balance > 0 && balance < totalAmount
        ? balance
        : totalAmount;
    const parsedCourtesy = parseInlineCourtesyDiscount(
      item.description,
      netReference
    );
    if (parsedCourtesy.isCourtesy) {
      if (
        parsedCourtesy.originalGross !== undefined &&
        parsedCourtesy.courtesyDiscount !== undefined
      ) {
        courtesy = Math.max(courtesy, parsedCourtesy.courtesyDiscount);
        originalGross = parsedCourtesy.originalGross;
        alreadyNetDiscount = true;
        const expectedNet = round2(parsedCourtesy.originalGross - courtesy);
        if (
          Math.abs(totalAmount - parsedCourtesy.originalGross) <= 1 &&
          (balance === undefined || Math.abs(balance - expectedNet) <= 1)
        ) {
          totalAmount = expectedNet;
          unitPrice =
            item.quantity > 0 ? round2(totalAmount / item.quantity) : totalAmount;
          balance = expectedNet;
        } else if (Math.abs(totalAmount - expectedNet) <= 1) {
          balance =
            balance !== undefined ? Math.min(balance, totalAmount) : totalAmount;
          unitPrice =
            item.quantity > 0 ? round2(totalAmount / item.quantity) : totalAmount;
        }
        if (
          discountApplied > 0 &&
          (Math.abs(discountApplied - courtesy) <= 1 || !isSeniorOrPwd)
        ) {
          discountApplied = 0;
        }
      } else if (!isSeniorOrPwd && discountApplied > 0) {
        courtesy = Math.max(courtesy, discountApplied);
        discountApplied = 0;
        if (balance !== undefined && Math.abs(balance - totalAmount) <= 1) {
          alreadyNetDiscount = true;
        }
      }
    }

    if (courtesy > 0) {
      defensiveCourtesySum = round2(defensiveCourtesySum + courtesy);
      if (alreadyNetDiscount) {
        alreadyNetCourtesySum = round2(alreadyNetCourtesySum + courtesy);
      }
    }

    return {
      ...item,
      unit_price: unitPrice,
      total_amount: totalAmount,
      discount_applied: discountApplied,
      ...(originalGross !== undefined && originalGross > totalAmount
        ? { original_gross_amount: originalGross }
        : {}),
      ...(courtesy > 0 ? { courtesy_discount: courtesy } : {}),
      ...(alreadyNetDiscount ? { already_net_discount: true } : {}),
      ...(balance !== undefined ? { balance } : {}),
    };
  });

  const computedItemsGross = round2(
    normalizedLineItems.reduce((sum, i) => sum + i.total_amount, 0)
  );
  const nonStatutoryDiscountTotal = round2(
    Math.max(extracted.non_statutory_discount_total ?? 0, defensiveCourtesySum)
  );
  const unappliedNonStatutoryDiscount = Math.max(
    0,
    round2(nonStatutoryDiscountTotal - alreadyNetCourtesySum)
  );
  const rawGrossInput = round2(extracted.gross_total || 0);
  // Keep `grossTotal` equal to the printed SOA payable/gross (e.g. ₱350,000) when inline
  // courtesy discounts are already net on line items (normalizing legacy ₱410,000 inputs back to ₱350,000).
  const grossTotal =
    alreadyNetCourtesySum > 0 &&
    rawGrossInput > 0 &&
    Math.abs(rawGrossInput - computedItemsGross - alreadyNetCourtesySum) <= 1
      ? computedItemsGross
      : round2(rawGrossInput || computedItemsGross);
  const preDiscountGrossTotal =
    alreadyNetCourtesySum > 0
      ? round2(grossTotal + alreadyNetCourtesySum)
      : typeof extracted.pre_discount_gross_total === "number" &&
          extracted.pre_discount_gross_total > grossTotal
        ? round2(extracted.pre_discount_gross_total)
        : undefined;
  const actualOutOfPocket = Math.max(
    0,
    round2(
      Number.isFinite(extracted.net_balance_due) ? extracted.net_balance_due : 0
    )
  );
  const explicitCashPayments = round2(
    extracted.cash_or_hmo_payments_total ?? 0
  );
  const philhealthDeductedTotal = round2(extracted.philhealth_total || 0);
  const rawHeaderDiscountCredit = round2(
    extracted.senior_pwd_discount_total || 0
  );
  const isMisclassifiedCourtesyHeaderCredit =
    !isSeniorOrPwd &&
    nonStatutoryDiscountTotal > 0 &&
    Math.abs(rawHeaderDiscountCredit - nonStatutoryDiscountTotal) <= 1;
  // Never treat a non-statutory courtesy discount as a statutory Senior/PWD header credit
  const headerDiscountCredit = isSeniorOrPwd ? rawHeaderDiscountCredit : 0;
  // If a real discount credit was printed on the SOA (e.g. ₱7,985.71) while privilege was
  // manually toggled to "regular", still account for it in `computedNetBalance` so the legacy
  // ten-peso cash payment heuristic never misclassifies it as a fake cash payment (+₱4.29 error).
  const printedDiscountExcludedFromStatutory =
    !isSeniorOrPwd && !isMisclassifiedCourtesyHeaderCredit
      ? rawHeaderDiscountCredit
      : 0;

  // When a bill already has ₱0.00 balance due and ₱0.00 cash/HMO paid (e.g., already
  // NBB zero-balance or 100% PhilHealth/charity covered), treat as settled/covered.
  const isAlreadyZeroBalanceBill =
    grossTotal > 0 && actualOutOfPocket <= 0 && explicitCashPayments <= 0;

  // Inpatient vs. outpatient VAT treatment under NIRC Sec. 109(G) & BIR RR 16-2005 / RMC 71-2022:
  // Inpatient hospital pharmacy & CSR supplies are VAT-exempt hospital services (straight 20%),
  // unless the SOA itself proves 12% VAT was billed and stripped (per-line discount > 20% or
  // header statutory credit exceeding straight 20% across all eligible lines).
  const isInpatientConfinement = isInpatientConfinementBill(
    extracted,
    normalizedLineItems,
    eligibilitySnapshot
  );
  const hasNonExemptGoodsLine = normalizedLineItems.some(
    (item) =>
      (item.category === "Drugs/Medicines" ||
        item.category === "Medical Supplies") &&
      !(
        Boolean(item.is_vat_exempt) ||
        detectVatExemptFromDescription(item.description)
      )
  );
  const straightDiscountAcrossEligible = round2(
    normalizedLineItems.reduce((sum, item) => {
      const eligible =
        statutoryRule.eligible_categories.includes(item.category) ||
        (statutoryRule.eligible_categories.includes("Room & Board") &&
          FACILITY_SERVICE_CATEGORIES.has(item.category));
      return eligible
        ? sum + round2(item.total_amount * statutoryRule.discount_rate)
        : sum;
    }, 0)
  );
  const vatInclusiveGoodsTotal = round2(
    normalizedLineItems.reduce((sum, item) => {
      const eligible =
        statutoryRule.eligible_categories.includes(item.category) ||
        (statutoryRule.eligible_categories.includes("Room & Board") &&
          FACILITY_SERVICE_CATEGORIES.has(item.category));
      if (!eligible) return sum;
      const alreadyExempt =
        Boolean(item.is_vat_exempt) ||
        detectVatExemptFromDescription(item.description);
      const treatment = vatTreatmentFor(item.category, alreadyExempt);
      return (
        sum +
        computeStatutoryRelief(
          item.total_amount,
          treatment,
          statutoryRule.vat_divisor,
          statutoryRule.discount_rate
        )
      );
    }, 0)
  );
  // Only treat inpatient goods as VAT-inclusive if the SOA's own statutory credit
  // actually matches the full VAT-inclusive relief ceiling (never inflate inpatient
  // entitlement above NIRC Sec. 109(G) straight 20% to manufacture a phantom gap
  // when the hospital already credited >= straight 20%).
  const soaHeaderShowsVatStripped =
    isSeniorOrPwd &&
    isInpatientConfinement &&
    hasNonExemptGoodsLine &&
    headerDiscountCredit > straightDiscountAcrossEligible + 1 &&
    headerDiscountCredit >= vatInclusiveGoodsTotal - 1;

  // Track lines flagged solely for per-line missing_statutory_discount so stale flags
  // can be cleanly suppressed when a summary-level SOA discount credit already covers them.
  const missingStatutoryItemIds = new Set<string>();
  const baseFlagReasonByItemId = new Map<string, string | undefined>();

  // 2. Audit every line item
  const auditedItems: AuditedLineItem[] = normalizedLineItems.map((item) => {
    const manualStatus = options.manualStatusOverrides?.[item.id];
    if (manualStatus === "covered" || manualStatus === "out_of_pocket") {
      return {
        ...item,
        status: manualStatus,
        is_manual_override: true,
        flag_reason:
          "Tier set manually; automatic checks skipped for this item.",
      };
    }

    let status: AuditedLineItem["status"] = "out_of_pocket";
    let flagReason: string | undefined;
    let matchedPkgCode: string | undefined;
    let matchedPkgName: string | undefined;
    let isUnbundled = false;
    let isItemizedVerification = false;
    let statutoryEligible = false;
    let suggestedDeduction: number | undefined;
    let requestedAdjustment: number | undefined;
    let vatTreatment: AuditedLineItem["vat_treatment"];
    let expectedStatutoryRelief: number | undefined;

    // Check A: Fully covered or zero remaining balance
    const unappliedCourtesyOnLine = item.already_net_discount
      ? 0
      : item.courtesy_discount || 0;
    const itemBalance =
      item.balance ??
      Math.max(
        0,
        item.total_amount -
          (item.philhealth_deducted || 0) -
          (item.discount_applied || 0) -
          unappliedCourtesyOnLine
      );
    if (
      isAlreadyZeroBalanceBill ||
      itemBalance <= 0 ||
      (item.philhealth_deducted &&
        item.philhealth_deducted >= item.total_amount)
    ) {
      return { ...item, status: "covered" };
    }

    // Check B: Facility- & Room-Aware Anti-Unbundling (PhilHealth Circular No. 2017-0017 / NBB)
    const isLumpSumDept = isLumpSumDepartmentCharge(item.description);
    const isPrivateFacilityBundle = isPrivateFacilityBundleSummary(
      item.description
    );
    if (!NEVER_UNBUNDLED.has(item.category) && itemBalance > 0) {
      if (isNbbEligible && (isLumpSumDept || isPrivateFacilityBundle)) {
        // Path A (Government NBB): Full anti-unbundling write-off for covered package departments
        status = "review_worthy";
        isUnbundled = true;
        matchedPkgCode = matchedPackages[0]?.code;
        matchedPkgName = matchedPackages[0]?.keyword;
        flagReason = `Government NBB Zero Co-Payment write-off: "${item.description}" (${formatPHP(itemBalance)}) is covered under PhilHealth No Balance Billing (PC 2017-0017 / PC 2016-0020) and must not be billed out-of-pocket.`;
        suggestedDeduction = itemBalance;
        requestedAdjustment = -itemBalance;
        disputedOverchargeTotal = round2(disputedOverchargeTotal + itemBalance);

        flags.push({
          type: "unbundled_charge",
          severity: "high",
          title: `NBB Covered Charge Write-Off: ${item.description}`,
          description: flagReason,
          potential_savings: itemBalance,
          item_id: item.id,
        });
      } else if (!isNbbEligible && matchedPackages.length > 0 && isLumpSumDept) {
        // Path B (Private Hospital / Non-NBB): Do NOT zero out lump-sum supplies/labs/pharmacy.
        // Classify as "itemized_verification" with ₱0.00 automatic adjustment.
        status = "itemized_verification";
        isItemizedVerification = true;
        matchedPkgCode = matchedPackages[0]?.code;
        matchedPkgName = matchedPackages[0]?.keyword;
        const pkgLabel = matchedPackages[0]
          ? `${matchedPackages[0].code} (${matchedPackages[0].keyword})`
          : "the matched PhilHealth Case Rate";
        flagReason = `Lump-sum charge of ${formatPHP(itemBalance)} includes items or services typically bundled under PhilHealth Case Rate ${pkgLabel}. Because this is a non-NBB/private admission, we request an itemized charge slip breakdown to verify against duplicate or unadministered items.`;
        suggestedDeduction = 0;
        requestedAdjustment = 0;
      } else if (!isNbbEligible && isPrivateFacilityBundle) {
        // Path C (Private Hospital / Non-NBB described facility regimen, e.g. "IV Fluids & Medications (Ceftriaxone, Paracetamol)"
        // or "Laboratory & Blood Culture Workup"): valid facility charge covered through the fixed PhilHealth
        // Case Rate deduction rather than an unbundled single-item write-off. Keep as out_of_pocket with ₱0 dispute.
      } else {
        for (const pkg of matchedPackages) {
          const alias = findMatchingAlias(item.description, pkg.aliases);
          if (!alias) continue;

          status = "review_worthy";
          isUnbundled = true;
          matchedPkgCode = pkg.code;
          matchedPkgName = pkg.keyword;
          flagReason = `Hospital charged ${formatPHP(itemBalance)} out-of-pocket for "${item.description}", which is a mandatory inclusive item under PhilHealth Case Rate ${pkg.code} (${pkg.keyword}).`;
          suggestedDeduction = itemBalance;
          requestedAdjustment = -itemBalance;
          disputedOverchargeTotal = round2(
            disputedOverchargeTotal + itemBalance
          );

          flags.push({
            type: "unbundled_charge",
            severity: "high",
            title: `Potential Unbundled Charge: ${item.description}`,
            description: flagReason,
            potential_savings: itemBalance,
            item_id: item.id,
          });
          break;
        }
      }
    }

    // Check C: Two-Tier Statutory Senior Citizen / PWD Discount & Mandatory Sequence
    // Under RA 9994 / RA 10754, NIRC Sec. 109(G) (TRAIN Law / RA 10963), BIR RR 16-2005
    // Sec. 4.109-1(B)(1)(g), BIR RR 7-2010, and BIR RMC 71-2022:
    //   - Hospital & medical services (Room & Board / ER, Operating Room,
    //     Laboratory/Diagnostics, Professional Fees) are ALWAYS VAT-exempt -> straight 20%.
    //   - Inpatient hospital-dispensed Drugs/Medicines & Medical Supplies rendered as part
    //     of hospital confinement are VAT-exempt hospital services -> straight 20%, EXCEPT
    //     when the SOA itself shows 12% VAT was billed & stripped (`hospitalBundledVatInDiscount`
    //     or `soaHeaderShowsVatStripped`).
    //   - Outpatient / ER / retail Drugs/Medicines & Medical Supplies carry 12% VAT ->
    //     strip 12% VAT first (`Billed / 1.12`) then apply 20% discount, UNLESS the specific
    //     item is already VAT-exempt (`item.is_vat_exempt` or `detectVatExemptFromDescription`).
    const isCategoryEligible =
      statutoryRule.eligible_categories.includes(item.category) ||
      (statutoryRule.eligible_categories.includes("Room & Board") &&
        FACILITY_SERVICE_CATEGORIES.has(item.category));

    if (!isUnbundled && isSeniorOrPwd && isCategoryEligible) {
      statutoryEligible = true;
      const currentDiscount = item.discount_applied || 0;
      const philhealthOnItem = item.philhealth_deducted || 0;
      const alreadyVatExemptGoods =
        Boolean(item.is_vat_exempt) ||
        detectVatExemptFromDescription(item.description);

      // If the hospital already applied a discount between straight 20% and the
      // VAT-inclusive 28.57% statutory relief ceiling (meaning the hospital priced
      // the line VAT-inclusive and bundled 12% VAT + partial/full 20% discount into
      // `discount_applied`), evaluate VAT-inclusively. NEVER trigger on Professional
      // Fees (physician fees are inherently VAT-exempt under NIRC Sec. 109(G)) or
      // on large non-statutory courtesy discounts exceeding the VAT+20% ceiling.
      const vatInclusiveReliefCeiling = computeStatutoryRelief(
        item.total_amount,
        "vat_inclusive_goods",
        statutoryRule.vat_divisor,
        statutoryRule.discount_rate
      );
      const hospitalBundledVatInDiscount =
        item.category !== "Professional Fees" &&
        !alreadyVatExemptGoods &&
        currentDiscount > item.total_amount * statutoryRule.discount_rate + 1 &&
        currentDiscount <= vatInclusiveReliefCeiling + 1;

      const treatGoodsAsVatExempt =
        alreadyVatExemptGoods ||
        (isInpatientConfinement && !soaHeaderShowsVatStripped);

      vatTreatment = hospitalBundledVatInDiscount
        ? "vat_inclusive_goods"
        : vatTreatmentFor(item.category, treatGoodsAsVatExempt);

      const fullStatutoryRelief = computeStatutoryRelief(
        item.total_amount,
        vatTreatment,
        statutoryRule.vat_divisor,
        statutoryRule.discount_rate
      );

      // Statutory relief cannot exceed the remaining charge after PhilHealth
      const maxPossibleRelief = round2(
        Math.min(
          fullStatutoryRelief,
          Math.max(0, item.total_amount - philhealthOnItem)
        )
      );
      expectedStatutoryRelief = maxPossibleRelief;
      totalExpectedStatutoryRelief = round2(
        totalExpectedStatutoryRelief + maxPossibleRelief
      );
      const discountPct = Math.round(statutoryRule.discount_rate * 100);

      // Detect Reversed Deduction Sequence ("PhilHealth First" violation):
      // Hospital applied a discount (> 0) AND deducted PhilHealth (> 0), and the applied
      // discount matches computing the statutory discount AFTER subtracting PhilHealth.
      const reversedCandidate1 =
        vatTreatment === "vat_inclusive_goods"
          ? round2(
              item.total_amount -
                item.total_amount / statutoryRule.vat_divisor +
                Math.max(
                  0,
                  item.total_amount / statutoryRule.vat_divisor -
                    philhealthOnItem
                ) *
                  statutoryRule.discount_rate
            )
          : round2(
              Math.max(0, item.total_amount - philhealthOnItem) *
                statutoryRule.discount_rate
            );
      const reversedCandidate2 =
        vatTreatment === "vat_inclusive_goods"
          ? computeStatutoryRelief(
              Math.max(0, item.total_amount - philhealthOnItem),
              "vat_inclusive_goods",
              statutoryRule.vat_divisor,
              statutoryRule.discount_rate
            )
          : undefined;
      const lineSeqTol = Math.max(5, round2(maxPossibleRelief * 0.05));
      const matchesLineReversedOrder =
        philhealthOnItem > 0 &&
        currentDiscount > 0 &&
        currentDiscount < maxPossibleRelief - 1 &&
        (Math.abs(currentDiscount - reversedCandidate1) <= lineSeqTol ||
          (reversedCandidate2 !== undefined &&
            Math.abs(currentDiscount - reversedCandidate2) <= lineSeqTol));

      if (matchesLineReversedOrder) {
        if (!isItemizedVerification) {
          status = "review_worthy";
        }
        hasLineLevelSequenceFlag = true;
        const sequenceOvercharge = round2(
          Math.max(0, maxPossibleRelief - currentDiscount)
        );
        suggestedDeduction = round2(
          (suggestedDeduction || 0) + sequenceOvercharge
        );
        requestedAdjustment = -suggestedDeduction;
        estimatedSeniorSavings = round2(
          estimatedSeniorSavings + sequenceOvercharge
        );

        const sequenceReason = `Hospital deducted PhilHealth (${formatPHP(philhealthOnItem)}) BEFORE computing the ${discountPct}% ${privilegeLabel} discount on "${item.description}", unlawfully reducing your statutory relief by ${formatPHP(sequenceOvercharge)}. Under PhilHealth Advisory No. 2023-0036, PhilHealth Circular 0056-2012, and ${effectiveCitation}, the 12% VAT exemption and ${discountPct}% discount must be deducted from gross charges FIRST, and PhilHealth deducted LAST.`;
        flagReason = flagReason
          ? `${flagReason} ${sequenceReason}`
          : sequenceReason;

        flags.push({
          type: "wrong_deduction_sequence",
          severity: "high",
          title: `Wrong Deduction Sequence: ${item.description}`,
          description: `${sequenceReason} If the billing office refuses to recompute before discharge, report to your LGU ${escalationAgency} or PhilHealth Callback Channel (0917-898-7442).`,
          potential_savings: sequenceOvercharge,
          item_id: item.id,
        });
      } else if (
        currentDiscount <
          maxPossibleRelief * statutoryRule.incomplete_threshold &&
        maxPossibleRelief - currentDiscount > 1
      ) {
        baseFlagReasonByItemId.set(item.id, flagReason);
        missingStatutoryItemIds.add(item.id);
        if (!isItemizedVerification) {
          status = "review_worthy";
        }
        const missedRelief = round2(
          Math.max(0, maxPossibleRelief - currentDiscount)
        );
        suggestedDeduction = round2((suggestedDeduction || 0) + missedRelief);
        requestedAdjustment = -suggestedDeduction;
        estimatedSeniorSavings = round2(estimatedSeniorSavings + missedRelief);
        const vatNote =
          vatTreatment === "vat_inclusive_goods"
            ? "+ 12% VAT exemption"
            : item.category === "Drugs/Medicines" ||
                item.category === "Medical Supplies"
              ? alreadyVatExemptGoods
                ? "(VAT-exempt item)"
                : "(VAT-exempt inpatient hospital goods under NIRC Sec. 109(G))"
              : "(VAT-exempt hospital/medical service under NIRC Sec. 109(G))";
        flagReason = flagReason
          ? `${flagReason} Also missing ${privilegeLabel} ${discountPct}% discount ${vatNote} (potential relief: ${formatPHP(missedRelief)}).`
          : `Missing ${privilegeLabel} ${discountPct}% discount ${vatNote} per ${effectiveCitation} (potential relief: ${formatPHP(missedRelief)}).`;

        flags.push({
          type: "missing_statutory_discount",
          severity: "medium",
          title: `Missing ${privilegeLabel} Relief: ${item.description}`,
          description: `Eligible for ${effectiveCitation} statutory discount (deducted prior to PhilHealth per Advisory 2023-0036; escalate unresolved violations to LGU ${escalationAgency}). Expected savings: ${formatPHP(missedRelief)}.`,
          potential_savings: missedRelief,
          item_id: item.id,
        });
      }
    }

    let isManual = false;
    if (manualStatus === "review_worthy" && status !== "review_worthy") {
      status = "review_worthy";
      isManual = true;
      flagReason = flagReason ?? "Manually flagged for review.";
    }

    // Annotate already-net inline courtesy discounts cleanly (e.g. "Original PF ₱170,000.00 less ₱60,000.00 courtesy discount")
    if (
      !flagReason &&
      item.already_net_discount &&
      item.courtesy_discount &&
      item.courtesy_discount > 0 &&
      item.original_gross_amount &&
      item.original_gross_amount > item.total_amount
    ) {
      const label = item.category === "Professional Fees" ? "PF" : "charge";
      flagReason = `Original ${label} ${formatPHP(item.original_gross_amount)} less ${formatPHP(item.courtesy_discount)} courtesy discount (already reflected in ${formatPHP(item.total_amount)} net line amount).`;
    }

    return {
      ...item,
      status,
      flag_reason: flagReason,
      matched_package_code: matchedPkgCode,
      matched_package_name: matchedPkgName,
      is_unbundled_overcharge: isUnbundled,
      statutory_discount_eligible: statutoryEligible,
      suggested_deduction: suggestedDeduction,
      ...(requestedAdjustment !== undefined
        ? { requested_adjustment: requestedAdjustment }
        : {}),
      ...(vatTreatment ? { vat_treatment: vatTreatment } : {}),
      ...(expectedStatutoryRelief !== undefined
        ? { expected_statutory_relief: expectedStatutoryRelief }
        : {}),
      ...(isManual ? { is_manual_override: true } : {}),
    };
  });

  // 2a. Partial Credit Reconciliation (Prevent Double-Counting Existing SOA Credits):
  //     Reconcile `totalExpectedStatutoryRelief` against credits already granted in the
  //     SOA PAYMENT/CN column (`senior_pwd_discount_total`) and per-line `discount_applied`.
  //     When both `headerDiscountCredit` and `lineDiscountSum` are positive, verify against
  //     `grossTotal - discount - philhealth - payments ≈ net_balance_due` so a statement-wide
  //     header total encompassing per-line discounts is never blindly double-counted.
  const lineDiscountSum = isSeniorOrPwd
    ? round2(
        normalizedLineItems.reduce(
          (sum, i) => sum + (i.discount_applied || 0),
          0
        )
      )
    : 0;
  let totalAlreadyCreditedDiscount: number;
  if (lineDiscountSum > 0 && headerDiscountCredit > 0) {
    if (Math.abs(headerDiscountCredit - lineDiscountSum) <= 1) {
      totalAlreadyCreditedDiscount = Math.max(
        headerDiscountCredit,
        lineDiscountSum
      );
    } else {
      const netBeforeDiscount = round2(
        grossTotal -
          unappliedNonStatutoryDiscount -
          philhealthDeductedTotal -
          explicitCashPayments
      );
      const headerErr = Math.abs(
        actualOutOfPocket -
          Math.max(0, round2(netBeforeDiscount - headerDiscountCredit))
      );
      const lineErr = Math.abs(
        actualOutOfPocket -
          Math.max(0, round2(netBeforeDiscount - lineDiscountSum))
      );
      const sumCandidate = round2(headerDiscountCredit + lineDiscountSum);
      const sumErr = Math.abs(
        actualOutOfPocket -
          Math.max(0, round2(netBeforeDiscount - sumCandidate))
      );

      if (sumErr <= 5 && sumErr < headerErr - 1 && sumErr < lineErr - 1) {
        totalAlreadyCreditedDiscount = sumCandidate;
      } else if (headerErr <= lineErr + 1) {
        totalAlreadyCreditedDiscount = headerDiscountCredit;
      } else if (lineErr <= 5) {
        totalAlreadyCreditedDiscount = lineDiscountSum;
      } else {
        totalAlreadyCreditedDiscount = Math.max(
          headerDiscountCredit,
          lineDiscountSum
        );
      }
    }
  } else {
    totalAlreadyCreditedDiscount = round2(
      headerDiscountCredit + lineDiscountSum
    );
  }

  const unallocatedHeaderCredit = Math.max(
    0,
    round2(totalAlreadyCreditedDiscount - lineDiscountSum)
  );

  // 2a-ii. Arithmetic & Rounding Discrepancy Check on the Hospital's Stated Balance
  //        (Computed prior to Section 2b so `effectiveCashPayments` is included in `legalNetPayable`.)
  const balanceBeforePayments = round2(
    grossTotal -
      unappliedNonStatutoryDiscount -
      totalAlreadyCreditedDiscount -
      printedDiscountExcludedFromStatutory -
      philhealthDeductedTotal
  );

  // Support both explicit `cash_or_hmo_payments_total` and legacy saved OCR records
  // where a whole-peso cash/deposit payment (e.g. ₱4,960.00) was subtracted in `net_balance_due`.
  let effectiveCashPayments = explicitCashPayments;
  if (
    effectiveCashPayments === 0 &&
    actualOutOfPocket > 0 &&
    balanceBeforePayments - actualOutOfPocket > 10
  ) {
    const rawGap = balanceBeforePayments - actualOutOfPocket;
    const roundedTenPesoPayment = Math.round(rawGap / 10) * 10;
    const residual = round2(
      actualOutOfPocket - (balanceBeforePayments - roundedTenPesoPayment)
    );
    if (
      roundedTenPesoPayment > 0 &&
      Math.abs(residual) > 0.005 &&
      Math.abs(residual) <= 5
    ) {
      effectiveCashPayments = roundedTenPesoPayment;
    }
  }

  const computedNetBalance = round2(
    grossTotal -
      unappliedNonStatutoryDiscount -
      totalAlreadyCreditedDiscount -
      printedDiscountExcludedFromStatutory -
      effectiveCashPayments -
      philhealthDeductedTotal
  );

  let arithmeticDiscrepancy = 0;
  if (
    actualOutOfPocket > 0 &&
    (effectiveCashPayments > 0 ||
      (Math.abs(actualOutOfPocket - computedNetBalance) > 0.005 &&
        Math.abs(actualOutOfPocket - computedNetBalance) <= 100))
  ) {
    const rawDiff = round2(actualOutOfPocket - computedNetBalance);
    if (Math.abs(rawDiff) > 0.005) {
      arithmeticDiscrepancy = rawDiff;
    }
  }

  if (arithmeticDiscrepancy > 0) {
    flags.push({
      type: "arithmetic_discrepancy",
      severity: "medium",
      title: `SOA Arithmetic / Rounding Discrepancy (+${formatPHP(arithmeticDiscrepancy)})`,
      description: `Hospital's stated balance due (${formatPHP(actualOutOfPocket)}) exceeds the computed net balance (${formatPHP(grossTotal)} gross − ${formatPHP(totalAlreadyCreditedDiscount)} statutory discount credit${effectiveCashPayments > 0 ? ` − ${formatPHP(effectiveCashPayments)} payment` : ""}${philhealthDeductedTotal > 0 ? ` − ${formatPHP(philhealthDeductedTotal)} PhilHealth` : ""} = ${formatPHP(computedNetBalance)}) by ${formatPHP(arithmeticDiscrepancy)}.`,
      potential_savings: arithmeticDiscrepancy,
    });
  }

  /**
   * Removes stale per-line `missing_statutory_discount` flags and resets stale
   * `review_worthy` statuses / `suggested_deduction` amounts on lines that were
   * only flagged because their per-line `discount_applied` column was 0 while the
   * summary-level SOA discount credit already covered them.
   */
  const suppressStaleMissingStatutoryFlags = (markFullyCredited: boolean) => {
    for (let i = flags.length - 1; i >= 0; i--) {
      if (flags[i].type === "missing_statutory_discount") {
        flags.splice(i, 1);
      }
    }
    for (const item of auditedItems) {
      if (!missingStatutoryItemIds.has(item.id)) continue;
      if (item.is_unbundled_overcharge || item.is_manual_override) continue;
      if (markFullyCredited && item.expected_statutory_relief !== undefined) {
        item.statutory_credit_applied = item.expected_statutory_relief;
      }
      if (item.status === "itemized_verification") {
        item.suggested_deduction = 0;
        item.requested_adjustment = 0;
        item.flag_reason = baseFlagReasonByItemId.get(item.id);
      } else if (item.status === "review_worthy") {
        item.status = "out_of_pocket";
        item.suggested_deduction = undefined;
        item.requested_adjustment = undefined;
        item.flag_reason = baseFlagReasonByItemId.get(item.id);
      }
    }
  };

  // Always reconcile statement-level statutory savings against `totalExpectedStatutoryRelief - totalAlreadyCreditedDiscount`
  // so the Negotiation Brief footer (`Total Entitled - Already Credited = Net Additional`) is
  // guaranteed internally consistent (including when credits sit on individual lines vs. footer).
  if (isSeniorOrPwd && totalAlreadyCreditedDiscount > 0) {
    if (!hasLineLevelSequenceFlag) {
      estimatedSeniorSavings = Math.max(
        0,
        round2(totalExpectedStatutoryRelief - totalAlreadyCreditedDiscount)
      );
    }

    if (!hasLineLevelSequenceFlag && estimatedSeniorSavings <= 0.5) {
      // Existing SOA statutory credits fully cover line-level statutory entitlement:
      // suppress stale per-line missing_statutory_discount flags and statuses.
      estimatedSeniorSavings = 0;
      suppressStaleMissingStatutoryFlags(true);
    } else if (unallocatedHeaderCredit > 0) {
      // Partial summary credit (e.g. CT-Scan ₱6,200 × 20% = ₱1,240.00 Senior Citizen Discount):
      // annotate any single line whose expected statutory relief matches the lump-sum SOA credit.
      for (const item of auditedItems) {
        if (
          item.statutory_discount_eligible &&
          item.expected_statutory_relief !== undefined &&
          Math.abs(item.expected_statutory_relief - unallocatedHeaderCredit) <=
            0.05
        ) {
          item.statutory_credit_applied = unallocatedHeaderCredit;
          if (item.flag_reason) {
            item.flag_reason = `${item.flag_reason} Note: SOA PAYMENT/CN column already credits ${formatPHP(unallocatedHeaderCredit)} (matching this item's 20% discount), which is netted out in the statement reconciliation below.`;
          }
          break;
        }
      }
    }
  }

  // 2b. Statement-Summary Level Reversed Deduction Sequence Check (PhilHealth Advisory 2023-0036):
  //     Fires ONLY when PhilHealth was genuinely subtracted BEFORE computing the 20% Senior/PWD
  //     discount (not merely due to missing discounts on some lines, unbundled charges, or SOA
  //     arithmetic discrepancy), includes `effectiveCashPayments` in `legalNetPayable`, and never
  //     double-counts with line-level `estimatedSeniorSavings` or `arithmeticDiscrepancy`.
  if (
    isSeniorOrPwd &&
    !isAlreadyZeroBalanceBill &&
    !hasLineLevelSequenceFlag &&
    philhealthDeductedTotal > 0 &&
    totalAlreadyCreditedDiscount > 0
  ) {
    let eligibleGrossSum = 0;
    let eligibleVatExemptBase = 0;
    let rawLegalVatAndDiscount = 0;

    if (normalizedLineItems.length > 0) {
      normalizedLineItems.forEach((item, idx) => {
        const audited = auditedItems[idx];
        if (
          audited?.is_unbundled_overcharge ||
          (audited?.is_manual_override &&
            (audited.status === "covered" || audited.status === "out_of_pocket"))
        ) {
          return;
        }
        const eligible =
          statutoryRule.eligible_categories.includes(item.category) ||
          (statutoryRule.eligible_categories.includes("Room & Board") &&
            FACILITY_SERVICE_CATEGORIES.has(item.category));
        if (!eligible) return;

        const alreadyVatExemptGoods =
          Boolean(item.is_vat_exempt) ||
          detectVatExemptFromDescription(item.description);
        const treatment =
          audited?.vat_treatment ??
          vatTreatmentFor(
            item.category,
            alreadyVatExemptGoods ||
              (isInpatientConfinement && !soaHeaderShowsVatStripped)
          );
        eligibleGrossSum = round2(eligibleGrossSum + item.total_amount);
        eligibleVatExemptBase = round2(
          eligibleVatExemptBase +
            (treatment === "vat_inclusive_goods"
              ? item.total_amount / statutoryRule.vat_divisor
              : item.total_amount)
        );
        rawLegalVatAndDiscount = round2(
          rawLegalVatAndDiscount +
            computeStatutoryRelief(
              item.total_amount,
              treatment,
              statutoryRule.vat_divisor,
              statutoryRule.discount_rate
            )
        );
      });
    } else {
      eligibleGrossSum = grossTotal;
      eligibleVatExemptBase = grossTotal;
      rawLegalVatAndDiscount = round2(grossTotal * statutoryRule.discount_rate);
    }

    const eligibleVatComponent = Math.max(
      0,
      round2(eligibleGrossSum - eligibleVatExemptBase)
    );
    const legalVatAndDiscount = round2(
      Math.min(
        rawLegalVatAndDiscount,
        Math.max(0, grossTotal - disputedOverchargeTotal - philhealthDeductedTotal)
      )
    );
    const legalNetPayable = Math.max(
      0,
      round2(
        grossTotal -
          disputedOverchargeTotal -
          legalVatAndDiscount -
          philhealthDeductedTotal -
          effectiveCashPayments
      )
    );
    const discountShortfall = round2(
      Math.max(0, legalVatAndDiscount - totalAlreadyCreditedDiscount)
    );

    const minSeqImpact = round2(
      Math.min(eligibleVatExemptBase, philhealthDeductedTotal) *
        statutoryRule.discount_rate
    );
    const revVatThenPh = round2(
      eligibleVatComponent +
        Math.max(0, eligibleVatExemptBase - philhealthDeductedTotal) *
          statutoryRule.discount_rate
    );
    const revBaseAfterPh = round2(
      Math.max(0, eligibleVatExemptBase - philhealthDeductedTotal) *
        statutoryRule.discount_rate
    );
    const revGrossAfterPh = round2(
      Math.max(0, eligibleGrossSum - philhealthDeductedTotal) *
        statutoryRule.discount_rate
    );
    const revPhThenVatAndDisc =
      eligibleVatComponent > 0
        ? computeStatutoryRelief(
            Math.max(0, eligibleGrossSum - philhealthDeductedTotal),
            "vat_inclusive_goods",
            statutoryRule.vat_divisor,
            statutoryRule.discount_rate
          )
        : revVatThenPh;

    const summarySeqTol = Math.max(5, round2(legalVatAndDiscount * 0.03));
    const straightGrossDiscount = round2(
      eligibleGrossSum * statutoryRule.discount_rate
    );
    const looksLikePureMissingVat =
      eligibleVatComponent > 0 &&
      Math.abs(totalAlreadyCreditedDiscount - straightGrossDiscount) <= 2 &&
      Math.abs(totalAlreadyCreditedDiscount - revVatThenPh) > 2 &&
      Math.abs(totalAlreadyCreditedDiscount - revBaseAfterPh) > 2;

    const matchesSummaryReversedOrder =
      discountShortfall > 1 &&
      minSeqImpact > 1 &&
      !looksLikePureMissingVat &&
      [revVatThenPh, revBaseAfterPh, revGrossAfterPh, revPhThenVatAndDisc].some(
        (candidate) =>
          Math.abs(totalAlreadyCreditedDiscount - candidate) <= summarySeqTol
      );

    if (matchesSummaryReversedOrder && actualOutOfPocket > legalNetPayable + 1) {
      // Bound by `discountShortfall` so SOA `arithmeticDiscrepancy` is never double-counted here.
      const summaryOvercharge = round2(
        Math.min(
          discountShortfall,
          Math.max(0, actualOutOfPocket - legalNetPayable)
        )
      );
      if (summaryOvercharge > 1) {
        if (normalizedLineItems.length === 0) {
          totalExpectedStatutoryRelief = legalVatAndDiscount;
        }
        const additionalSavings = round2(
          Math.max(0, summaryOvercharge - estimatedSeniorSavings)
        );
        estimatedSeniorSavings = round2(
          estimatedSeniorSavings + additionalSavings
        );

        // When the reversed-sequence overcharge explains the entire statutory gap left after
        // the summary SOA credit, suppress stale per-line missing_statutory_discount flags.
        if (
          unallocatedHeaderCredit > 0 &&
          Math.abs(estimatedSeniorSavings - summaryOvercharge) <= 1
        ) {
          suppressStaleMissingStatutoryFlags(false);
        }

        flags.unshift({
          type: "wrong_deduction_sequence",
          severity: "high",
          title: `Statutory Violation: PhilHealth Deducted Before ${privilegeLabel} Discount`,
          description: `Statement summary shows PhilHealth (${formatPHP(philhealthDeductedTotal)}) was subtracted prior to computing the ${Math.round(statutoryRule.discount_rate * 100)}% ${privilegeLabel} discount, inflating your net payable to ${formatPHP(actualOutOfPocket)} instead of ${formatPHP(legalNetPayable)} (overcharge of ${formatPHP(summaryOvercharge)}). Under PhilHealth Advisory No. 2023-0036, PhilHealth Circular 0056-2012, and ${effectiveCitation}, the 12% VAT exemption and 20% discount must be applied FIRST across HCI and Professional Fees before deducting PhilHealth. Report unresolved violations to ${escalationAgency} or PhilHealth Callback Channel (0917-898-7442).`,
          potential_savings: summaryOvercharge,
        });
      }
    }
  }

  // 3. Separate HCI Fee vs PF Share Cap Verification & Fair Out-of-Pocket Math
  // PhilHealth 2nd Case Rate rule: when more than one case rate applies to a
  // single confinement, the higher-value (primary) case rate is paid in full and
  // the second case rate at 50%. At most two case rates are claimable.
  const rankedPackages = [...matchedPackages].sort(
    (a, b) => b.total_rate - a.total_rate
  );
  const claimablePackages = rankedPackages.slice(0, 2);
  const caseRateShare = (idx: number) => (idx === 0 ? 1 : 0.5);
  const totalHciCap = round2(
    claimablePackages.reduce((sum, p, idx) => sum + p.hci_fee * caseRateShare(idx), 0)
  );
  const totalPfCap = round2(
    claimablePackages.reduce((sum, p, idx) => sum + p.prof_fee * caseRateShare(idx), 0)
  );
  const totalPhilHealthRate = round2(
    claimablePackages.reduce(
      (sum, p, idx) => sum + p.total_rate * caseRateShare(idx),
      0
    )
  );

  if (rankedPackages.length > 1) {
    const [primary, secondary] = rankedPackages;
    const excluded = rankedPackages.slice(2);
    flags.push({
      type: "compliance_note",
      severity: "low",
      title: "PhilHealth 2nd Case Rate Rule Applied",
      description: `Multiple case rates matched this confinement. Expected PhilHealth benefit uses 100% of the primary case rate ${primary.keyword} (${primary.code}, ${formatPHP(primary.total_rate)}) plus 50% of the second case rate ${secondary.keyword} (${secondary.code}, ${formatPHP(round2(secondary.total_rate * 0.5))} of ${formatPHP(secondary.total_rate)}), for a combined ${formatPHP(totalPhilHealthRate)} (HCI: ${formatPHP(totalHciCap)} | PF: ${formatPHP(totalPfCap)}).${excluded.length > 0 ? ` Only two case rates may be claimed per confinement, so ${excluded.map((p) => `${p.keyword} (${p.code})`).join(", ")} ${excluded.length === 1 ? "was" : "were"} excluded.` : ""}`,
      potential_savings: 0,
    });
  }

  const estimatedSplitPackages = claimablePackages.filter(
    (p) => p.is_estimated_split
  );
  if (estimatedSplitPackages.length > 0) {
    flags.push({
      type: "compliance_note",
      severity: "low",
      title: "Estimated 70/30 HCI/PF Split Used",
      description: `An explicit HCI vs. Professional Fee split was not listed for ${estimatedSplitPackages.map((p) => `${p.keyword} (${p.code})`).join(", ")}, so an estimated 70% HCI / 30% PF fallback split was used for facility vs. doctor cap checks. Verify the exact circular split with hospital billing.`,
      potential_savings: 0,
    });
  }

  // Surface a clear compliance note when an explicit historical admission/procedure date
  // predates the earliest matched circular's `effective_from` (e.g. 2020-10-20 vs PC-2024-0037).
  const parsedExplicitServiceDate = normalizeServiceDate(rawExplicitServiceDate);
  const predatedCircularPackages = parsedExplicitServiceDate
    ? claimablePackages.filter((pkg) => {
        const pkgFrom = normalizeServiceDate(pkg.effective_from);
        return Boolean(pkgFrom && parsedExplicitServiceDate < pkgFrom);
      })
    : [];
  if (predatedCircularPackages.length > 0 && parsedExplicitServiceDate) {
    const pkgNotes = predatedCircularPackages
      .map((p) => {
        const circ =
          p.circular_number ??
          (p.circular_id
            ? /^PC-/i.test(p.circular_id)
              ? p.circular_id.toUpperCase()
              : `PC-${p.circular_id}`
            : "current catalog circular");
        return `${p.keyword} (${p.code}, ${circ}, effective ${p.effective_from})`;
      })
      .join("; ");
    flags.push({
      type: "compliance_note",
      severity: "low",
      title: "Procedure Date Precedes Matched Circular Effective Date",
      description: `The bill's procedure/admission date (${parsedExplicitServiceDate}) predates the matched circular schedule for ${pkgNotes}. The displayed case rate uses the closest available catalog schedule as reference; verify the historical PhilHealth circular rate in effect on ${parsedExplicitServiceDate} with hospital billing / PhilHealth.`,
      potential_savings: 0,
    });
  }

  const lineLevelHciDeducted = round2(
    normalizedLineItems
      .filter((i) => i.category !== "Professional Fees")
      .reduce((sum, i) => sum + (i.philhealth_deducted || 0), 0)
  );
  const lineLevelPfDeducted = round2(
    normalizedLineItems
      .filter((i) => i.category === "Professional Fees")
      .reduce((sum, i) => sum + (i.philhealth_deducted || 0), 0)
  );
  const hasLineLevelSplit = lineLevelHciDeducted + lineLevelPfDeducted > 0;

  // Compute actual net billable HCI & PF charges (after unbundled write-offs, courtesy discounts,
  // and statutory relief) so PhilHealth shortfalls never exceed actual billable charges.
  const totalStatutoryOnBill = round2(
    totalAlreadyCreditedDiscount + estimatedSeniorSavings
  );
  const maxNetBillableAfterStatutory = Math.max(
    0,
    round2(
      grossTotal -
        unappliedNonStatutoryDiscount -
        disputedOverchargeTotal -
        totalStatutoryOnBill
    )
  );
  const maxClaimablePhilHealthAdditional = isAlreadyZeroBalanceBill
    ? 0
    : Math.max(
        0,
        round2(maxNetBillableAfterStatutory - philhealthDeductedTotal)
      );

  const hasHciLines = normalizedLineItems.some(
    (i) => i.category !== "Professional Fees"
  );
  const hasPfLines = normalizedLineItems.some(
    (i) => i.category === "Professional Fees"
  );

  const netLineChargeAfterStatutory = (idx: number): number => {
    const item = normalizedLineItems[idx];
    const audited = auditedItems[idx];
    if (audited?.is_unbundled_overcharge) return 0;
    const courtesyOnLine = item.already_net_discount
      ? 0
      : item.courtesy_discount || 0;
    const lineRelief = isSeniorOrPwd
      ? Math.max(
          audited?.expected_statutory_relief ?? 0,
          item.discount_applied || 0
        )
      : item.discount_applied || 0;
    return Math.max(0, round2(item.total_amount - courtesyOnLine - lineRelief));
  };

  const unitemizedGrossGap = Math.max(0, round2(grossTotal - computedItemsGross));
  const eligibleHciCharges = round2(
    normalizedLineItems.reduce(
      (sum, item, idx) =>
        item.category !== "Professional Fees"
          ? sum + netLineChargeAfterStatutory(idx)
          : sum,
      0
    ) + unitemizedGrossGap
  );
  const eligiblePfCharges = round2(
    normalizedLineItems.reduce(
      (sum, item, idx) =>
        item.category === "Professional Fees"
          ? sum + netLineChargeAfterStatutory(idx)
          : sum,
      0
    )
  );

  let effectiveHciCap = totalHciCap;
  let effectivePfCap = totalPfCap;
  let effectiveTotalCap = Math.min(
    totalPhilHealthRate,
    maxNetBillableAfterStatutory
  );

  if (hasLineLevelSplit || (hasHciLines && hasPfLines)) {
    effectiveHciCap = round2(Math.min(totalHciCap, eligibleHciCharges));
    effectivePfCap = round2(Math.min(totalPfCap, eligiblePfCharges));
    effectiveTotalCap = round2(
      Math.min(
        effectiveHciCap + effectivePfCap,
        maxNetBillableAfterStatutory
      )
    );
  }

  let caseRateShortfall = 0;

  if (matchedPackages.length > 0 && !isAlreadyZeroBalanceBill) {
    const pkgSummaryText = matchedPackages
      .map((p) => `${p.keyword} (${p.code})`)
      .join(", ");

    if (hasLineLevelSplit) {
      const rawHciShortfall = round2(
        Math.max(0, effectiveHciCap - lineLevelHciDeducted)
      );
      const rawPfShortfall = round2(
        Math.max(0, effectivePfCap - lineLevelPfDeducted)
      );
      const hasHciOverAllocation = lineLevelHciDeducted > effectiveHciCap + 1;
      const hasPfOverAllocation = lineLevelPfDeducted > effectivePfCap + 1;
      const totalBelowCapThreshold =
        philhealthDeductedTotal < effectiveTotalCap * 0.9;

      let remainingClaimablePool = round2(
        Math.min(
          Math.max(0, effectiveTotalCap - philhealthDeductedTotal),
          maxClaimablePhilHealthAdditional
        )
      );

      if (
        effectiveHciCap > 0 &&
        rawHciShortfall > 0 &&
        lineLevelHciDeducted < effectiveHciCap * 0.9 &&
        (totalBelowCapThreshold || hasPfOverAllocation)
      ) {
        const claimedHciShortfall = round2(
          Math.min(rawHciShortfall, remainingClaimablePool)
        );
        remainingClaimablePool = round2(
          Math.max(0, remainingClaimablePool - claimedHciShortfall)
        );
        caseRateShortfall = round2(caseRateShortfall + claimedHciShortfall);

        const misallocNote =
          hasPfOverAllocation && claimedHciShortfall < rawHciShortfall
            ? ` (Note: PhilHealth PF deduction exceeded its ${formatPHP(effectivePfCap)} PF cap; request proper HCI vs. PF bucket allocation on Claim Form 2.)`
            : "";

        flags.unshift({
          type: "excess_hci_charge",
          severity: "high",
          title: "Under-Deducted PhilHealth HCI Facility Fee",
          description: `Hospital deducted ${formatPHP(lineLevelHciDeducted)} for the Health Care Institution (HCI) portion, but the applicable case rate HCI cap for ${pkgSummaryText} is ${formatPHP(effectiveHciCap)}${effectiveHciCap < totalHciCap ? ` (capped at actual billable HCI charges vs. ${formatPHP(totalHciCap)} circular HCI ceiling)` : ""}.${misallocNote}`,
          potential_savings: claimedHciShortfall,
        });
      }

      if (
        effectivePfCap > 0 &&
        rawPfShortfall > 0 &&
        lineLevelPfDeducted < effectivePfCap * 0.9 &&
        (totalBelowCapThreshold || hasHciOverAllocation)
      ) {
        const claimedPfShortfall = round2(
          Math.min(rawPfShortfall, remainingClaimablePool)
        );
        remainingClaimablePool = round2(
          Math.max(0, remainingClaimablePool - claimedPfShortfall)
        );
        caseRateShortfall = round2(caseRateShortfall + claimedPfShortfall);

        const misallocNote =
          hasHciOverAllocation && claimedPfShortfall < rawPfShortfall
            ? ` (Note: PhilHealth HCI deduction of ${formatPHP(lineLevelHciDeducted)} exceeded its ${formatPHP(effectiveHciCap)} HCI cap; verify Claim Form 2 PF allocation so the doctor does not separately collect the ${formatPHP(rawPfShortfall)} PF share.)`
            : "";

        flags.unshift({
          type: "excess_hci_charge",
          severity: "high",
          title: "Under-Deducted PhilHealth Professional Fee (PF) Share",
          description: `Hospital deducted ${formatPHP(lineLevelPfDeducted)} for the Doctor's Professional Fee (PF) portion, but the applicable case rate PF cap for ${pkgSummaryText} is ${formatPHP(effectivePfCap)}${effectivePfCap < totalPfCap ? ` (capped at actual billable PF charges vs. ${formatPHP(totalPfCap)} circular PF ceiling)` : ""}.${misallocNote}`,
          potential_savings: claimedPfShortfall,
        });
      }
    } else if (
      effectiveTotalCap > 0 &&
      philhealthDeductedTotal < effectiveTotalCap * 0.9
    ) {
      caseRateShortfall = round2(
        Math.min(
          Math.max(0, effectiveTotalCap - philhealthDeductedTotal),
          maxClaimablePhilHealthAdditional
        )
      );
      if (caseRateShortfall > 0) {
        flags.unshift({
          type: "excess_hci_charge",
          severity: "high",
          title: "Under-Deducted PhilHealth Case Rate",
          description: `Deducted ${formatPHP(philhealthDeductedTotal)} vs. applicable PhilHealth Case Rate cap of ${formatPHP(effectiveTotalCap)} for ${pkgSummaryText} (HCI: ${formatPHP(effectiveHciCap)} | PF: ${formatPHP(effectivePfCap)}). Verify Claim Form 2 with billing.`,
          potential_savings: caseRateShortfall,
        });
      }
    }
  }

  // Ensure applied PhilHealth and statutory deductions on the statement are reflected
  // in the baseline balance before subtracting newly flagged overcharges, statutory
  // relief gaps, and HCI/PF case rate shortfalls. Never double-subtract an inline
  // already-net discount when `actualOutOfPocket` is already net of line discounts.
  const hasAlreadyNetLineDiscounts =
    normalizedLineItems.some((i) => Boolean(i.already_net_discount)) ||
    nonStatutoryDiscountTotal > 0;
  const effectiveHospitalDue =
    actualOutOfPocket >= grossTotal &&
    !hasAlreadyNetLineDiscounts &&
    (philhealthDeductedTotal > 0 || totalAlreadyCreditedDiscount > 0)
      ? Math.max(
          0,
          round2(
            grossTotal -
              philhealthDeductedTotal -
              totalAlreadyCreditedDiscount -
              effectiveCashPayments
          )
        )
      : actualOutOfPocket;

  const positiveArithmeticDiscrepancy = Math.max(0, arithmeticDiscrepancy);
  const preNbbDisputable = round2(
    disputedOverchargeTotal +
      estimatedSeniorSavings +
      caseRateShortfall +
      positiveArithmeticDiscrepancy
  );
  const balanceBeforeNbb = Math.max(
    0,
    round2(effectiveHospitalDue - preNbbDisputable)
  );

  // 4. No Balance Billing (NBB) / Zero Co-Payment & MDR Readiness Check
  //    Under PhilHealth Circular 2017-0017, Circular 2016-0020 & RA 11223 (UHC Act),
  //    NBB applies ONLY at government facilities for qualified members in Basic / Ward
  //    accommodation (or in a private room when no basic/ward bed was available at admission).
  //    Never triggers when remaining balance or stated out-of-pocket is already ₱0.00.
  let nbbSavings = 0;

  if (isNbbEligible && balanceBeforeNbb > 0 && actualOutOfPocket > 0) {
    nbbSavings = balanceBeforeNbb;
    const memberCategoryText =
      eligibilitySnapshot.contributor_type === "indirect_nbb"
        ? "Indirect / NBB-Sponsored Member (Indigent / Sponsored / Kasambahay / Senior RA 10645 / Solo Parent PC 2026-0015 / PWD PC 2026-0017)"
        : eligibilitySnapshot.contributor_type === "lifetime"
          ? "PhilHealth Lifetime Member"
          : privilegeLabel;

    const accommodationNote =
      eligibilitySnapshot.accommodation_type === "non_basic_private" &&
      noWardBedAvailable
        ? "a private room due to no basic/ward bed availability at admission"
        : "Basic / Ward accommodation";

    flags.unshift({
      type: "nbb_violation",
      severity: "high",
      title: "Potential No Balance Billing (NBB) / Zero Co-Payment Violation",
      description: `Patient qualifies as ${memberCategoryText} admitted in ${accommodationNote} at a government facility, where remaining covered charges (${formatPHP(nbbSavings)}) should carry Zero Co-Payment (₱0.00 out-of-pocket) under PhilHealth Circular 2017-0017, Circular 2016-0020, and Republic Act No. 11223 (Universal Health Care Act). Request NBB zero-balance billing compliance or Medical Social Service / Malasakit Center endorsement prior to discharge.`,
      potential_savings: nbbSavings,
    });
  } else if (
    !isNbbEligible &&
    (eligibilitySnapshot.contributor_type === "indirect_nbb" ||
      eligibilitySnapshot.contributor_type === "lifetime") &&
    eligibilitySnapshot.accommodation_type === "non_basic_private"
  ) {
    flags.push({
      type: "compliance_note",
      severity: "low",
      title: "Private Room Co-Payment Applies (NBB Waived by Upgrade)",
      description:
        "Under PhilHealth Circular 2016-0020 and RA 11223, voluntary admission in a non-basic / private room (or admission at a private hospital) waives No Balance Billing (Zero Co-Payment). Standard PhilHealth All-Case-Rates (ACR) deductions and mandatory Senior/PWD 20% discount + 12% VAT exemption still apply to your statement.",
      potential_savings: 0,
    });
  }

  if (!eligibilitySnapshot.has_mdr_or_pin) {
    flags.unshift({
      type: "compliance_note",
      severity: "medium",
      title: "Pre-Discharge Checklist: Present PhilHealth MDR / PIN Before Paying",
      description:
        "Patient has not yet presented a PhilHealth Member Data Record (MDR) or PhilHealth Identification Number (PIN) at billing. Retrieve your MDR/PIN online via the PhilHealth Member Portal (memberinquiry.philhealth.gov.ph) or the eGovPH Super App, or ask the hospital's PhilHealth CARES / Malasakit Center desk to verify your PIN before settlement so your Case Rate deduction is applied.",
      potential_savings: 0,
    });
  }

  // Safety invariant: never leave an auto-evaluated item in `review_worthy` with
  // ₱0.00 potential savings (only manual overrides or items with positive savings qualify).
  for (const item of auditedItems) {
    if (
      item.status === "review_worthy" &&
      !item.is_manual_override &&
      !(typeof item.suggested_deduction === "number" && item.suggested_deduction > 0)
    ) {
      item.status = "out_of_pocket";
      item.suggested_deduction = undefined;
      item.requested_adjustment = undefined;
      item.flag_reason = undefined;
    }
  }

  const totalDisputable = round2(preNbbDisputable + nbbSavings);
  const fairOutOfPocket = Math.max(
    0,
    round2(effectiveHospitalDue - totalDisputable)
  );

  const statutoryReconciliation: StatutoryReconciliation | undefined =
    isSeniorOrPwd
      ? {
          total_entitled: totalExpectedStatutoryRelief,
          already_credited: totalAlreadyCreditedDiscount,
          net_additional: estimatedSeniorSavings,
          cash_or_hmo_payments: effectiveCashPayments,
          philhealth_deducted: philhealthDeductedTotal,
          computed_gross: grossTotal,
          computed_balance: computedNetBalance,
          stated_balance: actualOutOfPocket,
          arithmetic_discrepancy: arithmeticDiscrepancy,
          reconciled_balance: fairOutOfPocket,
        }
      : undefined;

  // Generate Negotiation Brief Summary
  let negotiationBrief = `AUDIT REPORT SUMMARY for Statement #${extracted.statement_number || "N/A"}\n`;
  negotiationBrief += `Facility: ${extracted.hospital_name}\n`;
  negotiationBrief += `Total Billed: ${formatPHP(grossTotal)} | Current Due: ${formatPHP(actualOutOfPocket)}\n`;

  if (matchedPackages.length > 0) {
    negotiationBrief += `Identified Case Packages: ${matchedPackages.map((p) => `${p.keyword} (Case ${p.code} - ${formatPHP(p.total_rate)})`).join("; ")}\n`;
    if (rankedPackages.length > 1) {
      negotiationBrief += `PhilHealth 2nd Case Rate Rule: 100% of primary case rate ${rankedPackages[0].code} + 50% of second case rate ${rankedPackages[1].code} = ${formatPHP(totalPhilHealthRate)} expected benefit (maximum of two case rates per confinement).\n`;
    }
    if (predatedCircularPackages.length > 0 && parsedExplicitServiceDate) {
      negotiationBrief += `Historical Date Notice: Procedure/admission date (${parsedExplicitServiceDate}) predates the active ${predatedCircularPackages[0].circular_number ?? "catalog"} circular schedule (effective ${predatedCircularPackages[0].effective_from}); confirm historical circular rate with PhilHealth/billing.\n`;
    }
    negotiationBrief += `\n`;
  }

  if (disputedOverchargeTotal > 0) {
    negotiationBrief += `UNBUNDLED HOSPITAL CHARGES FLAGGED: ${formatPHP(disputedOverchargeTotal)}\n`;
    negotiationBrief += `Under PhilHealth All-Case-Rates, mandatory surgical/medical consumables are inclusive to the facility fee.\n\n`;
  }

  if (caseRateShortfall > 0) {
    negotiationBrief += `UNDER-DEDUCTED PHILHEALTH CASE RATE: ${formatPHP(caseRateShortfall)}\n`;
    negotiationBrief += `Hospital deducted ${formatPHP(philhealthDeductedTotal)} instead of the ${formatPHP(effectiveTotalCap)} applicable case rate allocation (HCI: ${formatPHP(effectiveHciCap)} | PF: ${formatPHP(effectivePfCap)}).\n\n`;
  }

  if (estimatedSeniorSavings > 0) {
    negotiationBrief += `STATUTORY ${privilegeLabel.toUpperCase()} RELIEF DISCREPANCY: ${formatPHP(estimatedSeniorSavings)}\n`;
    if (totalAlreadyCreditedDiscount > 0) {
      negotiationBrief += `Total Statutory Entitlement: ${formatPHP(totalExpectedStatutoryRelief)} | Less Already Credited on SOA: ${formatPHP(totalAlreadyCreditedDiscount)} | Net Additional Relief: ${formatPHP(estimatedSeniorSavings)}\n`;
    }
    negotiationBrief += `Applicable under ${effectiveCitation}, NIRC Sec. 109(G), PhilHealth Advisory No. 2023-0036, and PhilHealth Circular 0056-2012.\n`;
    negotiationBrief += `Escalation Path: Local LGU ${escalationAgency} or PhilHealth Callback Channel (0917-898-7442).\n\n`;
  }

  if (arithmeticDiscrepancy > 0) {
    negotiationBrief += `SOA ARITHMETIC / ROUNDING DISCREPANCY: ${formatPHP(arithmeticDiscrepancy)}\n`;
    negotiationBrief += `Printed balance (${formatPHP(actualOutOfPocket)}) exceeds computed net balance (${formatPHP(computedNetBalance)}) by ${formatPHP(arithmeticDiscrepancy)}.\n\n`;
  }

  if (nbbSavings > 0) {
    negotiationBrief += `NO BALANCE BILLING (NBB) / ZERO CO-PAYMENT ENTITLEMENT: ${formatPHP(nbbSavings)}\n`;
    negotiationBrief += `Applicable under PhilHealth Circular 2016-0020 and Republic Act No. 11223 (UHC Act) for Basic / Ward accommodation.\n\n`;
  }

  if (!eligibilitySnapshot.has_mdr_or_pin) {
    negotiationBrief += `PRE-DISCHARGE REMINDER: Present your PhilHealth MDR / PIN (retrievable via the PhilHealth Member Portal or eGovPH Super App) to the billing clerk prior to settlement.\n\n`;
  }

  negotiationBrief += `ADJUSTED FAIR BALANCE DUE: ${formatPHP(fairOutOfPocket)}\n`;
  negotiationBrief += `Estimated Total Patient Savings: ${formatPHP(totalDisputable)}`;

  const primaryCircularNumber =
    claimablePackages[0]?.circular_number ??
    (claimablePackages[0]?.circular_id
      ? /^PC-/i.test(claimablePackages[0].circular_id)
        ? claimablePackages[0].circular_id.toUpperCase()
        : `PC-${claimablePackages[0].circular_id}`
      : undefined);

  const hasPhilHealthAccounted =
    philhealthDeductedTotal > 0 || caseRateShortfall > 0;
  const reconciledBalanceLabel = hasPhilHealthAccounted
    ? "Reconciled Balance Due (After PhilHealth Case Rate)"
    : "Reconciled Balance Due (Before PhilHealth Case Rate)";

  const philhealthCoverageTotal =
    philhealthDeductedTotal > 0
      ? philhealthDeductedTotal
      : matchedPackages.length > 0
        ? effectiveTotalCap
        : 0;

  return {
    audit_id: options.auditId,
    hospital_name: extracted.hospital_name,
    patient_name: extracted.patient_name,
    statement_number: extracted.statement_number,
    gross_total: grossTotal,
    ...(preDiscountGrossTotal !== undefined
      ? { pre_discount_gross_total: preDiscountGrossTotal }
      : {}),
    actual_out_of_pocket: actualOutOfPocket,
    fair_out_of_pocket: fairOutOfPocket,
    disputed_overcharge_total: disputedOverchargeTotal,
    case_rate_shortfall: caseRateShortfall,
    nbb_savings: nbbSavings,
    ...(arithmeticDiscrepancy !== 0
      ? { arithmetic_discrepancy: arithmeticDiscrepancy }
      : {}),
    ...(statutoryReconciliation
      ? { statutory_reconciliation: statutoryReconciliation }
      : {}),
    philhealth_coverage_total: philhealthCoverageTotal,
    philhealth_credited: philhealthDeductedTotal,
    senior_pwd_savings: estimatedSeniorSavings,
    statutory_discount_type: resolvedDiscountType,
    eligibility_snapshot: eligibilitySnapshot,
    ...(primaryCircularNumber ? { circular_number: primaryCircularNumber } : {}),
    facility_ownership: facilityOwnership,
    is_nbb_eligible: isNbbEligible,
    reconciled_balance_label: reconciledBalanceLabel,
    detected_case_packages: matchedPackages.map(toPublicPackage),
    line_items: auditedItems,
    flags,
    negotiation_brief_summary: negotiationBrief,
    audited_at: new Date().toISOString(),
  };
}
