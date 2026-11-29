import type {
  ExtractedBillData,
  ExtractedLineItem,
  FacilityOwnership,
  StatutoryDiscountType,
} from "@/types/audit";
import {
  detectSoaCreditRow,
  resolveBillingCategory,
} from "./billingClassification";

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
 * (e.g., `[VX]`, `(VX)`, `VAT-Exempt`, `Non-VAT`, `Zero-Rated`, or statutory
 * TRAIN/CREATE VAT-exempt maintenance drugs for hypertension, diabetes,
 * high cholesterol, kidney disease/dialysis, cancer, TB).
 */
export function detectVatExemptFromDescription(description: string): boolean {
  if (!description) return false;
  if (
    /\b(vat[-\s]?exempt|non[-\s]?vat|zero[-\s]?rated|0%\s*vat)\b/i.test(
      description
    )
  ) {
    return true;
  }
  if (/(?:^|[\s([{-])vx(?:$|[\s)\]}.,;-])/i.test(description)) {
    return true;
  }
  if (
    /\b(losartan|amlodipine|metoprolol|telmisartan|valsartan|metformin|glimepiride|gliclazide|sitagliptin|empagliflozin|dapagliflozin|insulin|atorvastatin|rosuvastatin|simvastatin|epoetin|erythropoietin|dialysate|bicarbonate\s+dialysate|rifampicin|isoniazid|pyrazinamide|ethambutol|tamoxifen|letrozole)\b/i.test(
      description
    )
  ) {
    return true;
  }
  return false;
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
You are the BillLens PH Medical Billing Vision Engine, specialized in parsing Philippine Hospital Itemized Statements of Account (ISAs), Statements of Account (SOAs), and PhilHealth Claim Forms (CF2/CF3).

TASK:
1. FIRST classify whether the uploaded image/PDF is a genuine hospital or clinic Statement of Account (SOA), itemized inpatient/outpatient medical bill, or official hospital billing summary containing healthcare provider details and medical/hospital charges.
   - Set \`"is_hospital_bill": true\` ONLY if the document is a hospital/clinic medical bill or Statement of Account.
   - Set \`"is_hospital_bill": false\` for selfies, portraits, landscapes, random objects, non-medical receipts (groceries, restaurants, retail, utilities), memes, chat screenshots, ID cards alone, or blank/unreadable images.
   - Set \`"detected_document_type"\` to a concise label of what was actually detected (e.g. \`"Hospital Statement of Account"\`, \`"Non-medical photo"\`, \`"Restaurant receipt"\`, \`"Unreadable image"\`).
   - When \`"is_hospital_bill": false\`, set \`"rejection_reason"\` to a concise plain-English explanation, set \`"line_items": []\`, and set \`"gross_total": 0\`. When \`true\`, set \`"rejection_reason": null\`.
2. If \`is_hospital_bill\` is \`true\`, extract all structured billing data into valid JSON matching the exact schema specified below.

PHILIPPINE BILLING CONVENTIONS TO DETECT:
1. Hospital Header & Dates: Institution name (e.g., St. Luke's, The Medical City, Makati Medical Center, PGH, Chong Hua, provincial DOH hospitals), patient name, statement/SOA number, and PRIORITIZE extracting \`admission_date\` (YYYY-MM-DD) alongside \`discharge_date\` (YYYY-MM-DD) because PhilHealth circular rates depend on the exact date of admission.
   - Infer \`facility_ownership\`: set \`"government"\` ONLY if the header clearly identifies a DOH, LGU, provincial, district, municipal, city, regional, or public/state hospital (e.g., PGH, Ospital ng Maynila, Provincial Hospital, DOH Regional Medical Center). Otherwise set \`"private"\` (e.g., Inc., Corporation, Doctors Hospital, Medical City, St. Luke's, or when unclear).
2. Case Codes / Diagnoses: Look for RVS codes (e.g., 47562, 44970, 93458, 59400, 59510, 90935) or ICD-10 codes (e.g., J18.9, A97.1, A09.9), or procedure names.
3. Tabular Itemized Charges:
   - Drugs and Medicines (antibiotics, IV fluids, analgesics, anesthetics)
   - Medical Supplies (gloves, syringes, drape packs, trocars, catheters, sutures, blades)
   - Laboratory / Radiology (CBC, chest x-ray, ultrasound, CT, angiogram)
   - Room and Board (ward, semi-private, private, ICU, PACU)
   - Operating Room / Delivery Room fees
   - Professional Fees (Attending physician, surgeon, anesthesiologist)
   - Miscellaneous / Administrative fees
4. Line-Level VAT Exemption (\`is_vat_exempt\`):
   - Set \`"is_vat_exempt": true\` when a line item has a \`VX\`, \`VAT-Exempt\`, \`Non-VAT\`, \`NV\`, or \`0% VAT\` marker, when its VAT column is 0.00, or when it is a statutory VAT-exempt medicine/supply under TRAIN/CREATE Law (RA 10963 / RA 11534, such as maintenance medicines for hypertension, diabetes, high cholesterol, kidney disease/dialysis, cancer, or tuberculosis). Otherwise set \`"is_vat_exempt": false\`.
   - Do NOT mark hospital/diagnostic/physician services as VAT-exempt yourself; the audit engine applies NIRC Sec. 109(G) service exemption by category.
5. STRICT CATEGORY MAPPING (hospital cost centers are NEVER "Miscellaneous"):
   - "Emergency Room", "ER", "ER Fee", "Emergency Dept", "Ward", "Room", "ICU", "Accommodation", "Room and Board" -> "Room & Board" (the hospital facility/ROOM_AND_ER bucket)
   - "Operating Room", "OR Fee", "Delivery Room", "DR Fee", "Recovery Room", "PACU", "Labor Room" -> "Operating Room"
   - "Pharmacy", "Pharmacy - Main", "Drugs", "Medicines", IV fluids -> "Drugs/Medicines"
   - "Central Supply Room", "CSR", "Medical Supplies", kits, packs, trays -> "Medical Supplies"
   - "X-Ray", "Radiology", "CT Scan", "MRI", "Ultrasound", "Laboratory", "Dept of Clinical Laboratories", "Pulmonary Section", "Respiratory", "ECG", "2D Echo", "Blood Bank" -> "Laboratory/Diagnostics"
   - "Professional Fee", doctor/surgeon/anesthesiologist fees -> "Professional Fees"
   - Use "Miscellaneous" ONLY for genuinely non-medical items (admission kit, telephone, TV, parking, certificates, administrative fees).
6. CREDITS ARE NOT LINE ITEMS (PAYMENT/CN column):
   - Rows such as "Senior Citizen Discount", "SC Discount", "PWD Discount", "12% VAT Exemption", "Less: 12% VAT Exemption", "PhilHealth", "Payment", "Partial Payment", "Deposit", "HMO", or "Guarantor" are credits. NEVER put them in \`line_items\`.
   - Put the total statutory Senior/PWD relief already granted on the SOA into \`senior_pwd_discount_total\` — if the SOA lists "20% Senior Citizen Discount" and "12% VAT Exemption" on separate lines, SUM BOTH into \`senior_pwd_discount_total\` (e.g. 5200.00 + 2785.71 = 7985.71). NEVER put a "12% VAT Exemption" line into \`cash_or_hmo_payments_total\`.
   - Put ONLY actual cash/deposit/HMO/guarantor payments into \`cash_or_hmo_payments_total\` (e.g. "Payment 4,960.00" -> 4960).
   - Put PhilHealth deductions into \`philhealth_total\`.
   - Preserve exact centavos on every deduction and balance line (never round e.g. 2,785.71 to 2,790).
   - \`gross_total\` is the CHARGES column total only (never the PAYMENT/CN total). \`net_balance_due\` is the printed BALANCE DUE exactly as shown (do not recompute it).
7. PROFESSIONAL FEES TABLE (multi-doctor PF breakdown):
   - If a separate "Professional Fees Particular" table lists doctors, read each row's \`SR/PWD DISC\` value into \`discount_applied\` and its PHILHEALTH value into \`philhealth_deducted\` for the matching Professional Fee line.
   - Do NOT add PF table rows as extra line items when the hospital particulars already contain a "Professional Fee" summary line with the same total (avoid double-counting). Skip doctors whose charges are 0.00.
8. Deductions and Subsidies:
   - PhilHealth benefit deduction (HCI fee portion, PF portion)
   - Senior Citizen (RA 9994) / PWD (RA 10754) status (set \`statutory_discount_type\` to \`"senior"\`, \`"pwd"\`, or \`"regular"\`). An age of 60+ or a "Senior Citizen Discount" credit means \`"senior"\`.
   - HMO / Health insurance coverage (Maxicare, Intellicare, Medicard, PhilCare, etc.)
   - Net balance due / out-of-pocket remaining

REQUIRED JSON OUTPUT FORMAT:
Respond with ONLY valid JSON (no markdown formatting, no code fences, just the raw JSON object):
{
  "is_hospital_bill": boolean,
  "detected_document_type": "String (e.g. 'Hospital Statement of Account', 'Non-medical photo', 'Restaurant receipt', 'Unreadable image')",
  "rejection_reason": "String or null",
  "hospital_name": "String",
  "facility_ownership": "government" | "private",
  "patient_name": "String or null",
  "admission_date": "YYYY-MM-DD or string or null",
  "discharge_date": "YYYY-MM-DD or string or null",
  "statement_number": "String or null",
  "case_rate_codes_detected": ["String"],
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
      "balance": number,
      "is_vat_exempt": boolean
    }
  ],
  "gross_total": number,
  "philhealth_total": number,
  "senior_pwd_discount_total": number,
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
 * Deduction columns (PhilHealth, discount) are sometimes printed as negatives
 * or in parentheses; the sign is a display convention, so use the magnitude.
 */
function deductionAmount(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.abs(n) : 0;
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

  const mergedItems: ExtractedLineItem[] = [];
  const codeSet = new Set<string>();

  let hospitalName = DEFAULT_HOSPITAL_NAME;
  let facilityOwnership: FacilityOwnership | undefined;
  let patientName: string | undefined;
  let admissionDate: string | undefined;
  let dischargeDate: string | undefined;
  let statementDate: string | undefined;
  let statementNumber: string | undefined;
  let diagnosisOrProcedure: string | undefined;
  let isSeniorOrPwd = false;
  let statutoryDiscountType: StatutoryDiscountType = "regular";
  let previousPageKeys: string[] = [];
  let duplicateGross = 0;
  let duplicatePhilhealth = 0;
  let duplicateDiscount = 0;

  pages.forEach((page, pageIndex) => {
    const pageNum = pageIndex + 1;
    if (
      hospitalName === DEFAULT_HOSPITAL_NAME &&
      page.hospital_name &&
      page.hospital_name !== DEFAULT_HOSPITAL_NAME
    ) {
      hospitalName = page.hospital_name;
    }
    if (
      !facilityOwnership &&
      (page.facility_ownership === "government" ||
        page.facility_ownership === "private")
    ) {
      facilityOwnership = page.facility_ownership;
    }
    if (!patientName && page.patient_name) patientName = page.patient_name;
    if (!admissionDate && page.admission_date)
      admissionDate = page.admission_date;
    if (!dischargeDate && page.discharge_date)
      dischargeDate = page.discharge_date;
    if (!statementDate && page.statement_date)
      statementDate = page.statement_date;
    if (!statementNumber && page.statement_number)
      statementNumber = page.statement_number;
    if (!diagnosisOrProcedure && page.diagnosis_or_procedure) {
      diagnosisOrProcedure = page.diagnosis_or_procedure;
    }
    if (page.is_senior_or_pwd) isSeniorOrPwd = true;
    if (
      statutoryDiscountType === "regular" &&
      (page.statutory_discount_type === "senior" ||
        page.statutory_discount_type === "pwd")
    ) {
      statutoryDiscountType = page.statutory_discount_type;
      isSeniorOrPwd = true;
    }

    for (const code of page.case_rate_codes_detected) {
      const trimmed = code.trim();
      if (trimmed) codeSet.add(trimmed);
    }

    // Overlapping camera shots repeat the tail of the previous page at the head
    // of this page. Skip that contiguous overlap block so charges aren't double-counted.
    const pageKeys = page.line_items.map(lineItemDedupKey);
    const overlap = countContiguousOverlap(previousPageKeys, pageKeys);
    previousPageKeys = pageKeys;

    page.line_items.forEach((rawItem, itemIdx) => {
      const item = clampLineItemAmounts(rawItem);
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

  const combinedItemsGross = mergedItems.reduce(
    (sum, item) => sum + item.total_amount,
    0
  );
  const lastPage = pages[pages.length - 1];

  // If the final page carries a cumulative grand total that covers the combined
  // line items, prefer the final page's summary block; otherwise sum across pages.
  const lastPageHasGrandTotal =
    lastPage.gross_total >= combinedItemsGross * 0.9 &&
    combinedItemsGross > 0;

  const grossTotal = lastPageHasGrandTotal
    ? lastPage.gross_total
    : Math.max(
        combinedItemsGross,
        pages.reduce((sum, p) => sum + p.gross_total, 0) - duplicateGross
      );

  const philhealthTotal = lastPageHasGrandTotal
    ? lastPage.philhealth_total ||
      Math.max(...pages.map((p) => p.philhealth_total))
    : Math.max(
        mergedItems.reduce(
          (sum, item) => sum + (item.philhealth_deducted || 0),
          0
        ),
        pages.reduce((sum, p) => sum + p.philhealth_total, 0) -
          duplicatePhilhealth
      );

  const seniorDiscountTotal = lastPageHasGrandTotal
    ? lastPage.senior_pwd_discount_total ||
      Math.max(...pages.map((p) => p.senior_pwd_discount_total))
    : Math.max(
        mergedItems.reduce(
          (sum, item) => sum + (item.discount_applied || 0),
          0
        ),
        pages.reduce((sum, p) => sum + p.senior_pwd_discount_total, 0) -
          duplicateDiscount
      );

  const cashPaymentsTotal = lastPageHasGrandTotal
    ? (lastPage.cash_or_hmo_payments_total ?? 0) ||
      Math.max(...pages.map((p) => p.cash_or_hmo_payments_total ?? 0))
    : pages.reduce((sum, p) => sum + (p.cash_or_hmo_payments_total ?? 0), 0);

  const netBalanceDue = lastPageHasGrandTotal
    ? lastPage.net_balance_due
    : Math.max(
        0,
        grossTotal - philhealthTotal - seniorDiscountTotal - cashPaymentsTotal
      );

  const anyHospitalBill = pages.some((p) => p.is_hospital_bill !== false);
  const firstDocType = pages.find((p) => p.detected_document_type)?.detected_document_type;
  const firstRejectionReason = pages.find((p) => p.rejection_reason)?.rejection_reason ?? null;

  return {
    is_hospital_bill: anyHospitalBill,
    ...(firstDocType ? { detected_document_type: firstDocType } : {}),
    rejection_reason: anyHospitalBill ? null : firstRejectionReason,
    hospital_name: hospitalName,
    facility_ownership:
      facilityOwnership ??
      inferFacilityOwnershipFromHospitalName(hospitalName),
    patient_name: patientName,
    admission_date: admissionDate,
    discharge_date: dischargeDate,
    ...(statementDate ? { statement_date: statementDate } : {}),
    statement_number: statementNumber,
    case_rate_codes_detected: Array.from(codeSet),
    diagnosis_or_procedure: diagnosisOrProcedure,
    is_senior_or_pwd: isSeniorOrPwd,
    statutory_discount_type: statutoryDiscountType,
    line_items: mergedItems,
    gross_total: grossTotal,
    philhealth_total: philhealthTotal,
    senior_pwd_discount_total: seniorDiscountTotal,
    ...(cashPaymentsTotal > 0
      ? { cash_or_hmo_payments_total: cashPaymentsTotal }
      : {}),
    net_balance_due: netBalanceDue,
  };
}

export function sanitizeExtractedBill(
  data: Partial<ExtractedBillData>
): ExtractedBillData {
  const rawRec = data as Record<string, unknown>;
  let creditRowStatutoryTotal = 0;
  let creditRowPhilhealthTotal = 0;
  let creditRowPaymentTotal = 0;

  const rawItems = Array.isArray(data.line_items) ? data.line_items : [];
  const chargeableRawItems: ExtractedLineItem[] = [];

  for (const rawItem of rawItems) {
    const description = String(
      rawItem?.description || "Unspecified Medical Charge"
    ).trim();
    const rawAmount = Math.abs(
      Number(rawItem?.total_amount) || Number(rawItem?.unit_price) || 0
    );
    const creditKind = detectSoaCreditRow(description);
    if (creditKind === "statutory_discount") {
      creditRowStatutoryTotal += rawAmount;
      continue;
    }
    if (creditKind === "philhealth") {
      creditRowPhilhealthTotal += rawAmount;
      continue;
    }
    if (creditKind === "payment") {
      creditRowPaymentTotal += rawAmount;
      continue;
    }
    chargeableRawItems.push(rawItem);
  }

  const lineItems: ExtractedLineItem[] = chargeableRawItems.map(
    (item, index) => {
      const description = String(
        item.description || "Unspecified Medical Charge"
      ).trim();
      const rawItemRec = item as unknown as Record<string, unknown>;
      const explicitLineDiscount = deductionAmount(
        Number(item.discount_applied) ||
          Number(rawItemRec.explicitLineDiscount) ||
          Number(rawItemRec.explicit_line_discount) ||
          0
      );
      const totalAmount = nonNegativeAmount(item.total_amount);
      const philhealthDeducted = deductionAmount(item.philhealth_deducted);
      return {
        // Ids are index-based (never model-supplied) so they are always unique;
        // Audit Studio overrides are keyed by this id.
        id: `item-${index + 1}`,
        description,
        category: resolveBillingCategory(
          description,
          sanitizeCategory(item.category)
        ),
        quantity: Math.max(1, Number(item.quantity) || 1),
        unit_price: nonNegativeAmount(item.unit_price) || totalAmount || 0,
        total_amount: totalAmount,
        philhealth_deducted: philhealthDeducted,
        discount_applied: explicitLineDiscount,
        balance:
          item.balance !== null &&
          item.balance !== undefined &&
          Number.isFinite(Number(item.balance))
            ? Math.max(0, Number(item.balance))
            : Math.max(
                0,
                totalAmount - philhealthDeducted - explicitLineDiscount
              ),
        is_vat_exempt:
          Boolean(item.is_vat_exempt) ||
          detectVatExemptFromDescription(description),
      };
    }
  );

  const computedGross = lineItems.reduce(
    (acc, curr) => acc + curr.total_amount,
    0
  );

  const explicitStatutoryCredit =
    Number(data.senior_pwd_discount_total) ||
    Number(rawRec.existingStatutoryDiscountCredit) ||
    0;
  const resolvedStatutoryCredit =
    explicitStatutoryCredit > 0
      ? explicitStatutoryCredit
      : creditRowStatutoryTotal;

  const explicitPhilhealthTotal =
    Number(data.philhealth_total) ||
    Number(rawRec.philhealthDeductionTotal) ||
    0;
  const resolvedPhilhealthTotal =
    explicitPhilhealthTotal > 0
      ? explicitPhilhealthTotal
      : creditRowPhilhealthTotal;

  const explicitPaymentsTotal =
    Number(data.cash_or_hmo_payments_total) ||
    Number(rawRec.existingCashOrHmoPayments) ||
    0;
  const resolvedPaymentsTotal =
    explicitPaymentsTotal > 0 ? explicitPaymentsTotal : creditRowPaymentTotal;

  const rawDiscountType = String(
    data.statutory_discount_type || ""
  ).toLowerCase();
  const statutoryDiscountType: StatutoryDiscountType =
    rawDiscountType === "pwd"
      ? "pwd"
      : rawDiscountType === "senior"
        ? "senior"
        : data.is_senior_or_pwd || resolvedStatutoryCredit > 0
          ? "senior"
          : "regular";

  const grossTotal = Number(data.gross_total) || computedGross;

  const hospitalName = String(
    data.hospital_name || "Philippine Healthcare Institution"
  ).trim();
  const explicitOwnership =
    data.facility_ownership === "government" ||
    data.facility_ownership === "private"
      ? data.facility_ownership
      : undefined;
  const resolvedOwnership: FacilityOwnership =
    explicitOwnership ?? inferFacilityOwnershipFromHospitalName(hospitalName);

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

  return {
    is_hospital_bill: isHospitalBill,
    ...(detectedDocumentType
      ? { detected_document_type: detectedDocumentType }
      : {}),
    rejection_reason: isHospitalBill ? null : rejectionReason,
    hospital_name: hospitalName,
    facility_ownership: resolvedOwnership,
    patient_name: data.patient_name
      ? String(data.patient_name).trim()
      : undefined,
    admission_date: data.admission_date
      ? String(data.admission_date)
      : undefined,
    discharge_date: data.discharge_date
      ? String(data.discharge_date)
      : undefined,
    ...(data.statement_date
      ? { statement_date: String(data.statement_date) }
      : {}),
    statement_number: data.statement_number
      ? String(data.statement_number)
      : undefined,
    case_rate_codes_detected: Array.isArray(data.case_rate_codes_detected)
      ? data.case_rate_codes_detected.map(String)
      : [],
    diagnosis_or_procedure: data.diagnosis_or_procedure
      ? String(data.diagnosis_or_procedure)
      : undefined,
    is_senior_or_pwd: statutoryDiscountType !== "regular",
    statutory_discount_type: statutoryDiscountType,
    line_items: lineItems,
    gross_total: grossTotal,
    philhealth_total: resolvedPhilhealthTotal,
    senior_pwd_discount_total: resolvedStatutoryCredit,
    ...(resolvedPaymentsTotal > 0
      ? { cash_or_hmo_payments_total: resolvedPaymentsTotal }
      : {}),
    net_balance_due:
      Number(data.net_balance_due) ||
      Math.max(
        0,
        grossTotal -
          resolvedPhilhealthTotal -
          resolvedStatutoryCredit -
          resolvedPaymentsTotal
      ),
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

