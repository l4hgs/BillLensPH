import type {
  EncounterType,
  ExtractedBillData,
  ExtractedLineItem,
  FacilityOwnership,
  StatutoryDiscountType,
} from "@/types/audit";
import {
  detectSoaCreditRow,
  resolveBillingCategory,
  round2,
  type SoaCreditKind,
} from "./billingClassification";
import { normalizeServiceDate } from "./packageCatalog";

/**
 * Extracts a patient's age in years from Philippine SOA header strings such as
 * `"Arazo, Edna C. 54/F"`, `"Dela Cruz, Juan 68/M"`, `"Age: 54"`, or `"54 y/o"`.
 * Guards against dates (e.g. `10/20/2020`) by requiring explicit sex or age units.
 */
export function parsePatientAge(text?: string | null): number | undefined {
  if (!text || typeof text !== "string") return undefined;
  const trimmed = text.trim();
  if (!trimmed) return undefined;

  // Match "54/F", "54 / M", "(54/F)", "54F", "54M" (not preceded by a slash/digit like "10/20/F")
  const ageSexMatch =
    /(?:^|[\s,(:-])(\d{1,3})\s*\/\s*(?:f|m|female|male)\b/i.exec(trimmed) ||
    /(?:^|[\s,(:-])(\d{1,3})\s*(?:y\/?o|yrs?\.?(?:\s*old)?|years?(?:\s*old)?)\b/i.exec(
      trimmed
    ) ||
    /\bage\s*[:#\-]?\s*(\d{1,3})\b/i.exec(trimmed);

  if (!ageSexMatch) return undefined;
  const age = Number.parseInt(ageSexMatch[1], 10);
  if (!Number.isFinite(age) || age < 0 || age > 120) return undefined;
  return age;
}

const STATUTORY_DISCOUNT_CUE_PATTERN =
  /\b(senior(\s+citizens?)?|sc\b|pwd\b|osca\b|pdao\b|ra\s*9994|ra\s*10754|vat\s*exempt)\b/i;

const INLINE_COURTESY_DISCOUNT_PATTERN =
  /\b(less\s+(?:courtesy\s+|doctor'?s?\s+|physician'?s?\s+|md\s+|hospital\s+|prof(?:essional)?\s+)?disc(?:ount)?|courtesy\s+disc(?:ount)?|doctor'?s?\s+disc(?:ount)?|physician'?s?\s+disc(?:ount)?|md\s+disc(?:ount)?|hospital\s+disc(?:ount)?|package\s+disc(?:ount)?)\b/i;

export interface ParsedCourtesyDiscount {
  isCourtesy: boolean;
  originalGross?: number;
  courtesyDiscount?: number;
}

/**
 * Detects an inline non-statutory physician/hospital courtesy discount on a
 * line item description (e.g., `"Professional fee - Php 170,000 less discount"`
 * with printed net amount `110,000`). Never matches explicit Senior/PWD lines.
 */
export function parseInlineCourtesyDiscount(
  description: string,
  printedAmount: number
): ParsedCourtesyDiscount {
  const desc = (description || "").trim();
  if (!desc || STATUTORY_DISCOUNT_CUE_PATTERN.test(desc)) {
    return { isCourtesy: false };
  }
  if (!INLINE_COURTESY_DISCOUNT_PATTERN.test(desc)) {
    return { isCourtesy: false };
  }

  // Extract a pre-discount peso amount written before "less ... discount"
  // e.g. "Professional fee - Php 170,000 less discount" or "PF ₱170,000.00 less discount"
  const origMatch =
    /(?:php|₱|\bp)\s*\.?\s*([0-9]{1,3}(?:,[0-9]{3})+(?:\.\d{1,2})?|[0-9]{4,}(?:\.\d{1,2})?)\s*(?:less\b)/i.exec(
      desc
    );
  if (origMatch) {
    const originalGross = Number(origMatch[1].replace(/,/g, ""));
    if (
      Number.isFinite(originalGross) &&
      printedAmount > 0 &&
      originalGross > printedAmount + 0.5
    ) {
      return {
        isCourtesy: true,
        originalGross: round2(originalGross),
        courtesyDiscount: round2(originalGross - printedAmount),
      };
    }
  }

  return { isCourtesy: true };
}

/**
 * Shared fallback order of fast Gemini Flash models used across Vision OCR,
 * PhilHealth case rate discovery, and Copilot chat.
 */
export const GEMINI_FLASH_MODELS = [
  "gemini-3-flash-preview",
  "gemini-3.5-flash",
  "gemini-3.1-flash-lite-preview",
  "gemini-3.8-flash",
  "gemini-flash-latest",
] as const;

export function getGeminiModelFallbackList(preferredModel?: string): string[] {
  const configured =
    preferredModel?.trim() || process.env.GEMINI_MODEL?.trim();
  return Array.from(
    new Set([
      ...(configured ? [configured] : []),
      ...GEMINI_FLASH_MODELS,
    ])
  );
}

/**
 * Detects whether a line item description indicates VAT-exempt status
 * (e.g., `[VX]`, `(VX)`, `[NV]`, `(NV)`, `VAT-Exempt`, `Non-VAT`, `Exempt`,
 * `Zero-Rated`, or statutory TRAIN/CREATE VAT-exempt maintenance drugs for
 * hypertension, diabetes, high cholesterol, kidney disease/dialysis, cancer,
 * tuberculosis, and mental illness).
 */
export function detectVatExemptFromDescription(description: string): boolean {
  if (!description) return false;
  if (
    /\b(vat[-\s]?exempt|non[-\s]?vat|zero[-\s]?rated|0%\s*vat|tax[-\s]?exempt|vat[-\s]?ex|ex[-\s]?vat)\b/i.test(
      description
    )
  ) {
    return true;
  }
  // Explicit pharmacy POS VAT-exempt / Non-VAT markers: (VX), [VX], VX, (NV), [NV], NV
  // Note: `/` is excluded from the leading delimiter so clinical "N/V" (nausea/vomiting) never matches.
  if (/(?:^|[\s([{-])(?:vx|nv)(?:$|[\s)\]}.,;-])/i.test(description)) {
    return true;
  }
  // Standalone "Exempt" marker (guard against "Non-Exempt" / "Not Exempt")
  if (
    /(?:^|[\s([{-])exempt(?:$|[\s)\]}.,;-])/i.test(description) &&
    !/\b(?:non|not)[-\s]+exempt\b/i.test(description)
  ) {
    return true;
  }
  // TRAIN (RA 10963) / CREATE (RA 11534) statutory VAT-exempt maintenance drugs
  if (
    /\b(losartan|amlodipine|metoprolol|telmisartan|valsartan|irbesartan|olmesartan|candesartan|nifedipine|felodipine|carvedilol|bisoprolol|atenolol|nebivolol|enalapril|captopril|lisinopril|ramipril|perindopril|clonidine|methyldopa|hydrochlorothiazide|indapamide|metformin|glimepiride|gliclazide|glibenclamide|sitagliptin|vildagliptin|linagliptin|saxagliptin|empagliflozin|dapagliflozin|canagliflozin|pioglitazone|acarbose|insulin|glargine|detemir|degludec|liraglutide|semaglutide|dulaglutide|atorvastatin|rosuvastatin|simvastatin|pravastatin|fluvastatin|pitavastatin|fenofibrate|ezetimibe|epoetin|erythropoietin|darbepoetin|dialysate|bicarbonate\s+(?:dialysate|concentrate)|acid\s+(?:dialysate|concentrate)|sevelamer|ketoanalogues?|rifampicin|isoniazid|pyrazinamide|ethambutol|tamoxifen|letrozole|anastrozole|capecitabine|imatinib|paclitaxel|docetaxel|carboplatin|cisplatin|oxaliplatin|doxorubicin|cyclophosphamide|methotrexate|trastuzumab|rituximab|pembrolizumab|osimertinib|gefitinib|erlotinib|sertraline|fluoxetine|escitalopram|risperidone|olanzapine|quetiapine|aripiprazole|haloperidol|clozapine|valproate|divalproex|lamotrigine|lithium\s+carbonate)\b/i.test(
      description
    )
  ) {
    return true;
  }
  return false;
}

/**
 * Normalizes a single PhilHealth case rate code string (strips `RVS` / `ICD-10`
 * prefixes, uppercases ICD-10 codes, and inserts the dot in 4-character dotless
 * ICD-10 codes like `A010` -> `A01.0`).
 */
const PLACEHOLDER_CODES = new Set([
  "none",
  "n/a",
  "na",
  "null",
  "undefined",
  "nil",
  "unknown",
  "-",
  "--",
]);

function normalizeCaseRateCode(rawCode: string): string {
  let cleaned = String(rawCode || "").trim();
  if (!cleaned) return "";
  if (PLACEHOLDER_CODES.has(cleaned.toLowerCase())) return "";
  cleaned = cleaned
    .replace(
      /^(?:rvs|icd[\s-]?10|icd|case\s*rate|cr|proc(?:edure)?)(?:\s*code)?\s*[:#\-]?\s*/i,
      ""
    )
    .replace(/^[([{\s]+|[)\]}\s.,;]+$/g, "")
    .trim();
  if (!cleaned || PLACEHOLDER_CODES.has(cleaned.toLowerCase())) return "";

  if (/^\d{5}$/.test(cleaned)) {
    return cleaned;
  }

  // Dotless 4-character ICD-10 (e.g. A010 -> A01.0, J189 -> J18.9)
  const dotlessIcd = /^([A-Za-z]\d{2})(\d)$/.exec(cleaned);
  if (dotlessIcd) {
    return `${dotlessIcd[1].toUpperCase()}.${dotlessIcd[2]}`;
  }

  // Dotted or 3-char ICD-10
  if (/^[A-Za-z]\d{2}(?:\.[0-9A-Za-z]{1,2})?$/.test(cleaned)) {
    return cleaned.toUpperCase();
  }

  return cleaned;
}

/**
 * Safely extracts explicit ICD-10 and RVS codes embedded in diagnosis/procedure
 * text (e.g., `Typhoid fever (A01.0)`, `Community-Acquired Pneumonia J18.9`,
 * `Open Appendectomy (RVS 44950)`, `ICD-10: A010`) while guarding against false
 * positives on peso amounts (`P50.00`, `PHP 45000`), SOA numbers, or dosages.
 */
export function extractCaseRateCodesFromText(
  ...texts: Array<string | undefined | null>
): string[] {
  const seen = new Set<string>();
  const codes: string[] = [];
  const add = (raw: string) => {
    const normalized = normalizeCaseRateCode(raw);
    if (!normalized) return;
    const key = normalized.toUpperCase();
    if (!seen.has(key)) {
      seen.add(key);
      codes.push(normalized);
    }
  };

  for (const text of texts) {
    if (!text || typeof text !== "string") continue;

    // 1. Explicitly labeled RVS / Case Rate 5-digit codes (e.g. "RVS 44950", "Case Rate Code: 90935")
    const labeledRvsRe =
      /\b(?:rvs|case\s*rate|cr|proc(?:edure)?)(?:\s*code)?\s*[:#\-]?\s*(\d{5})\b/gi;
    let m: RegExpExecArray | null;
    while ((m = labeledRvsRe.exec(text)) !== null) {
      add(m[1]);
    }

    // 2. Parenthesized 5-digit RVS codes (e.g. "Open Appendectomy (44950)")
    const parenRvsRe = /\(\s*(\d{5})\s*\)/g;
    while ((m = parenRvsRe.exec(text)) !== null) {
      add(m[1]);
    }

    // 3. Explicitly labeled ICD-10 codes (dotted or dotless, e.g. "ICD-10: A010", "ICD10 J18.9")
    const labeledIcdRe =
      /\b(?:icd[\s-]?10|icd)\s*(?:code)?\s*[:#\-]?\s*([A-Za-z]\d{2}(?:\.?\d[0-9A-Za-z]?)?)\b/gi;
    while ((m = labeledIcdRe.exec(text)) !== null) {
      add(m[1]);
    }

    // 4. Standalone dotted ICD-10 codes (e.g. "A01.0", "J18.9", "A97.1", "U07.1")
    const standaloneIcdRe =
      /(?<![A-Za-z0-9₱#\/\-])([A-Za-z]\d{2}\.\d[0-9A-Za-z]?)(?![A-Za-z0-9.])/g;
    while ((m = standaloneIcdRe.exec(text)) !== null) {
      const candidate = m[1];
      // Guard against Philippine peso amounts like "P50.00" or "P12.50"
      if (/^[Pp]\d{2}\.\d{2}$/.test(candidate)) {
        continue;
      }
      add(candidate);
    }
  }

  return codes;
}

const SUPPLEMENTAL_STATUTORY_CREDIT_PATTERNS: readonly RegExp[] = [
  /^\s*(?:less\s*[:\-–—]?\s*)?(?:20%?\s*)?(?:senior(?:\s+citizens?)?|sc\s*\/\s*pwd|sc|pwd|osca|pdao)\s*(?:disc(?:ount)?|relief|exemption|privilege|deduction)?\s*$/i,
  /^\s*(?:less\s*[:\-–—]?\s*)?(?:(?:senior(?:\s+citizens?)?|sc|pwd)\s+)?(?:12%?\s*)?vat\s*(?:exemption|exempt(?:\s+discount)?|deduction|relief|discount)\b/i,
  /^\s*less\s*[:\-–—]?\s*(?:12%?\s*)?vat\b(?![\s\S]*\b(?:sales|output|add)\b)/i,
];

const SUPPLEMENTAL_PHILHEALTH_CREDIT_PATTERN =
  /^\s*(?:less\s*[:\-–—]?\s*)?(?:phic|phil\s*-?\s*health)\b(?![\s\S]*\b(?:lab|test|x-?ray|form|filing|processing)\b)/i;

const SUPPLEMENTAL_PAYMENT_CREDIT_PATTERNS: readonly RegExp[] = [
  /^\s*(?:less\s*[:\-–—]?\s*)?(?:down\s*payment|credit\s+memo|official\s+receipt|o\.?r\.?\s*#?\s*\d+|promissory\s+note|cash\s+advance|patient\s+deposit|security\s+deposit)\b/i,
  /^\s*(?:less\s*[:\-–—]?\s*)?(?:hmo\s*[-–—:]?\s*)?(?:maxicare|intellicare|medicard|philcare|cocolife|etiqa|valucare|avega|eastwest\s+healthcare|generali|pacific\s+cross|insular\s+health|kaiser|asiancare)\b/i,
  /^\s*(?:less\s*[:\-–—]?\s*)?(?:dswd|pcso|maip|maifip|malasakit(?:\s+center)?)\s*(?:assistance|guarantee\s+letter|gl|subsidy|aid|coverage)?\b/i,
];

function classifySoaCreditRow(description: string): SoaCreditKind | null {
  const base = detectSoaCreditRow(description);
  if (base) return base;
  const text = (description || "").trim();
  if (!text) return null;
  if (SUPPLEMENTAL_STATUTORY_CREDIT_PATTERNS.some((re) => re.test(text))) {
    return "statutory_discount";
  }
  if (SUPPLEMENTAL_PHILHEALTH_CREDIT_PATTERN.test(text)) {
    return "philhealth";
  }
  if (SUPPLEMENTAL_PAYMENT_CREDIT_PATTERNS.some((re) => re.test(text))) {
    return "payment";
  }
  return null;
}

const NON_CHARGEABLE_SOA_ROW_PATTERNS: readonly RegExp[] = [
  // Subtotals anywhere in the row label (e.g. "Subtotal", "Pharmacy Sub-total")
  /\bsub[\s-]?total\b/i,
  // Grand / Gross / Net / Page / Running totals
  /^\s*(?:grand\s+total|page\s+(?:sub[\s-]?)?total|running\s+total|cumulative\s+total|gross\s+(?:total|charges?|amount|bill|hospital\s+(?:charges?|bill))|net\s+(?:total|payable|amount(?:\s+due)?|balance(?:\s+due)?|bill|hospital\s+(?:charges?|bill)|charges?))\s*[:\-–—.]?\s*(?:\([^)]*\))?\s*$/i,
  // "Total ..." billing summary lines (strictly billing words so "Total Bilirubin", "Total Protein",
  // "Total Cholesterol", "Total Abdominal Hysterectomy", "Total Parenteral Nutrition" are NEVER matched)
  /^\s*total(?:\s+(?:hospital|medical|clinical|facility|hci|pf|professional|doctor'?s?|physician'?s?|pharmacy|drug(?:s)?|medicine(?:s)?|medication(?:s)?|suppl(?:y|ies)|csr|central\s+suppl(?:y|ies)|lab(?:oratory)?|radiology|diagnostic(?:s)?|imaging|room(?:\s*(?:&|and)\s*board)?|operating\s+room|delivery\s+room|er|emergency(?:\s+room)?|misc(?:ellaneous)?|other|gross|net|charges?|bill(?:ed)?|amount(?:\s+due)?|payable|due|deductions?|discounts?|credits?|payments?|adjustments?|philhealth|phic|hmo|vat|tax|items?|fees?|balance|cost|services?|summary|and|&))*\s*[:\-–—.]?\s*(?:\([^)]*\))?\s*$/i,
  // Standalone Balance Due / Amount Due / Out-of-Pocket / Carried or Brought Forward
  /^\s*(?:(?:net|remaining|ending|current|account|patient|final|total|unpaid|outstanding)\s+)?(?:balance(?:\s+due)?|amount\s+(?:due|payable)|payable(?:\s+amount)?|out[\s-]of[\s-]pocket(?:\s+(?:balance|due))?)\s*[:\-–—.]?\s*$/i,
  /^\s*(?:balance\s+)?(?:brought|carried)\s+forward\b/i,
  // Remaining "Less: ..." deduction / write-off / adjustment lines not captured as credits
  /^\s*less\s*[:\-–—]/i,
  /^\s*less\s+(?:discount|deduction|credit|adjustment|write[\s-]?off|subsidy|assistance|charity|nbb|no\s+balance\s+billing|promissory|courtesy|employee|hospital|vat|tax|payment|deposit)\b/i,
  // Non-statutory write-offs & hospital discounts (never chargeable medical charges)
  /^\s*(?:nbb|no\s+balance\s+billing)\s*(?:write[\s-]?off|adjustment|discount|subsidy|credit|deduction)\b/i,
  /^\s*(?:hospital|courtesy|employee|prompt\s+payment|charity|social\s+service|indigent|package)\s+(?:discount|write[\s-]?off|adjustment|subsidy)\s*$/i,
  // Standalone BIR VAT output / tax breakdown / VATable / VAT-Exempt / Zero-Rated Sales summary rows
  /^\s*(?:add\s*[:\-–—]?\s*)?(?:(?:output|input|total|sales)\s+)?(?:12%?\s*)?(?:vat|value[\s-]added\s+tax)(?:\s*(?:\(12%\)|12%|amount|tax|payable|output|charges?))?\s*[:\-–—.]?\s*$/i,
  /^\s*(?:total\s+)?(?:vat[\s-]?able|vat[\s-]?exempt|non[\s-]?vat|zero[\s-]?rated)\s+(?:sales|amount|charges?|purchases?|goods|services|base|subtotal|total)\s*[:\-–—.]?\s*$/i,
  // Bare SOA section / table headers (e.g. "HOSPITAL CHARGES:", "Deductions Applied by Hospital:", "Materials used", "Particulars")
  /^\s*(?:(?:\d+[.)]\s*)?)(?:hospital\s+charges?|medical\s+charges?|itemized\s+(?:charges?|statement(?:\s+of\s+account)?)|summary\s+of\s+(?:charges?|fees?|account)|deductions?\s+applied(?:\s+by\s+hospital)?|hospital\s+deductions?|billing\s+summary|statement\s+of\s+account|materials?\s+used|particulars?|description|charges?|professional\s+fees?\s+particulars?)\s*[:\-–—.]?\s*$/i,
];

const ZERO_AMOUNT_METADATA_LABEL_PATTERN =
  /^\s*(?:final\s+diagnosis|admitting\s+diagnosis|working\s+diagnosis|primary\s+diagnosis|diagnosis|impression|procedure\s+done|operation\s+performed|patient(?:\s+name)?|admission\s+date|discharge\s+date|date\s+of\s+procedure|statement\s+(?:date|no\.?|number)|attending\s+physician|physician)\s*[:\-–—]/i;

function normalizeHeaderCompare(text: string): string {
  return (text || "")
    .toLowerCase()
    .replace(/^\s*\d+[.)]\s*/, "")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\b(?:icd[\s-]?10|rvs|code)\s*[:#\-]?\s*[a-z0-9.]+\b/gi, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Detects zero-amount (₱0.00) OCR rows that leaked from SOA section headers or
 * diagnosis headers (e.g., `"Hospital charges: ₱0.00"`, `"Typhoid Fever ₱0.00"`,
 * `"Final Diagnosis: Typhoid Fever (ICD-10: A01.0)"`) while preserving genuine
 * `FREE` medical supplies (e.g., `"2 pcs PTCA wire"` with `FREE` / `₱0.00`).
 */
export function isZeroAmountHeaderOrDiagnosisRow(
  description: string,
  rawItem: Partial<ExtractedLineItem> | null | undefined,
  ...diagnosisTexts: Array<string | undefined | null>
): boolean {
  const desc = (description || "").trim();
  if (!desc) return true;

  const total = Math.abs(Number(rawItem?.total_amount) || 0);
  const unit = Math.abs(Number(rawItem?.unit_price) || 0);
  const ph = Math.abs(Number(rawItem?.philhealth_deducted) || 0);
  const disc = Math.abs(Number(rawItem?.discount_applied) || 0);
  const courtesy = Math.abs(Number(rawItem?.courtesy_discount) || 0);
  const balance = Math.abs(Number(rawItem?.balance) || 0);

  // Only inspect pure zero-amount rows (never drop any row carrying a peso charge or deduction)
  if (
    total > 0 ||
    unit > 0 ||
    ph > 0 ||
    disc > 0 ||
    courtesy > 0 ||
    balance > 0
  ) {
    return false;
  }

  // Section labels ending in a colon (e.g. "Hospital charges:", "Deductions:") or metadata labels
  if (/:\s*$/.test(desc) || ZERO_AMOUNT_METADATA_LABEL_PATTERN.test(desc)) {
    return true;
  }

  // Bare diagnosis header echoed as a ₱0.00 line item (e.g. "Typhoid Fever" on a Typhoid Fever SOA)
  const normDesc = normalizeHeaderCompare(desc);
  if (!normDesc) return true;

  for (const diag of diagnosisTexts) {
    if (!diag) continue;
    const normDiag = normalizeHeaderCompare(diag);
    if (!normDiag) continue;
    if (normDesc === normDiag) {
      return true;
    }
    // Also match when diagnosis text contains the exact multi-character phrase (e.g. "Typhoid Fever" in "Typhoid Fever - ICD-10 A01.0")
    if (
      normDesc.length >= 4 &&
      (normDiag === normDesc ||
        normDiag.startsWith(`${normDesc} `) ||
        normDiag.endsWith(` ${normDesc}`) ||
        normDesc.startsWith(`${normDiag} `))
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Returns true when an OCR row is a non-chargeable SOA summary, subtotal, grand
 * total, balance due, write-off, or BIR VAT output/sales breakdown row that must
 * be excluded from `line_items` so it never inflates `gross_total` or double-counts
 * charges. Preserves genuine medical items like "Total Bilirubin" or "Balanced Salt Solution".
 */
export function isNonChargeableSoaRow(description: string): boolean {
  const text = (description || "").trim();
  if (!text) return false;
  return NON_CHARGEABLE_SOA_ROW_PATTERNS.some((re) => re.test(text));
}

/**
 * Infers whether a Philippine healthcare facility is government-owned or private
 * from header cues. Defaults safely to `"private"` when ambiguous so NBB zero
 * co-payment write-offs are never over-claimed at private hospitals.
 */
export function inferFacilityOwnershipFromHospitalName(
  hospitalName?: string
): FacilityOwnership {
  const name = (hospitalName || "").trim();
  if (!name) return "private";

  // Strong private corporate/brand indicators take precedence
  if (
    /\b(inc\.?|incorporated|corp\.?|corporation|doctors'?(\s+hospital|\s+medical)?|medical\s+city|st\.?\s*luke'?s|makati\s+medical|chong\s+hua|asian\s+hospital|cardinal\s+santos|manila\s+doctors|chinese\s+general|de\s+los\s+santos|our\s+lady\s+of\s+lourdes|fe\s+del\s+mundo|university\s+of\s+santo\s+tomas|ust\s+hospital|mcu[-\s]?fdt)\b/i.test(
      name
    )
  ) {
    return "private";
  }

  // Government / DOH / LGU / state hospital indicators
  if (
    /\b(department\s+of\s+health|\bdoh\b|provincial\s+hospital|district\s+hospital|municipal\s+hospital|city\s+hospital|regional\s+(medical\s+center|hospital|training)|philippine\s+general\s+hospital|\bpgh\b|osman|ospital\s+ng|jose\s+reyes|east\s+avenue\s+medical|national\s+kidney|lung\s+center\s+of\s+the\s+philippines|philippine\s+heart\s+center|veterans\s+memorial|vicente\s+sotto|southern\s+philippines\s+medical|bicol\s+regional|western\s+visayas\s+medical|corazon\s+locsin|amang\s+rodriguez|quirino\s+memorial|rizal\s+medical\s+center|san\s+lazaro\s+hospital|tala\s+hospital|public\s+hospital|government\s+hospital|lgu\s+hospital)\b/i.test(
      name
    )
  ) {
    return "government";
  }

  return "private";
}

const SYSTEM_PROMPT = `
You are the BillLens PH Medical Billing Vision Engine, specialized in parsing Philippine Hospital Itemized Statements of Account (ISAs), Summary Statements of Account (SOAs), Outpatient/OPD Receipts, and PhilHealth Claim Forms (CF2/CF3).

TASK:
1. FIRST classify whether the uploaded image/PDF is a genuine hospital or clinic Statement of Account (SOA), itemized inpatient/outpatient medical bill, or official hospital billing summary containing healthcare provider details and medical/hospital charges.
   - Set \`"is_hospital_bill": true\` ONLY if the document is a hospital/clinic medical bill or Statement of Account.
   - Set \`"is_hospital_bill": false\` for selfies, portraits, landscapes, random objects, non-medical receipts (groceries, restaurants, retail, utilities), memes, chat screenshots, ID cards alone, or blank/unreadable images.
   - Set \`"detected_document_type"\` to a concise label of what was actually detected (e.g. \`"Hospital Statement of Account"\`, \`"Summary Statement of Account"\`, \`"Outpatient Billing Statement"\`, \`"Non-medical photo"\`, \`"Restaurant receipt"\`, \`"Unreadable image"\`).
   - When \`"is_hospital_bill": false\`, set \`"rejection_reason"\` to a concise plain-English explanation, set \`"line_items": []\`, and set \`"gross_total": 0\`. When \`true\`, set \`"rejection_reason": null\`.
2. If \`is_hospital_bill\` is \`true\`, extract all structured billing data into valid JSON matching the exact schema specified below.

PHILIPPINE BILLING CONVENTIONS TO DETECT:
1. Hospital Header, Ownership, Dates, Patient Age & Encounter Type:
   - Extract institution name (e.g., St. Luke's, The Medical City, Makati Medical Center, Manila Doctors Hospital, PGH, Chong Hua, provincial DOH hospitals), patient name, statement/SOA number, and \`patient_age\` (integer age in years parsed from patterns like \`54/F\`, \`68/M\`, \`Age: 54\`, or \`54 y/o\`; null if not printed).
   - PRIORITIZE extracting \`admission_date\` (YYYY-MM-DD) alongside \`discharge_date\` (YYYY-MM-DD) because PhilHealth circular rates depend on the exact date of admission. When an SOA prints \`"Date of procedure"\` / \`"Procedure Date"\` / \`"Date of Operation"\` (e.g., \`"October 20, 2020"\`) and no separate Admission Date, put that date (normalized to \`YYYY-MM-DD\`, e.g. \`"2020-10-20"\`) into \`admission_date\`.
   - Infer \`facility_ownership\`: set \`"government"\` ONLY if the header clearly identifies a DOH, LGU, provincial, district, municipal, city, regional, or public/state hospital (e.g., PGH, Ospital ng Maynila, Provincial Hospital, DOH Regional Medical Center). Otherwise set \`"private"\` (e.g., Inc., Corporation, Doctors Hospital, Medical City, St. Luke's, or when unclear).
   - Infer \`encounter_type\`: set \`"inpatient"\` for hospital admissions/confinements AND hospital-administered surgical or interventional procedures (admission + discharge dates, ward/room/ICU accommodation, OR/DR fees, Cardiovascular Catheterization Laboratory / Cath Lab, Angiogram/Angioplasty/PTCA, "Inpatient", "Confined", "Admitted"); set \`"outpatient"\` for OPD consultations, ER-only outpatient visits, ambulatory clinics, or standalone outpatient/retail pharmacy receipts; otherwise set \`"unknown"\`.
2. Case Codes & Diagnoses:
   - Extract any RVS surgical/procedural codes (5 digits, e.g., 47562, 44950, 44970, 93458, 59400, 59510, 90935) and ICD-10 medical codes (e.g., A01.0, J18.9, A97.1, A09.9, K35.8) into \`case_rate_codes_detected\` as clean code strings (e.g., \`"44950"\`, \`"A01.0"\`). Do NOT put SOA numbers, peso amounts, or room numbers in \`case_rate_codes_detected\`.
   - Extract BOTH \`primary_diagnosis\` (concise primary admitting/final diagnosis, e.g., \`"Typhoid Fever"\`, \`"Acute Appendicitis"\`, \`"Community-Acquired Pneumonia"\`) AND \`diagnosis_or_procedure\` (full clinical diagnosis and/or surgical procedure text as printed on the SOA, e.g., \`"Acute Appendicitis - Open Appendectomy (RVS 44950)"\`). Even when codes are omitted from the SOA, capture the exact clinical diagnosis/procedure wording!
3. Itemized vs. Summary-Only SOAs & PRE-DISCOUNT GROSS AMOUNTS:
   - Support BOTH detailed itemized SOAs (individual drugs, labs, supplies) AND department-level summary SOAs (e.g., "Room & Board", "Drugs & Medicines", "Central Supply Room", "Laboratory", "Operating Room", "Professional Fees").
   - ALWAYS put the PRE-DISCOUNT GROSS charge into \`total_amount\` (and pre-discount unit rate into \`unit_price\`). NEVER put the net-of-discount amount into \`total_amount\` while also putting the discount into \`discount_applied\`!
   - Put any line-level Senior/PWD discount (including line-level VAT exemption if combined on that line) into \`discount_applied\`, line-level PhilHealth into \`philhealth_deducted\`, and the remaining line net payable into \`balance\` (\`total_amount - discount_applied - philhealth_deducted\`).
   - Tabular charge buckets:
     - Drugs and Medicines (antibiotics, IV fluids, analgesics, anesthetics, inpatient hospital pharmacy, outpatient retail pharmacy)
     - Medical Supplies (gloves, syringes, drape packs, trocars, catheters, sutures, blades, CSR)
     - Laboratory / Radiology (CBC, chest x-ray, ultrasound, CT, angiogram)
     - Room and Board (ward, semi-private, private, ICU, PACU, ER facility)
     - Operating Room / Delivery Room fees
     - Professional Fees (Attending physician, surgeon, anesthesiologist)
     - Miscellaneous / Administrative fees
4. Line-Level VAT Exemption (\`is_vat_exempt\`) — Inpatient vs. Outpatient Pharmacy:
   - Set \`"is_vat_exempt": true\` when a line item has a \`VX\`, \`(VX)\`, \`[VX]\`, \`NV\`, \`(NV)\`, \`[NV]\`, \`VAT-Exempt\`, \`Non-VAT\`, \`Exempt\`, or \`0% VAT\` marker, when its printed VAT column is 0.00 / Exempt, or when it is a statutory VAT-exempt maintenance drug under TRAIN/CREATE Law (RA 10963 / RA 11534: hypertension, diabetes, high cholesterol, kidney disease/hemodialysis dialysate/EPO, cancer, tuberculosis, mental illness).
   - Distinguish inpatient hospital-dispensed pharmacy charges billed VAT-exempt under NIRC Sec. 109(G) (mark \`is_vat_exempt: true\` ONLY if the SOA explicitly indicates VAT-exempt/0% VAT on the pharmacy line) vs. outpatient retail pharmacy or VAT-inclusive hospital pharmacy lines (keep \`is_vat_exempt: false\` so the audit engine evaluates VAT removal accurately).
   - Do NOT mark hospital/diagnostic/physician services as VAT-exempt yourself; the audit engine applies NIRC Sec. 109(G) service exemption by category.
5. STRICT CATEGORY MAPPING (hospital cost centers are NEVER "Miscellaneous"):
   - "Emergency Room", "ER", "ER Fee", "Emergency Dept", "Ward", "Room", "ICU", "Accommodation", "Room and Board" -> "Room & Board" (the hospital facility/ROOM_AND_ER bucket)
   - "Operating Room", "OR Fee", "Delivery Room", "DR Fee", "Recovery Room", "PACU", "Labor Room" -> "Operating Room"
   - "Pharmacy", "Pharmacy - Main", "Inpatient Pharmacy", "OPD Pharmacy", "Drugs", "Medicines", IV fluids -> "Drugs/Medicines"
   - "Central Supply Room", "CSR", "Medical Supplies", kits, packs, trays -> "Medical Supplies"
   - "X-Ray", "Radiology", "CT Scan", "MRI", "Ultrasound", "Laboratory", "Dept of Clinical Laboratories", "Pulmonary Section", "Respiratory", "ECG", "2D Echo", "Blood Bank" -> "Laboratory/Diagnostics"
   - "Professional Fee", doctor/surgeon/anesthesiologist fees -> "Professional Fees"
   - Use "Miscellaneous" ONLY for genuinely non-medical items (admission kit, telephone, TV, parking, certificates, administrative fees).
6. CREDITS, SUBTOTALS, SECTION HEADERS & BIR VAT ROWS ARE NOT LINE ITEMS:
   - NEVER put credit/deduction rows ("Senior Citizen Discount", "SC Discount", "PWD Discount", "12% VAT Exemption", "Less: 12% VAT Exemption", "PhilHealth", "PHIC", "Payment", "Partial Payment", "Deposit", "HMO", "Guarantor", "Less: NBB Write-Off") in \`line_items\`.
   - NEVER put section headers ("HOSPITAL CHARGES:", "DEDUCTIONS APPLIED BY HOSPITAL:", "MATERIALS USED", "PARTICULARS"), diagnosis/header lines ("Final Diagnosis: Typhoid Fever", "Typhoid Fever"), summary/subtotal/total/balance rows ("Subtotal", "Total Hospital Charges", "Grand Total", "Total Deductions", "Net Payable", "Balance Due"), or BIR VAT summary breakdown rows ("VATable Sales", "VAT-Exempt Sales", "Zero-Rated Sales", "12% VAT", "Output VAT") in \`line_items\` (especially not as ₱0.00 rows!). Only include a ₱0.00 line item if it is a real medical supply/service explicitly printed as \`FREE\` / \`No Charge\` in the charges table.
   - Put the total statutory Senior/PWD relief already granted on the SOA into \`senior_pwd_discount_total\` — if the SOA lists "20% Senior Citizen Discount" and "12% VAT Exemption" on separate lines, SUM BOTH into \`senior_pwd_discount_total\` (e.g. 5200.00 + 2785.71 = 7985.71). NEVER put a "12% VAT Exemption" line into \`cash_or_hmo_payments_total\`.
   - Put ONLY actual cash/deposit/HMO/guarantor payments into \`cash_or_hmo_payments_total\` (e.g. "Payment 4,960.00" -> 4960).
   - Put PhilHealth / PHIC deductions (HCI + PF combined) into \`philhealth_total\`.
   - Preserve exact centavos on every deduction and balance line (never round e.g. 2,785.71 to 2,790).
   - \`gross_total\` is the CHARGES column total only (never the PAYMENT/CN total). \`net_balance_due\` is the printed BALANCE DUE exactly as shown — if the SOA prints 0.00 (e.g., No Balance Billing / NBB or fully settled bill), output \`0\` (do not recompute it).
7. PROFESSIONAL FEES TABLE (multi-doctor PF breakdown):
   - If a separate "Professional Fees Particular" table lists doctors, read each row's \`SR/PWD DISC\` value into \`discount_applied\` and its PHILHEALTH value into \`philhealth_deducted\` for the matching Professional Fee line.
   - Do NOT add PF table rows as extra line items when the hospital particulars already contain a "Professional Fee" summary line with the same total (avoid double-counting). Skip doctors whose charges are 0.00.
8. Deductions, Courtesy Discounts & Statutory Privilege:
   - PhilHealth benefit deduction (HCI fee portion, PF portion)
   - Senior Citizen (RA 9994, age 60+) / PWD (RA 10754) status (set \`statutory_discount_type\` to \`"senior"\`, \`"pwd"\`, or \`"regular"\`):
     * Set \`"senior"\` ONLY if patient age is 60+ OR the SOA explicitly prints \`"Senior Citizen"\`, \`"SC Discount"\`, or \`"OSCA"\`. NEVER infer \`"senior"\` when patient age is under 60 (e.g., \`54/F\`)!
     * Set \`"pwd"\` ONLY if the SOA explicitly prints \`"PWD"\`, \`"PWD ID"\`, \`"Person with Disability"\`, or \`"PDAO"\`.
     * Distinguish physician/hospital **courtesy discounts** (e.g., \`"Professional fee - Php 170,000 less discount"\` -> \`110,000\`, where \`60,000\` is a courtesy discount) from statutory Senior/PWD discounts: put courtesy discounts into \`courtesy_discount\` / \`non_statutory_discount_total\`, NEVER into \`senior_pwd_discount_total\` or \`discount_applied\`!
   - HMO / Health insurance coverage (Maxicare, Intellicare, Medicard, PhilCare, etc.)
   - Net balance due / out-of-pocket remaining (including explicit \`0\` for NBB / zero-balance bills)

REQUIRED JSON OUTPUT FORMAT:
Respond with ONLY valid JSON (no markdown formatting, no code fences, just the raw JSON object):
{
  "is_hospital_bill": boolean,
  "detected_document_type": "String (e.g. 'Hospital Statement of Account', 'Summary Statement of Account', 'Non-medical photo', 'Restaurant receipt', 'Unreadable image')",
  "rejection_reason": "String or null",
  "hospital_name": "String",
  "facility_ownership": "government" | "private",
  "encounter_type": "inpatient" | "outpatient" | "unknown",
  "patient_name": "String or null",
  "patient_age": "number or null",
  "admission_date": "YYYY-MM-DD or string or null",
  "discharge_date": "YYYY-MM-DD or string or null",
  "statement_number": "String or null",
  "case_rate_codes_detected": ["String"],
  "primary_diagnosis": "String or null",
  "diagnosis_or_procedure": "String or null",
  "is_senior_or_pwd": boolean,
  "statutory_discount_type": "regular" | "senior" | "pwd",
  "line_items": [
    {
      "id": "item-1",
      "description": "String",
      "category": "Drugs/Medicines" | "Medical Supplies" | "Laboratory/Diagnostics" | "Room & Board" | "Operating Room" | "Professional Fees" | "Miscellaneous",
      "quantity": number,
      "unit_price": number,
      "total_amount": number,
      "philhealth_deducted": number,
      "discount_applied": number,
      "courtesy_discount": number,
      "balance": number,
      "is_vat_exempt": boolean
    }
  ],
  "gross_total": number,
  "philhealth_total": number,
  "senior_pwd_discount_total": number,
  "non_statutory_discount_total": number,
  "cash_or_hmo_payments_total": number,
  "net_balance_due": number
}
`;

export interface GeminiVisionOptions {
  base64Data: string;
  mimeType: string;
  promptOverride?: string;
}

export const GEMINI_REQUEST_TIMEOUT_MS = 25_000;
const RETRYABLE_GEMINI_STATUSES = new Set([429, 503]);
const GEMINI_RETRY_BACKOFF_MS = [800, 1600] as const;

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Executes a Gemini REST API `fetch` with a hard 25s timeout (`AbortSignal.timeout`)
 * and brief exponential backoff (800ms -> 1600ms) on transient 429 / 503 responses
 * before letting the caller fall back to the next model in `GEMINI_FLASH_MODELS`.
 */
export async function fetchGeminiWithRetry(
  endpoint: string,
  init: Omit<RequestInit, "signal">,
  timeoutMs = GEMINI_REQUEST_TIMEOUT_MS
): Promise<Response> {
  let lastResponse: Response | null = null;

  for (let attempt = 0; attempt <= GEMINI_RETRY_BACKOFF_MS.length; attempt++) {
    const response = await fetch(endpoint, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (response.ok) {
      return response;
    }

    lastResponse = response;

    if (
      RETRYABLE_GEMINI_STATUSES.has(response.status) &&
      attempt < GEMINI_RETRY_BACKOFF_MS.length
    ) {
      const retryAfterHeader = response.headers.get("retry-after");
      const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : NaN;
      const delayMs =
        Number.isFinite(retryAfterSec) && retryAfterSec > 0 && retryAfterSec <= 5
          ? Math.round(retryAfterSec * 1000)
          : GEMINI_RETRY_BACKOFF_MS[attempt];
      await sleepMs(delayMs);
      continue;
    }

    return response;
  }

  return lastResponse!;
}

export async function extractBillWithGemini(
  options: GeminiVisionOptions
): Promise<ExtractedBillData> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      "GEMINI_API_KEY environment variable is not configured. Please check .env.local."
    );
  }

  const models = getGeminiModelFallbackList();
  let lastError: Error | null = null;
  let firstNon404Error: Error | null = null;

  for (const model of models) {
    try {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

      const payload = {
        contents: [
          {
            parts: [
              {
                text: options.promptOverride || SYSTEM_PROMPT,
              },
              {
                inline_data: {
                  mime_type: options.mimeType,
                  data: options.base64Data,
                },
              },
            ],
          },
        ],
        generationConfig: {
          response_mime_type: "application/json",
          temperature: 0.1,
          max_output_tokens: 8192,
        },
      };

      const response = await fetchGeminiWithRetry(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        const errorBody = await response.text();
        const apiErr = new Error(
          `Gemini API error (${response.status} on ${model}): ${errorBody}`
        );
        if (response.status !== 404 && !firstNon404Error) {
          firstNon404Error = apiErr;
        }
        throw apiErr;
      }

      const json = await response.json();
      const parts: Array<{ text?: string; thought?: boolean }> =
        json.candidates?.[0]?.content?.parts || [];
      const textPart =
        parts.find(
          (p) => !p.thought && typeof p.text === "string" && p.text.trim().startsWith("{")
        ) ||
        parts.find((p) => !p.thought && typeof p.text === "string") ||
        parts[parts.length - 1];
      const rawText = textPart?.text || "";

      if (!rawText) {
        throw new Error(`No text response received from Gemini Vision model (${model}).`);
      }

      // Strip code fence wrappers or surrounding prose if present
      const cleaned = rawText
        .replace(/^```json\s*/i, "")
        .replace(/^```\s*/i, "")
        .replace(/\s*```$/i, "")
        .trim();

      const firstBrace = cleaned.indexOf("{");
      const lastBrace = cleaned.lastIndexOf("}");
      const jsonSlice =
        firstBrace !== -1 && lastBrace > firstBrace
          ? cleaned.slice(firstBrace, lastBrace + 1)
          : cleaned;

      const parsed: ExtractedBillData = JSON.parse(jsonSlice);

      // Validate and sanitize data
      return sanitizeExtractedBill(parsed);
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      // Try next model fallback
    }
  }

  throw (
    firstNon404Error ||
    lastError ||
    new Error("Failed to process bill image with Gemini.")
  );
}

/**
 * Runs Gemini Vision OCR across one or more bill pages and merges them into a
 * single `ExtractedBillData` record without dropping pages 2..N.
 */
export async function extractMultiPageBillWithGemini(
  pages: GeminiVisionOptions[]
): Promise<ExtractedBillData> {
  if (pages.length === 0) {
    throw new Error("At least one bill page is required for OCR.");
  }
  const extractedPages: ExtractedBillData[] = [];
  for (const page of pages) {
    const result = await extractBillWithGemini(page);
    extractedPages.push(result);
  }
  return mergeExtractedBills(extractedPages);
}

const DEFAULT_HOSPITAL_NAME = "Philippine Healthcare Institution";

function nonNegativeAmount(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Parses an explicit finite numeric value (preserving `0` and `"0.00"`), while
 * returning `undefined` for null, undefined, empty strings, booleans, or NaN.
 */
function parseExplicitFiniteAmount(value: unknown): number | undefined {
  if (value === null || value === undefined || typeof value === "boolean") {
    return undefined;
  }
  if (typeof value === "string") {
    const cleaned = value.replace(/[₱,\s]/g, "").trim();
    if (!cleaned) return undefined;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : undefined;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  return undefined;
}

/**
 * Deduction columns (PhilHealth, discount) are sometimes printed as negatives
 * or in parentheses; the sign is a display convention, so use the magnitude.
 */
function deductionAmount(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.abs(n) : 0;
}

function normalizeEncounterType(value: unknown): EncounterType | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().toLowerCase();
  if (!normalized) return undefined;
  if (
    normalized === "inpatient" ||
    normalized === "ipd" ||
    normalized === "confined" ||
    normalized === "admission"
  ) {
    return "inpatient";
  }
  if (
    normalized === "outpatient" ||
    normalized === "opd" ||
    normalized === "er" ||
    normalized === "ambulatory" ||
    normalized === "retail"
  ) {
    return "outpatient";
  }
  if (normalized === "unknown") {
    return "unknown";
  }
  return undefined;
}

function mergeDiagnosisText(
  existing: string | undefined,
  incoming: string | undefined
): string | undefined {
  const next = incoming?.trim();
  if (!next) return existing;
  if (!existing) return next;
  const existingNorm = existing.toLowerCase().replace(/\s+/g, " ").trim();
  const nextNorm = next.toLowerCase().replace(/\s+/g, " ").trim();
  if (existingNorm === nextNorm || existingNorm.includes(nextNorm)) {
    return existing;
  }
  if (nextNorm.includes(existingNorm)) {
    return next;
  }
  return `${existing}; ${next}`;
}

const DEPARTMENT_SUMMARY_LINE_PATTERN =
  /^\s*(?:room\s*(?:&|and)\s*board|accommodation|ward|icu|emergency\s+room|er\s+(?:charges?|fees?)|operating\s+room|delivery\s+room|or\s*\/\s*dr(?:\s+(?:charges?|fees?))?|drugs?\s*(?:&|and)\s*medicines?|pharmacy(?:\s*[-–—]\s*(?:main|inpatient|outpatient|opd))?(?:\s+(?:charges?|fees?))?|medical\s+suppl(?:y|ies)|central\s+suppl(?:y|ies)(?:\s+room)?|csr|laborator(?:y|ies)(?:\s*(?:&|and)\s*(?:diagnostics?|radiology))?|radiology|diagnostics?|imaging|professional\s+fees?|doctors?'?\s+fees?|hospital\s+charges?|ancillary(?:\s+(?:services?|charges?))?|miscellaneous(?:\s+(?:charges?|fees?))?|other\s+charges?)\s*$/i;

function isDepartmentSummaryLine(item: ExtractedLineItem): boolean {
  const qty = Math.max(1, Number(item.quantity) || 1);
  if (qty > 1) return false;
  return DEPARTMENT_SUMMARY_LINE_PATTERN.test((item.description || "").trim());
}

function hasSubsetMatching(
  values: number[],
  target: number,
  tolerance = 1
): boolean {
  const positives = values.filter((v) => v > 0).slice(0, 16);
  if (positives.length === 0) return false;

  const dfs = (index: number, currentSum: number, count: number): boolean => {
    if (count > 0 && Math.abs(currentSum - target) <= tolerance) {
      return true;
    }
    if (index >= positives.length || currentSum > target + tolerance) {
      return false;
    }
    return (
      dfs(index + 1, round2(currentSum + positives[index]), count + 1) ||
      dfs(index + 1, currentSum, count)
    );
  };

  return dfs(0, 0, 0);
}

interface CreditBucketInput {
  explicit: number;
  rows: number[];
}

function reconcileCreditTotals(
  buckets: {
    statutory: CreditBucketInput;
    philhealth: CreditBucketInput;
    payment: CreditBucketInput;
  },
  grossTotal: number,
  explicitNetBalance: number | undefined
): { statutory: number; philhealth: number; payment: number } {
  type BucketKey = keyof typeof buckets;
  const keys: BucketKey[] = ["statutory", "philhealth", "payment"];
  const candidates: Record<BucketKey, number[]> = {
    statutory: [],
    philhealth: [],
    payment: [],
  };
  const fallbackChoice: Record<BucketKey, number> = {
    statutory: 0,
    philhealth: 0,
    payment: 0,
  };

  for (const key of keys) {
    const explicit = Math.max(0, round2(buckets[key].explicit));
    const positiveRows = buckets[key].rows.filter((v) => v > 0);
    const rowsSum = round2(positiveRows.reduce((s, v) => s + v, 0));

    if (explicit <= 0) {
      candidates[key] = [rowsSum];
      fallbackChoice[key] = rowsSum;
    } else if (rowsSum <= 0) {
      candidates[key] = [explicit];
      fallbackChoice[key] = explicit;
    } else if (Math.abs(explicit - rowsSum) <= 1) {
      // Header and extracted credit rows represent the exact same credit — do not double-count.
      const unified = Math.max(explicit, rowsSum);
      candidates[key] = [unified];
      fallbackChoice[key] = unified;
    } else if (
      rowsSum > explicit + 1 &&
      hasSubsetMatching(positiveRows, explicit, 1)
    ) {
      // Header captured a subset of the credit rows (e.g. header=SC Discount, rows=[SC Discount, VAT Exemption]).
      candidates[key] = [rowsSum];
      fallbackChoice[key] = rowsSum;
    } else {
      // Ambiguous: header and credit rows have distinct non-matching amounts.
      // Candidates: keep header alone (rows were already folded into header) vs. add header + rows.
      const combined = round2(explicit + rowsSum);
      const opts = [explicit, combined];
      if (rowsSum > explicit + 1) {
        opts.push(rowsSum);
      }
      candidates[key] = Array.from(new Set(opts));
      // Without a reconciling printed balance, keep distinct credits unless combining exceeds gross_total.
      fallbackChoice[key] =
        grossTotal <= 0 || combined <= grossTotal + 1
          ? combined
          : Math.max(explicit, rowsSum);
    }
  }

  const anyAmbiguous = keys.some((k) => candidates[k].length > 1);
  if (!anyAmbiguous) {
    return {
      statutory: fallbackChoice.statutory,
      philhealth: fallbackChoice.philhealth,
      payment: fallbackChoice.payment,
    };
  }

  // When an explicit printed `net_balance_due` and `gross_total` are present, use the
  // statement's own arithmetic equation (`gross - statutory - philhealth - payments ≈ net`)
  // to decide whether credit rows were already included in header totals or omitted from them.
  if (explicitNetBalance !== undefined && grossTotal > 0) {
    const reconcileTolerance = Math.max(2, round2(grossTotal * 0.005));
    let bestCombo: {
      statutory: number;
      philhealth: number;
      payment: number;
      err: number;
      totalDeductions: number;
    } | null = null;

    for (const s of candidates.statutory) {
      for (const p of candidates.philhealth) {
        for (const c of candidates.payment) {
          const totalDeductions = round2(s + p + c);
          const computedNet = round2(grossTotal - totalDeductions);
          const err = Math.abs(computedNet - explicitNetBalance);
          if (
            !bestCombo ||
            err < bestCombo.err - 0.01 ||
            (Math.abs(err - bestCombo.err) <= 0.01 &&
              totalDeductions < bestCombo.totalDeductions)
          ) {
            bestCombo = {
              statutory: s,
              philhealth: p,
              payment: c,
              err,
              totalDeductions,
            };
          }
        }
      }
    }

    if (bestCombo && bestCombo.err <= reconcileTolerance) {
      return {
        statutory: bestCombo.statutory,
        philhealth: bestCombo.philhealth,
        payment: bestCombo.payment,
      };
    }
  }

  return {
    statutory: fallbackChoice.statutory,
    philhealth: fallbackChoice.philhealth,
    payment: fallbackChoice.payment,
  };
}

/**
 * Clamps unrecognized negative charge amounts to ₱0.00. Recognized SOA credit
 * rows (PhilHealth, Senior/PWD discount, payments) are already routed into the
 * header totals by `sanitizeExtractedBill`, so a remaining negative charge line
 * is an OCR artifact or unlabeled reversal and must never reduce or inflate totals.
 * Deduction columns keep their magnitude.
 */
export function clampLineItemAmounts(
  item: ExtractedLineItem
): ExtractedLineItem {
  return {
    ...item,
    quantity: Math.max(1, Number(item.quantity) || 1),
    unit_price: nonNegativeAmount(item.unit_price),
    total_amount: nonNegativeAmount(item.total_amount),
    philhealth_deducted: deductionAmount(item.philhealth_deducted),
    discount_applied: deductionAmount(item.discount_applied),
    ...(item.balance !== undefined && item.balance !== null
      ? { balance: nonNegativeAmount(item.balance) }
      : {}),
  };
}

/** Normalized description + quantity + unit price + total used to spot repeated lines across pages. */
export function lineItemDedupKey(item: ExtractedLineItem): string {
  const description = String(item.description || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  const quantity = Math.max(1, Number(item.quantity) || 1);
  const unitPrice = nonNegativeAmount(item.unit_price).toFixed(2);
  const total = nonNegativeAmount(item.total_amount).toFixed(2);
  return `${description}|${quantity}|${unitPrice}|${total}`;
}

/**
 * Returns the length of the longest block where the tail of `previous` equals
 * the head of `current` (the overlap produced by consecutive camera shots).
 */
export function countContiguousOverlap(
  previous: string[],
  current: string[]
): number {
  const max = Math.min(previous.length, current.length);
  for (let k = max; k > 0; k--) {
    let matches = true;
    for (let i = 0; i < k; i++) {
      if (previous[previous.length - k + i] !== current[i]) {
        matches = false;
        break;
      }
    }
    if (matches) return k;
  }
  return 0;
}

/**
 * Merges per-page `ExtractedBillData` results into one combined statement.
 * Page 2+ line item IDs are prefixed (`page2-item-1`, `page3-item-1`, ...) so
 * line IDs never collide across pages and Audit Studio overrides stay uniquely keyed.
 */
export function mergeExtractedBills(
  pages: ExtractedBillData[]
): ExtractedBillData {
  if (pages.length === 0) {
    return sanitizeExtractedBill({});
  }
  if (pages.length === 1) {
    return pages[0];
  }

  const anyHospitalBill = pages.some((p) => p.is_hospital_bill !== false);
  const activePages = anyHospitalBill
    ? pages.filter((p) => p.is_hospital_bill !== false)
    : pages;

  if (activePages.length === 1) {
    return activePages[0];
  }

  const codeSet = new Set<string>();
  const addCode = (raw: string) => {
    const normalized = normalizeCaseRateCode(raw);
    if (!normalized) return;
    const key = normalized.toUpperCase();
    for (const existing of codeSet) {
      if (existing.toUpperCase() === key) return;
    }
    codeSet.add(normalized);
  };

  let hospitalName = DEFAULT_HOSPITAL_NAME;
  let facilityOwnership: FacilityOwnership | undefined;
  let encounterType: EncounterType | undefined;
  let patientName: string | undefined;
  let patientAge: number | undefined;
  let admissionDate: string | undefined;
  let dischargeDate: string | undefined;
  let statementDate: string | undefined;
  let statementNumber: string | undefined;
  let primaryDiagnosis: string | undefined;
  let diagnosisOrProcedure: string | undefined;
  let isSeniorOrPwd = false;
  let statutoryDiscountType: StatutoryDiscountType = "regular";

  // Pre-clean per-page line items (strip any leaked non-chargeable summary/subtotal or zero-amount header/diagnosis rows)
  const allPageDiagnoses = activePages.flatMap((p) => [
    p.primary_diagnosis,
    p.diagnosis_or_procedure,
  ]);
  const cleanedPerPageItems: ExtractedLineItem[][] = activePages.map((page) =>
    (Array.isArray(page.line_items) ? page.line_items : [])
      .filter((rawItem) => {
        const desc = String(rawItem?.description || "").trim();
        if (isNonChargeableSoaRow(desc)) return false;
        if (
          isZeroAmountHeaderOrDiagnosisRow(desc, rawItem, ...allPageDiagnoses)
        ) {
          return false;
        }
        return true;
      })
      .map((rawItem) => clampLineItemAmounts(rawItem))
  );

  // Detect whether the first or last page is a duplicate department-level Summary Page
  // recapping the itemized pages so its lump-sum lines aren't double-counted on top of
  // itemized charges.
  let skipPageIndexForItems = -1;
  let authoritativeSummaryPage: ExtractedBillData | null = null;

  const pageItemSums = cleanedPerPageItems.map((items) =>
    round2(items.reduce((s, i) => s + i.total_amount, 0))
  );
  const pageItemCounts = cleanedPerPageItems.map((items) => items.length);

  const hasSummarySignals = (p: ExtractedBillData): boolean =>
    nonNegativeAmount(p.philhealth_total) > 0 ||
    nonNegativeAmount(p.senior_pwd_discount_total) > 0 ||
    nonNegativeAmount(p.cash_or_hmo_payments_total) > 0 ||
    parseExplicitFiniteAmount(p.net_balance_due) === 0 ||
    /summary/i.test(p.detected_document_type || "");

  const lastIdx = activePages.length - 1;
  const earlierGross = round2(
    pageItemSums.slice(0, lastIdx).reduce((s, v) => s + v, 0)
  );
  const earlierCount = pageItemCounts
    .slice(0, lastIdx)
    .reduce((s, v) => s + v, 0);
  const lastPageCandidate = activePages[lastIdx];
  const lastPageItems = cleanedPerPageItems[lastIdx];
  const lastPageItemsGross = pageItemSums[lastIdx];

  if (
    earlierGross > 0 &&
    lastPageItems.length > 0 &&
    lastPageItems.length < earlierCount &&
    lastPageItems.every(isDepartmentSummaryLine) &&
    hasSummarySignals(lastPageCandidate) &&
    Math.abs(lastPageItemsGross - earlierGross) <=
      Math.max(2, earlierGross * 0.02) &&
    Math.abs(nonNegativeAmount(lastPageCandidate.gross_total) - earlierGross) <=
      Math.max(2, earlierGross * 0.02)
  ) {
    skipPageIndexForItems = lastIdx;
    authoritativeSummaryPage = lastPageCandidate;
  } else {
    const restGross = round2(
      pageItemSums.slice(1).reduce((s, v) => s + v, 0)
    );
    const restCount = pageItemCounts.slice(1).reduce((s, v) => s + v, 0);
    const firstPageCandidate = activePages[0];
    const firstPageItems = cleanedPerPageItems[0];
    const firstPageItemsGross = pageItemSums[0];

    if (
      restGross > 0 &&
      firstPageItems.length > 0 &&
      firstPageItems.length < restCount &&
      firstPageItems.every(isDepartmentSummaryLine) &&
      hasSummarySignals(firstPageCandidate) &&
      Math.abs(firstPageItemsGross - restGross) <=
        Math.max(2, restGross * 0.02) &&
      Math.abs(nonNegativeAmount(firstPageCandidate.gross_total) - restGross) <=
        Math.max(2, restGross * 0.02)
    ) {
      skipPageIndexForItems = 0;
      authoritativeSummaryPage = firstPageCandidate;
    }
  }

  const mergedItems: ExtractedLineItem[] = [];
  let previousPageKeys: string[] = [];
  let duplicateGross = 0;
  let duplicatePhilhealth = 0;
  let duplicateDiscount = 0;

  activePages.forEach((page, pageIndex) => {
    const pageNum = pageIndex + 1;
    const hasRealHospitalName = Boolean(
      page.hospital_name && page.hospital_name !== DEFAULT_HOSPITAL_NAME
    );
    if (hospitalName === DEFAULT_HOSPITAL_NAME && hasRealHospitalName) {
      hospitalName = page.hospital_name;
    }
    if (
      page.facility_ownership === "government" ||
      (!facilityOwnership &&
        hasRealHospitalName &&
        page.facility_ownership === "private")
    ) {
      facilityOwnership = page.facility_ownership;
    }
    const pageEncounter = normalizeEncounterType(page.encounter_type);
    if (pageEncounter) {
      if (
        !encounterType ||
        encounterType === "unknown" ||
        pageEncounter === "inpatient"
      ) {
        encounterType = pageEncounter;
      }
    }
    if (!patientName && page.patient_name) patientName = page.patient_name;
    if (patientAge === undefined) {
      if (
        typeof page.patient_age === "number" &&
        Number.isFinite(page.patient_age) &&
        page.patient_age >= 0 &&
        page.patient_age <= 120
      ) {
        patientAge = Math.floor(page.patient_age);
      } else {
        patientAge = parsePatientAge(page.patient_name);
      }
    }
    if (!admissionDate && page.admission_date)
      admissionDate = page.admission_date;
    if (!dischargeDate && page.discharge_date)
      dischargeDate = page.discharge_date;
    if (!statementDate && page.statement_date)
      statementDate = page.statement_date;
    if (!statementNumber && page.statement_number)
      statementNumber = page.statement_number;

    primaryDiagnosis = mergeDiagnosisText(
      primaryDiagnosis,
      page.primary_diagnosis
    );
    diagnosisOrProcedure = mergeDiagnosisText(
      diagnosisOrProcedure,
      page.diagnosis_or_procedure
    );

    if (page.is_senior_or_pwd) isSeniorOrPwd = true;
    if (
      statutoryDiscountType === "regular" &&
      (page.statutory_discount_type === "senior" ||
        page.statutory_discount_type === "pwd")
    ) {
      statutoryDiscountType = page.statutory_discount_type;
      isSeniorOrPwd = true;
    }

    for (const code of page.case_rate_codes_detected || []) {
      addCode(code);
    }
    for (const extractedCode of extractCaseRateCodesFromText(
      page.primary_diagnosis,
      page.diagnosis_or_procedure
    )) {
      addCode(extractedCode);
    }

    if (pageIndex === skipPageIndexForItems) {
      return;
    }

    const pageItems = cleanedPerPageItems[pageIndex];
    // Overlapping camera shots repeat the tail of the previous page at the head
    // of this page. Skip that contiguous overlap block so charges aren't double-counted.
    const pageKeys = pageItems.map(lineItemDedupKey);
    const overlap = countContiguousOverlap(previousPageKeys, pageKeys);
    previousPageKeys = pageKeys;

    pageItems.forEach((item, itemIdx) => {
      if (itemIdx < overlap) {
        duplicateGross += item.total_amount;
        duplicatePhilhealth += item.philhealth_deducted || 0;
        duplicateDiscount += item.discount_applied || 0;
        return;
      }
      const itemId =
        pageNum === 1
          ? `item-${itemIdx + 1}`
          : `page${pageNum}-item-${itemIdx + 1}`;
      mergedItems.push({
        ...item,
        id: itemId,
        category: resolveBillingCategory(
          item.description,
          sanitizeCategory(item.category)
        ),
        is_vat_exempt:
          Boolean(item.is_vat_exempt) ||
          detectVatExemptFromDescription(item.description),
      });
    });
  });

  if (statutoryDiscountType === "regular" && isSeniorOrPwd) {
    statutoryDiscountType = "senior";
  }

  const combinedItemsGross = round2(
    mergedItems.reduce((sum, item) => sum + item.total_amount, 0)
  );
  const lastPage = activePages[activePages.length - 1];

  // Determine whether we have an authoritative cumulative summary page
  // (detected cover/trailing summary page, or final page carrying cumulative grand total,
  // or summary-only multi-page bill with zero line items).
  const lastPageHasGrandTotal =
    nonNegativeAmount(lastPage.gross_total) >= combinedItemsGross * 0.9 &&
    combinedItemsGross > 0;
  const summaryOnlyBill =
    combinedItemsGross === 0 &&
    activePages.some((p) => nonNegativeAmount(p.gross_total) > 0);
  const summaryPage =
    authoritativeSummaryPage ??
    (lastPageHasGrandTotal
      ? lastPage
      : summaryOnlyBill
        ? [...activePages]
            .reverse()
            .find((p) => nonNegativeAmount(p.gross_total) > 0) ?? lastPage
        : null);

  const nonStatutoryDiscountTotal = summaryPage
    ? Math.max(
        nonNegativeAmount(summaryPage.non_statutory_discount_total),
        round2(
          mergedItems.reduce(
            (sum, item) => sum + (item.courtesy_discount || 0),
            0
          )
        )
      )
    : Math.max(
        round2(
          mergedItems.reduce(
            (sum, item) => sum + (item.courtesy_discount || 0),
            0
          )
        ),
        round2(
          activePages.reduce(
            (sum, p) => sum + nonNegativeAmount(p.non_statutory_discount_total),
            0
          )
        )
      );

  const grossTotal = summaryPage
    ? nonNegativeAmount(summaryPage.gross_total)
    : Math.max(
        combinedItemsGross,
        round2(
          activePages.reduce(
            (sum, p) => sum + nonNegativeAmount(p.gross_total),
            0
          ) - duplicateGross
        )
      );

  const philhealthTotal = summaryPage
    ? nonNegativeAmount(summaryPage.philhealth_total) ||
      Math.max(...activePages.map((p) => nonNegativeAmount(p.philhealth_total)))
    : Math.max(
        round2(
          mergedItems.reduce(
            (sum, item) => sum + (item.philhealth_deducted || 0),
            0
          )
        ),
        round2(
          activePages.reduce(
            (sum, p) => sum + nonNegativeAmount(p.philhealth_total),
            0
          ) - duplicatePhilhealth
        )
      );

  const seniorDiscountTotal = summaryPage
    ? nonNegativeAmount(summaryPage.senior_pwd_discount_total) ||
      Math.max(
        ...activePages.map((p) =>
          nonNegativeAmount(p.senior_pwd_discount_total)
        )
      )
    : Math.max(
        round2(
          mergedItems.reduce(
            (sum, item) => sum + (item.discount_applied || 0),
            0
          )
        ),
        round2(
          activePages.reduce(
            (sum, p) => sum + nonNegativeAmount(p.senior_pwd_discount_total),
            0
          ) - duplicateDiscount
        )
      );

  const cashPaymentsTotal = summaryPage
    ? nonNegativeAmount(summaryPage.cash_or_hmo_payments_total) ||
      Math.max(
        ...activePages.map((p) =>
          nonNegativeAmount(p.cash_or_hmo_payments_total)
        )
      )
    : round2(
        activePages.reduce(
          (sum, p) => sum + nonNegativeAmount(p.cash_or_hmo_payments_total),
          0
        )
      );

  // Preserve explicit `0` `net_balance_due` on the authoritative summary page (or footer-only
  // final page carrying explicit deductions/balance), without clobbering `0` via falsy `||`.
  const explicitSummaryNet = summaryPage
    ? parseExplicitFiniteAmount(summaryPage.net_balance_due)
    : cleanedPerPageItems[lastIdx].length === 0 && hasSummarySignals(lastPage)
      ? parseExplicitFiniteAmount(lastPage.net_balance_due)
      : undefined;

  const netBalanceDue =
    explicitSummaryNet !== undefined
      ? Math.max(0, explicitSummaryNet)
      : Math.max(
          0,
          round2(
            grossTotal -
              philhealthTotal -
              seniorDiscountTotal -
              nonStatutoryDiscountTotal -
              cashPaymentsTotal
          )
        );

  const firstDocType = activePages.find(
    (p) => p.detected_document_type
  )?.detected_document_type;
  const firstRejectionReason =
    pages.find((p) => p.rejection_reason)?.rejection_reason ?? null;

  const resolvedDiagnosisOrProc = diagnosisOrProcedure ?? primaryDiagnosis;

  return {
    is_hospital_bill: anyHospitalBill,
    ...(firstDocType ? { detected_document_type: firstDocType } : {}),
    rejection_reason: anyHospitalBill ? null : firstRejectionReason,
    hospital_name: hospitalName,
    facility_ownership:
      facilityOwnership ??
      inferFacilityOwnershipFromHospitalName(hospitalName),
    ...(encounterType ? { encounter_type: encounterType } : {}),
    patient_name: patientName,
    ...(patientAge !== undefined ? { patient_age: patientAge } : {}),
    admission_date: admissionDate,
    discharge_date: dischargeDate,
    ...(statementDate ? { statement_date: statementDate } : {}),
    statement_number: statementNumber,
    case_rate_codes_detected: Array.from(codeSet),
    ...(primaryDiagnosis ? { primary_diagnosis: primaryDiagnosis } : {}),
    diagnosis_or_procedure: resolvedDiagnosisOrProc,
    is_senior_or_pwd: isSeniorOrPwd,
    statutory_discount_type: statutoryDiscountType,
    line_items: mergedItems,
    gross_total: grossTotal,
    philhealth_total: philhealthTotal,
    senior_pwd_discount_total: seniorDiscountTotal,
    ...(nonStatutoryDiscountTotal > 0
      ? { non_statutory_discount_total: nonStatutoryDiscountTotal }
      : {}),
    ...(cashPaymentsTotal > 0
      ? { cash_or_hmo_payments_total: cashPaymentsTotal }
      : {}),
    net_balance_due: netBalanceDue,
  };
}

const EXPLICIT_SENIOR_TEXT_PATTERN =
  /\b(senior(\s+citizens?)?|osca|sc[\s#-]*\d|ra\s*9994)\b/i;
const EXPLICIT_PWD_TEXT_PATTERN =
  /\b(pwd(\s*id)?|persons?\s+with\s+disabilit(?:y|ies)|pdao|ra\s*10754)\b/i;

export function sanitizeExtractedBill(
  data: Partial<ExtractedBillData>
): ExtractedBillData {
  const rawRec = data as Record<string, unknown>;
  const statutoryCreditRows: number[] = [];
  const philhealthCreditRows: number[] = [];
  const paymentCreditRows: number[] = [];
  let hasSeniorCreditRow = false;
  let hasPwdCreditRow = false;

  const rawItems = Array.isArray(data.line_items) ? data.line_items : [];
  const chargeableRawItems: ExtractedLineItem[] = [];

  for (const rawItem of rawItems) {
    if (!rawItem || typeof rawItem !== "object") continue;
    const description = String(
      rawItem?.description || "Unspecified Medical Charge"
    ).trim();
    const creditKind = classifySoaCreditRow(description);
    if (creditKind === "statutory_discount") {
      if (EXPLICIT_PWD_TEXT_PATTERN.test(description)) {
        hasPwdCreditRow = true;
      }
      if (EXPLICIT_SENIOR_TEXT_PATTERN.test(description)) {
        hasSeniorCreditRow = true;
      }
      const rawAmount = Math.abs(
        Number(rawItem?.total_amount) ||
          Number(rawItem?.unit_price) ||
          Number(rawItem?.discount_applied) ||
          Number(rawItem?.balance) ||
          0
      );
      if (rawAmount > 0) statutoryCreditRows.push(rawAmount);
      continue;
    }
    if (creditKind === "philhealth") {
      const rawAmount = Math.abs(
        Number(rawItem?.total_amount) ||
          Number(rawItem?.unit_price) ||
          Number(rawItem?.philhealth_deducted) ||
          Number(rawItem?.balance) ||
          0
      );
      if (rawAmount > 0) philhealthCreditRows.push(rawAmount);
      continue;
    }
    if (creditKind === "payment") {
      const rawAmount = Math.abs(
        Number(rawItem?.total_amount) ||
          Number(rawItem?.unit_price) ||
          Number(rawItem?.balance) ||
          0
      );
      if (rawAmount > 0) paymentCreditRows.push(rawAmount);
      continue;
    }
    if (isNonChargeableSoaRow(description)) {
      continue;
    }
    if (
      isZeroAmountHeaderOrDiagnosisRow(
        description,
        rawItem,
        data.primary_diagnosis,
        data.diagnosis_or_procedure
      )
    ) {
      continue;
    }
    chargeableRawItems.push(rawItem);
  }

  const rawPatientAge = parseExplicitFiniteAmount(
    data.patient_age ?? rawRec.patientAge
  );
  const patientAge =
    rawPatientAge !== undefined && rawPatientAge >= 0 && rawPatientAge <= 120
      ? Math.floor(rawPatientAge)
      : parsePatientAge(data.patient_name);

  const rawDiscountTypePre = String(
    data.statutory_discount_type || ""
  ).toLowerCase();
  const hasExplicitSeniorPatientCue = EXPLICIT_SENIOR_TEXT_PATTERN.test(
    String(data.patient_name || "")
  );
  const hasExplicitSeniorLineCue =
    hasSeniorCreditRow ||
    chargeableRawItems.some((item) =>
      EXPLICIT_SENIOR_TEXT_PATTERN.test(String(item?.description || ""))
    );
  const hasExplicitPwdCue =
    rawDiscountTypePre === "pwd" ||
    hasPwdCreditRow ||
    EXPLICIT_PWD_TEXT_PATTERN.test(String(data.patient_name || "")) ||
    chargeableRawItems.some((item) =>
      EXPLICIT_PWD_TEXT_PATTERN.test(String(item?.description || ""))
    );
  const isUnderageForSenior =
    patientAge !== undefined &&
    patientAge < 60 &&
    !hasExplicitPwdCue &&
    !hasExplicitSeniorPatientCue &&
    !hasExplicitSeniorLineCue &&
    statutoryCreditRows.length === 0;

  let lineCourtesyDiscountSum = 0;
  let alreadyNetCourtesySum = 0;

  const lineItems: ExtractedLineItem[] = chargeableRawItems.map(
    (item, index) => {
      const description = String(
        item.description || "Unspecified Medical Charge"
      ).trim();
      const rawItemRec = item as unknown as Record<string, unknown>;
      let explicitLineDiscount = deductionAmount(
        Number(item.discount_applied) ||
          Number(rawItemRec.explicitLineDiscount) ||
          Number(rawItemRec.explicit_line_discount) ||
          0
      );
      let courtesyDiscount = deductionAmount(
        parseExplicitFiniteAmount(
          item.courtesy_discount ?? rawItemRec.courtesyDiscount
        ) ?? 0
      );
      let originalGrossAmount = parseExplicitFiniteAmount(
        item.original_gross_amount ?? rawItemRec.originalGrossAmount
      );
      let alreadyNetDiscount = Boolean(item.already_net_discount);
      const quantity = Math.max(1, Number(item.quantity) || 1);
      let rawUnitPrice = nonNegativeAmount(item.unit_price);
      const explicitTotal = parseExplicitFiniteAmount(item.total_amount);
      let totalAmount =
        explicitTotal !== undefined
          ? Math.max(0, explicitTotal)
          : round2(rawUnitPrice * quantity);
      const philhealthDeducted = deductionAmount(item.philhealth_deducted);
      let explicitBalance = parseExplicitFiniteAmount(item.balance);

      // Detect inline non-statutory courtesy discounts (e.g., "Professional fee - Php 170,000 less discount" -> 110,000).
      // Keep `total_amount` at the printed net line amount (₱110,000) so line items and `gross_total`
      // match the printed SOA (₱350,000), while recording `original_gross_amount` (₱170,000) and
      // `courtesy_discount` (₱60,000) with `already_net_discount: true` so it is never subtracted twice.
      const netReference =
        explicitBalance !== undefined &&
        explicitBalance > 0 &&
        explicitBalance < totalAmount
          ? explicitBalance
          : totalAmount;
      const parsedCourtesy = parseInlineCourtesyDiscount(
        description,
        netReference
      );
      if (parsedCourtesy.isCourtesy) {
        if (
          parsedCourtesy.originalGross !== undefined &&
          parsedCourtesy.courtesyDiscount !== undefined
        ) {
          courtesyDiscount = parsedCourtesy.courtesyDiscount;
          originalGrossAmount = parsedCourtesy.originalGross;
          alreadyNetDiscount = true;
          // Normalize `total_amount` to the printed net amount (e.g. 110,000) even if OCR put 170,000
          const expectedNet = round2(
            parsedCourtesy.originalGross - courtesyDiscount
          );
          if (
            Math.abs(totalAmount - parsedCourtesy.originalGross) <= 1 &&
            explicitBalance !== undefined &&
            Math.abs(explicitBalance - expectedNet) <= 1
          ) {
            totalAmount = expectedNet;
            rawUnitPrice =
              quantity > 0 ? round2(totalAmount / quantity) : totalAmount;
          } else if (Math.abs(totalAmount - expectedNet) <= 1) {
            explicitBalance =
              explicitBalance !== undefined
                ? Math.min(explicitBalance, totalAmount)
                : totalAmount;
            rawUnitPrice =
              quantity > 0 ? round2(totalAmount / quantity) : totalAmount;
          }
          // If OCR mistakenly mirrored the courtesy discount into statutory `discount_applied`, clear it
          if (
            explicitLineDiscount > 0 &&
            (Math.abs(explicitLineDiscount - courtesyDiscount) <= 1 ||
              isUnderageForSenior)
          ) {
            explicitLineDiscount = 0;
          }
        } else if (
          explicitLineDiscount > 0 &&
          (isUnderageForSenior ||
            (rawDiscountTypePre !== "pwd" && statutoryCreditRows.length === 0))
        ) {
          // Generic inline "less discount" without Senior/PWD cues is a courtesy discount
          courtesyDiscount = Math.max(courtesyDiscount, explicitLineDiscount);
          explicitLineDiscount = 0;
          const unitExt = round2(rawUnitPrice * quantity);
          if (
            totalAmount > 0 &&
            unitExt > totalAmount + 0.5 &&
            Math.abs(totalAmount + courtesyDiscount - unitExt) <= 1
          ) {
            alreadyNetDiscount = true;
            originalGrossAmount = unitExt;
            explicitBalance = totalAmount;
            rawUnitPrice =
              quantity > 0 ? round2(totalAmount / quantity) : totalAmount;
          }
        }
      } else if (
        courtesyDiscount > 0 &&
        explicitLineDiscount > 0 &&
        Math.abs(explicitLineDiscount - courtesyDiscount) <= 1
      ) {
        explicitLineDiscount = 0;
      }

      if (courtesyDiscount > 0) {
        lineCourtesyDiscountSum = round2(
          lineCourtesyDiscountSum + courtesyDiscount
        );
        if (alreadyNetDiscount) {
          alreadyNetCourtesySum = round2(
            alreadyNetCourtesySum + courtesyDiscount
          );
        }
      }

      // Guard against mixed net-in-total OCR output for statutory/PhilHealth lines:
      // if `total_amount` equals the net amount while `unit_price * quantity` equals
      // `total_amount + statutory_discount + philhealth`, restore pre-discount gross into `total_amount`.
      // (Skip for already-net courtesy lines so their printed net amount stays intact.)
      const unitExtendedGross = round2(rawUnitPrice * quantity);
      const statutoryAndPhDeductions = round2(
        explicitLineDiscount + philhealthDeducted
      );
      if (
        !alreadyNetDiscount &&
        totalAmount > 0 &&
        statutoryAndPhDeductions > 0 &&
        unitExtendedGross > totalAmount + 0.5 &&
        Math.abs(totalAmount + statutoryAndPhDeductions - unitExtendedGross) <=
          1 &&
        (explicitBalance === undefined ||
          Math.abs(explicitBalance - totalAmount) <= 1)
      ) {
        explicitBalance = totalAmount;
        totalAmount = unitExtendedGross;
      }

      const unappliedCourtesyOnLine = alreadyNetDiscount ? 0 : courtesyDiscount;
      const computedBalance =
        explicitBalance !== undefined
          ? Math.max(0, explicitBalance)
          : Math.max(
              0,
              round2(
                totalAmount -
                  philhealthDeducted -
                  explicitLineDiscount -
                  unappliedCourtesyOnLine
              )
            );

      return {
        // Ids are index-based (never model-supplied) so they are always unique;
        // Audit Studio overrides are keyed by this id.
        id: `item-${index + 1}`,
        description,
        category: resolveBillingCategory(
          description,
          sanitizeCategory(item.category)
        ),
        quantity,
        unit_price:
          rawUnitPrice ||
          (quantity > 0 ? round2(totalAmount / quantity) : totalAmount) ||
          0,
        total_amount: totalAmount,
        philhealth_deducted: philhealthDeducted,
        discount_applied: explicitLineDiscount,
        ...(originalGrossAmount !== undefined &&
        originalGrossAmount > totalAmount
          ? { original_gross_amount: originalGrossAmount }
          : {}),
        ...(courtesyDiscount > 0
          ? { courtesy_discount: courtesyDiscount }
          : {}),
        ...(alreadyNetDiscount ? { already_net_discount: true } : {}),
        balance: computedBalance,
        is_vat_exempt:
          Boolean(item.is_vat_exempt) ||
          detectVatExemptFromDescription(description),
      };
    }
  );

  const computedGross = round2(
    lineItems.reduce((acc, curr) => acc + curr.total_amount, 0)
  );
  const rawProvidedGross = nonNegativeAmount(data.gross_total);
  // Keep `gross_total` aligned with the printed SOA total payables (e.g. ₱350,000) when
  // inline courtesy discounts are already net in line items; record pre-discount gross
  // (e.g. ₱410,000) only in `pre_discount_gross_total` for secondary footnote display.
  const grossTotal =
    alreadyNetCourtesySum > 0 &&
    rawProvidedGross > 0 &&
    Math.abs(rawProvidedGross - computedGross - alreadyNetCourtesySum) <= 1
      ? computedGross
      : rawProvidedGross || computedGross;
  const preDiscountGrossTotal =
    alreadyNetCourtesySum > 0
      ? round2(grossTotal + alreadyNetCourtesySum)
      : parseExplicitFiniteAmount(data.pre_discount_gross_total);
  const explicitNetBalance = parseExplicitFiniteAmount(data.net_balance_due);

  const explicitNonStatutoryDiscount = deductionAmount(
    parseExplicitFiniteAmount(
      data.non_statutory_discount_total ?? rawRec.nonStatutoryDiscountTotal
    ) ?? 0
  );
  const resolvedNonStatutoryDiscount = Math.max(
    explicitNonStatutoryDiscount,
    lineCourtesyDiscountSum
  );
  const unappliedNonStatutoryDiscount = Math.max(
    0,
    round2(resolvedNonStatutoryDiscount - alreadyNetCourtesySum)
  );

  let explicitStatutoryCredit = deductionAmount(
    parseExplicitFiniteAmount(data.senior_pwd_discount_total) ??
      parseExplicitFiniteAmount(rawRec.existingStatutoryDiscountCredit) ??
      0
  );
  // If OCR mistakenly placed a physician/hospital courtesy discount into `senior_pwd_discount_total`
  // on a bill with no explicit Senior/PWD credit row (or for a patient aged < 60), do not treat it as statutory.
  if (
    explicitStatutoryCredit > 0 &&
    statutoryCreditRows.length === 0 &&
    resolvedNonStatutoryDiscount > 0 &&
    Math.abs(explicitStatutoryCredit - resolvedNonStatutoryDiscount) <= 1 &&
    (isUnderageForSenior ||
      (rawDiscountTypePre !== "pwd" &&
        !lineItems.some((li) => (li.discount_applied || 0) > 0)))
  ) {
    explicitStatutoryCredit = 0;
  }

  const explicitPhilhealthTotal = deductionAmount(
    parseExplicitFiniteAmount(data.philhealth_total) ??
      parseExplicitFiniteAmount(rawRec.philhealthDeductionTotal) ??
      0
  );
  const explicitPaymentsTotal = deductionAmount(
    parseExplicitFiniteAmount(data.cash_or_hmo_payments_total) ??
      parseExplicitFiniteAmount(rawRec.existingCashOrHmoPayments) ??
      0
  );

  const reconciledCredits = reconcileCreditTotals(
    {
      statutory: {
        explicit: explicitStatutoryCredit,
        rows: statutoryCreditRows,
      },
      philhealth: {
        explicit: explicitPhilhealthTotal,
        rows: philhealthCreditRows,
      },
      payment: {
        explicit: explicitPaymentsTotal,
        rows: paymentCreditRows,
      },
    },
    round2(Math.max(0, grossTotal - unappliedNonStatutoryDiscount)),
    explicitNetBalance
  );

  const resolvedStatutoryCredit = reconciledCredits.statutory;
  const resolvedPhilhealthTotal = reconciledCredits.philhealth;
  const resolvedPaymentsTotal = reconciledCredits.payment;

  const rawDiscountType = String(
    data.statutory_discount_type || ""
  ).toLowerCase();
  const statutoryDiscountType: StatutoryDiscountType =
    hasExplicitPwdCue
      ? "pwd"
      : isUnderageForSenior
        ? "regular"
        : rawDiscountType === "senior" ||
            (patientAge !== undefined && patientAge >= 60) ||
            hasExplicitSeniorPatientCue ||
            hasExplicitSeniorLineCue ||
            data.is_senior_or_pwd ||
            resolvedStatutoryCredit > 0
          ? "senior"
          : "regular";

  const rawAdmitOrProcDate =
    data.admission_date ??
    rawRec.date_of_procedure ??
    rawRec.procedure_date ??
    rawRec.dateOfProcedure;
  const normalizedAdmissionDate =
    typeof rawAdmitOrProcDate === "string" && rawAdmitOrProcDate.trim()
      ? (normalizeServiceDate(rawAdmitOrProcDate) ?? rawAdmitOrProcDate.trim())
      : undefined;
  const normalizedDischargeDate =
    typeof data.discharge_date === "string" && data.discharge_date.trim()
      ? (normalizeServiceDate(data.discharge_date) ??
        data.discharge_date.trim())
      : undefined;
  const normalizedStatementDate =
    typeof data.statement_date === "string" && data.statement_date.trim()
      ? (normalizeServiceDate(data.statement_date) ??
        data.statement_date.trim())
      : undefined;

  const hospitalName = String(
    data.hospital_name || DEFAULT_HOSPITAL_NAME
  ).trim();
  const explicitOwnership =
    data.facility_ownership === "government" ||
    data.facility_ownership === "private"
      ? data.facility_ownership
      : undefined;
  const resolvedOwnership: FacilityOwnership =
    explicitOwnership ?? inferFacilityOwnershipFromHospitalName(hospitalName);

  const encounterType = normalizeEncounterType(data.encounter_type);

  const isHospitalBill =
    typeof data.is_hospital_bill === "boolean" ? data.is_hospital_bill : true;
  const detectedDocumentType =
    typeof data.detected_document_type === "string" &&
    data.detected_document_type.trim()
      ? data.detected_document_type.trim()
      : undefined;
  const rejectionReason =
    typeof data.rejection_reason === "string" && data.rejection_reason.trim()
      ? data.rejection_reason.trim()
      : null;

  const primaryDiagnosis =
    typeof data.primary_diagnosis === "string" && data.primary_diagnosis.trim()
      ? data.primary_diagnosis.trim()
      : undefined;
  const diagnosisOrProcedure =
    typeof data.diagnosis_or_procedure === "string" &&
    data.diagnosis_or_procedure.trim()
      ? data.diagnosis_or_procedure.trim()
      : primaryDiagnosis;

  // Merge normalized explicit codes with any ICD-10 / RVS codes embedded in diagnosis text
  const codeSet = new Set<string>();
  const normalizedCodes: string[] = [];
  const pushCode = (raw: string) => {
    const normalized = normalizeCaseRateCode(raw);
    if (!normalized) return;
    const key = normalized.toUpperCase();
    if (!codeSet.has(key)) {
      codeSet.add(key);
      normalizedCodes.push(normalized);
    }
  };
  if (Array.isArray(data.case_rate_codes_detected)) {
    for (const c of data.case_rate_codes_detected) {
      pushCode(String(c));
    }
  }
  for (const extractedCode of extractCaseRateCodesFromText(
    primaryDiagnosis,
    diagnosisOrProcedure
  )) {
    pushCode(extractedCode);
  }

  const netBalanceDue =
    explicitNetBalance !== undefined
      ? Math.max(0, explicitNetBalance)
      : Math.max(
          0,
          round2(
            grossTotal -
              resolvedPhilhealthTotal -
              resolvedStatutoryCredit -
              unappliedNonStatutoryDiscount -
              resolvedPaymentsTotal
          )
        );

  return {
    is_hospital_bill: isHospitalBill,
    ...(detectedDocumentType
      ? { detected_document_type: detectedDocumentType }
      : {}),
    rejection_reason: isHospitalBill ? null : rejectionReason,
    hospital_name: hospitalName,
    facility_ownership: resolvedOwnership,
    ...(encounterType ? { encounter_type: encounterType } : {}),
    patient_name: data.patient_name
      ? String(data.patient_name).trim()
      : undefined,
    ...(patientAge !== undefined ? { patient_age: patientAge } : {}),
    admission_date: normalizedAdmissionDate,
    discharge_date: normalizedDischargeDate,
    ...(normalizedStatementDate
      ? { statement_date: normalizedStatementDate }
      : {}),
    statement_number: data.statement_number
      ? String(data.statement_number)
      : undefined,
    case_rate_codes_detected: normalizedCodes,
    ...(primaryDiagnosis ? { primary_diagnosis: primaryDiagnosis } : {}),
    diagnosis_or_procedure: diagnosisOrProcedure,
    is_senior_or_pwd: statutoryDiscountType !== "regular",
    statutory_discount_type: statutoryDiscountType,
    line_items: lineItems,
    gross_total: grossTotal,
    ...(preDiscountGrossTotal !== undefined && preDiscountGrossTotal > grossTotal
      ? { pre_discount_gross_total: preDiscountGrossTotal }
      : {}),
    philhealth_total: resolvedPhilhealthTotal,
    senior_pwd_discount_total: resolvedStatutoryCredit,
    ...(resolvedNonStatutoryDiscount > 0
      ? { non_statutory_discount_total: resolvedNonStatutoryDiscount }
      : {}),
    ...(resolvedPaymentsTotal > 0
      ? { cash_or_hmo_payments_total: resolvedPaymentsTotal }
      : {}),
    net_balance_due: netBalanceDue,
  };
}

function sanitizeCategory(cat: unknown): ExtractedLineItem["category"] {
  const validCategories: ExtractedLineItem["category"][] = [
    "Drugs/Medicines",
    "Medical Supplies",
    "Laboratory/Diagnostics",
    "Room & Board",
    "Operating Room",
    "Professional Fees",
    "Miscellaneous",
  ];

  if (
    typeof cat === "string" &&
    validCategories.includes(cat as ExtractedLineItem["category"])
  ) {
    return cat as ExtractedLineItem["category"];
  }

  const str = String(cat || "").toLowerCase();
  if (
    str.includes("drug") ||
    str.includes("med") ||
    str.includes("pharmacy")
  )
    return "Drugs/Medicines";
  if (
    str.includes("supply") ||
    str.includes("supplies") ||
    str.includes("material") ||
    str.includes("sterile") ||
    str.includes("csr")
  )
    return "Medical Supplies";
  if (
    str.includes("lab") ||
    str.includes("xray") ||
    str.includes("x-ray") ||
    str.includes("radiology") ||
    str.includes("scan") ||
    str.includes("diagnostic") ||
    str.includes("pulmonary")
  )
    return "Laboratory/Diagnostics";
  if (
    str.includes("room_and_er") ||
    str.includes("emergency") ||
    str === "er" ||
    str.includes("er fee") ||
    str.includes("room") ||
    str.includes("board") ||
    str.includes("bed") ||
    str.includes("ward") ||
    str.includes("icu")
  )
    return "Room & Board";
  if (
    str.includes("operating") ||
    str.includes("or") ||
    str.includes("dr") ||
    str.includes("delivery") ||
    str.includes("pacu")
  )
    return "Operating Room";
  if (
    str.includes("prof") ||
    str.includes("pf") ||
    str.includes("doctor") ||
    str.includes("physician") ||
    str.includes("surgeon")
  )
    return "Professional Fees";
  return "Miscellaneous";
}

