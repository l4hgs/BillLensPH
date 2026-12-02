import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/database.types";
import type {
  CatalogPackage,
  ExtractedLineItem,
  PackageAlias,
  StatutoryRule,
} from "@/types/audit";

type PackageRow = Database["public"]["Tables"]["philhealth_packages"]["Row"];
type AliasRow = Database["public"]["Tables"]["package_item_aliases"]["Row"];
type StatutoryRuleRow = Database["public"]["Tables"]["statutory_rules"]["Row"];

export interface PackageCatalogResult {
  packages: CatalogPackage[];
  statutoryRule?: StatutoryRule;
  statutoryRules?: StatutoryRule[];
  /** Set when the catalog could not be loaded or is empty. */
  error: string | null;
}

/**
 * Fallback matcher tokens keyed by `case_code` (contains zero peso amounts or
 * rate definitions). Used when `package_item_aliases` rows have not yet been
 * seeded in the database for a package row.
 */
const DEFAULT_CODE_ALIASES: Record<string, string[]> = {
  "47562": [
    "trocar",
    "laparoscopic cannula",
    "co2 insufflation",
    "insufflation",
    "endoclip",
    "endoscopic clip",
    "titanium clip",
    "clip applier",
    "drape pack",
    "surgical drape",
    "surgical gown",
    "suture",
    "skin closure",
    "pacu",
    "recovery room",
    "lactated ringer",
  ],
  "47600": [
    "laparotomy tray",
    "laparotomy pad",
    "retractor",
    "suction tubing",
    "suture",
    "vicryl",
    "chromic",
    "jackson pratt",
    "penrose",
    "surgical drain",
    "cefazolin",
    "pacu",
  ],
  "44970": [
    "trocar",
    "endoloop",
    "endoscopic clip",
    "co2 insufflation",
    "insufflation",
    "laparoscopic grasper",
    "laparoscopic dissector",
    "surgical drape",
    "cefazolin",
    "pacu",
    "recovery room",
  ],
  "44950": [
    "appendectomy set",
    "surgical drape",
    "surgical gown",
    "retractor",
    "suture",
    "vicryl",
    "chromic",
    "surgical gauze",
    "laparotomy pad",
    "scalpel blade",
    "suction tubing",
    "electrocautery",
    "grounding pad",
    "cefazolin",
    "metronidazole",
    "pacu",
    "recovery room",
  ],
  "93458": [
    "introducer sheath",
    "sheath",
    "judkins",
    "pigtail catheter",
    "diagnostic catheter",
    "guidewire",
    "contrast media",
    "iohexol",
    "iopamidol",
    "heparin",
    "manifold",
    "pressure line",
    "compression device",
    "tr band",
  ],
  "92920": [
    "guiding catheter",
    "guidewire",
    "ptca",
    "balloon catheter",
    "inflation device",
    "indeflator",
    "introducer sheath",
    "contrast media",
    "iohexol",
    "nitroglycerin",
    "heparin",
    "act test",
    "closure dressing",
  ],
  "59400": [
    "delivery room",
    "delivery pack",
    "episiotomy",
    "lidocaine",
    "oxytocin",
    "cord clamp",
    "suction bulb",
    "vitamin k",
    "erythromycin eye",
    "hygiene kit",
  ],
  "59510": [
    "spinal anesthesia tray",
    "spinal needle",
    "bupivacaine",
    "laparotomy drape",
    "suture",
    "oxytocin",
    "methylergometrine",
    "pacu",
  ],
  "90935": [
    "dialyzer",
    "dialysate",
    "blood tubing",
    "dialysis tubing",
    "tubing line",
    "fistula needle",
    "avf needle",
    "heparin",
    "saline flush",
    "acid concentrate",
    "bicarbonate",
    "bicarb",
    "hemodialysis kit",
    "dialysis kit",
    "dressing kit",
  ],
  "A01.0": [
    "widal",
    "typhidot",
    "salmonella",
    "blood culture",
    "stool culture",
    "cbc",
    "urinalysis",
    "fecalysis",
    "ceftriaxone",
    "ciprofloxacin",
    "azithromycin",
    "chloramphenicol",
    "paracetamol",
    "iv cannula",
    "infusion set",
    "lactated ringer",
    "normal saline",
    "oral rehydration",
  ],
  "J18.9": [
    "chest x ray",
    "chest xray",
    "cbc",
    "urinalysis",
    "sputum",
    "ceftriaxone",
    "ampicillin",
    "iv cannula",
    "infusion set",
    "oxygen",
    "salbutamol",
    "ipratropium",
    "nebulization",
  ],
  "J18.0": [
    "arterial blood gas",
    "abg",
    "serum electrolytes",
    "blood culture",
    "chest x ray",
    "infusion set",
    "microdrip",
    "high flow oxygen",
  ],
  "A97.0": [
    "cbc",
    "hematocrit",
    "platelet count",
    "ns1",
    "dengue igm",
    "iv cannula",
    "oral rehydration",
    "paracetamol",
  ],
  "A97.1": [
    "cbc",
    "hematocrit",
    "platelet count",
    "ns1",
    "dengue igm",
    "iv cannula",
    "stopcock",
    "extension tubing",
    "oral rehydration",
    "paracetamol",
  ],
  "A97.2": [
    "cbc",
    "hematocrit",
    "platelet count",
    "ns1",
    "dengue igm",
    "iv cannula",
    "stopcock",
    "extension tubing",
    "lactated ringer",
    "normal saline",
    "paracetamol",
  ],
  "N39.0": [
    "urinalysis",
    "urine culture",
    "cbc",
    "ceftriaxone",
    "cefuroxime",
    "ciprofloxacin",
    "iv cannula",
    "infusion set",
  ],
  "O80.0": [
    "delivery room",
    "delivery pack",
    "episiotomy",
    "lidocaine",
    "oxytocin",
    "cord clamp",
    "suction bulb",
    "vitamin k",
    "erythromycin eye",
    "hygiene kit",
  ],
  "O82.0": [
    "spinal anesthesia tray",
    "spinal needle",
    "bupivacaine",
    "laparotomy drape",
    "suture",
    "oxytocin",
    "methylergometrine",
    "pacu",
  ],
  "A09.9": [
    "fecalysis",
    "urinalysis",
    "normosol",
    "infusion set",
    "oral rehydration",
    "zinc",
  ],
  "58150": [
    "retractor",
    "surgical drape",
    "suture",
    "vicryl",
    "electrocautery",
    "grounding pad",
    "laparotomy sponge",
    "foley catheter",
    "urine bag",
    "pacu",
  ],
  "49505": [
    "hernia mesh",
    "polypropylene mesh",
    "prolene",
    "suture",
    "surgical drape",
    "electrosurgery",
    "spinal anesthesia tray",
    "compression bandage",
    "pacu",
  ],
  "66984": [
    "phacoemulsification",
    "phaco",
    "intraocular lens",
    "iol",
    "viscoelastic",
    "ovd",
    "balanced salt solution",
    "bss",
    "eye drape",
    "eye shield",
    "mydriatic",
  ],
  I10: [
    "ecg",
    "electrocardiogram",
    "creatinine",
    "bun",
    "blood glucose",
    "nicardipine",
    "infusion set",
    "urine protein",
  ],
  "E11.1": [
    "capillary blood glucose",
    "cbg",
    "test strip",
    "blood ketone",
    "abg",
    "serum electrolytes",
    "regular insulin",
    "potassium chloride",
    "infusion pump",
    "urinalysis",
  ],
};

const CODE_PREFIX_REGEX =
  /^(?:(?:RVS|ICD(?:-?\s*10(?:-?CM)?)?|CPT|CASE\s*RATE|ACR)\s*(?:CODE)?\s*[:#-]?\s*)+/i;

/**
 * Normalizes raw OCR/SOA case rate codes into canonical lookup variants:
 * - Strips common hospital prefixes (`RVS `, `ICD-10:`, `ICD `, `CPT `, etc.)
 * - Generates both dotted and dotless ICD-10 forms (`A01.0` <-> `A010`, `J18.9` <-> `J189`)
 */
export function normalizeCaseCodeCandidates(
  rawCodes?: ReadonlyArray<string | null | undefined>
): string[] {
  const candidates = new Set<string>();

  for (const raw of rawCodes ?? []) {
    if (typeof raw !== "string") continue;
    let cleaned = raw
      .trim()
      .replace(/^[\[(]+/, "")
      .replace(/[\]),;]+$/, "")
      .trim()
      .replace(CODE_PREFIX_REGEX, "")
      .trim()
      .toUpperCase();

    if (!cleaned) continue;

    // Collapse accidental whitespace around an ICD-10 dot (e.g. "A01 . 0" -> "A01.0")
    cleaned = cleaned.replace(
      /^([A-Z]\d{2})\s*\.\s*([A-Z0-9]{1,4})\b/,
      "$1.$2"
    );

    // Strip trailing diagnosis text if attached (e.g. "A01.0 - Typhoid fever")
    const leadingCode = cleaned.match(
      /^([A-Z]\d{2}(?:\.?[A-Z0-9]{1,4})?|\d{4,6})(?:\s*[-–—:(].*|\s+[A-Z].*)?$/
    );
    if (leadingCode) {
      cleaned = leadingCode[1];
    }

    if (!cleaned) continue;

    // Dotted ICD-10 -> include both dotted ("A01.0") and dotless ("A010")
    const dottedIcd = cleaned.match(/^([A-Z]\d{2})\.([A-Z0-9]{1,4})$/);
    if (dottedIcd) {
      candidates.add(`${dottedIcd[1]}.${dottedIcd[2]}`);
      candidates.add(`${dottedIcd[1]}${dottedIcd[2]}`);
      continue;
    }

    // Dotless ICD-10 (e.g. "A010", "J189") -> include both dotted ("A01.0") and dotless ("A010")
    const dotlessIcd = cleaned.match(/^([A-Z]\d{2})([A-Z0-9]{1,4})$/);
    if (dotlessIcd) {
      candidates.add(`${dotlessIcd[1]}.${dotlessIcd[2]}`);
      candidates.add(`${dotlessIcd[1]}${dotlessIcd[2]}`);
      continue;
    }

    candidates.add(cleaned);
  }

  return Array.from(candidates);
}

export function defaultAliasesForCode(caseCode: string): PackageAlias[] {
  const candidates = normalizeCaseCodeCandidates([caseCode]);
  for (const candidate of candidates) {
    const tokens = DEFAULT_CODE_ALIASES[candidate];
    if (tokens && tokens.length > 0) {
      return tokens.map((alias) => ({ alias, kind: "token" }));
    }
    // Allow 5-char ICD-10-CM subcodes (e.g. "A01.00") to inherit 4-char parent aliases ("A01.0")
    const parentMatch = candidate.match(/^([A-Z]\d{2}\.\d)[A-Z0-9]+$/);
    if (parentMatch) {
      const parentTokens = DEFAULT_CODE_ALIASES[parentMatch[1]];
      if (parentTokens && parentTokens.length > 0) {
        return parentTokens.map((alias) => ({ alias, kind: "token" }));
      }
    }
  }
  const direct = DEFAULT_CODE_ALIASES[caseCode.trim().toUpperCase()] ?? [];
  return direct.map((alias) => ({ alias, kind: "token" }));
}

/** Maps a `philhealth_packages` row plus its aliases to the engine's shape. */
export function toCatalogPackage(
  row: {
    case_code: string;
    procedure_keyword: string;
    hci_fee: number | string | null;
    prof_fee: number | string | null;
    total_case_rate: number | string | null;
    inclusive_items: string[] | null;
    circular_id?: string | null;
    circular_number?: string | null;
    effective_from?: string | null;
    effective_to?: string | null;
    superseded_by?: string | null;
    source_url?: string | null;
    is_verified?: boolean | null;
    is_estimated_split?: boolean | null;
    category?: string | null;
  },
  aliases?: PackageAlias[]
): CatalogPackage {
  const resolvedAliases =
    aliases && aliases.length > 0
      ? aliases
      : defaultAliasesForCode(row.case_code);

  const isAiGrounded = Boolean(row.source_url?.startsWith("ai_grounded"));
  const isVerified =
    typeof row.is_verified === "boolean" ? row.is_verified : !isAiGrounded;

  const split = reconcilePackageSplit(
    Number(row.hci_fee) || 0,
    Number(row.prof_fee) || 0,
    Number(row.total_case_rate) || 0,
    { case_code: row.case_code, is_verified: isVerified }
  );

  const resolvedCircularNumber = formatCircularNumber(
    row.circular_number,
    row.circular_id
  );
  const resolvedEstimatedSplit =
    typeof row.is_estimated_split === "boolean"
      ? row.is_estimated_split
      : split.is_estimated_split;

  return {
    code: row.case_code,
    keyword: row.procedure_keyword,
    hci_fee: split.hci_fee,
    prof_fee: split.prof_fee,
    total_rate: split.total_case_rate,
    inclusive_items: row.inclusive_items || [],
    circular_id: row.circular_id ?? undefined,
    ...(resolvedCircularNumber ? { circular_number: resolvedCircularNumber } : {}),
    effective_from: row.effective_from ?? undefined,
    effective_to: row.effective_to ?? null,
    ...(row.superseded_by !== undefined
      ? { superseded_by: row.superseded_by }
      : {}),
    source_url: row.source_url ?? null,
    is_verified: isVerified,
    ...(resolvedEstimatedSplit ? { is_estimated_split: true } : {}),
    ...(row.category
      ? {
          category: row.category as CatalogPackage["category"],
        }
      : {}),
    aliases: resolvedAliases,
  };
}

/** Backward-compatible mapper alias used by UI pages. */
export const toMatchedPackage = toCatalogPackage;

function toAlias(row: Pick<AliasRow, "alias" | "kind">): PackageAlias {
  return { alias: row.alias, kind: row.kind === "regex" ? "regex" : "token" };
}

export function toStatutoryRule(
  row: Pick<
    StatutoryRuleRow,
    | "rule_code"
    | "label"
    | "vat_divisor"
    | "discount_rate"
    | "incomplete_threshold"
    | "eligible_categories"
    | "citation"
  > & {
    circular_number?: string | null;
    effective_from?: string | null;
    effective_to?: string | null;
    superseded_by?: string | null;
  }
): StatutoryRule {
  return {
    rule_code: row.rule_code,
    label: row.label,
    vat_divisor: Number(row.vat_divisor) || 1.12,
    discount_rate: Number(row.discount_rate) || 0.2,
    incomplete_threshold: Number(row.incomplete_threshold) || 0.8,
    eligible_categories: (row.eligible_categories ??
      []) as ExtractedLineItem["category"][],
    citation: row.citation || "RA 9994 / RA 10754",
    ...(row.circular_number ? { circular_number: row.circular_number } : {}),
    ...(row.effective_from ? { effective_from: row.effective_from } : {}),
    ...(row.effective_to !== undefined
      ? { effective_to: row.effective_to }
      : {}),
    ...(row.superseded_by !== undefined
      ? { superseded_by: row.superseded_by }
      : {}),
  };
}

const MONTH_NAME_TO_NUMBER: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function formatValidIsoDate(
  year: number,
  month: number,
  day: number
): string | null {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    year < 1900 ||
    year > 2100 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return null;
  }
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * Normalizes ISO and common Philippine hospital SOA date formats
 * (`YYYY-MM-DD`, `YYYY/MM/DD`, `MM/DD/YYYY`, `MMM DD, YYYY`, `DD-MMM-YYYY`)
 * into strict `YYYY-MM-DD`. Returns `null` when invalid or unparseable.
 */
export function normalizeServiceDate(rawDate?: string | null): string | null {
  if (typeof rawDate !== "string") return null;
  const trimmed = rawDate.trim();
  if (!trimmed) return null;

  // Strip optional time / timezone suffix (e.g. "T08:30:00Z", " 10:15 AM")
  const cleaned = trimmed
    .replace(
      /(?:[T\s]+\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:\s*(?:AM|PM|Z|[+-]\d{2}:?\d{2}))?)$/i,
      ""
    )
    .trim();

  // 1. YYYY-MM-DD, YYYY/MM/DD, or YYYY.MM.DD
  const ymd = cleaned.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (ymd) {
    return formatValidIsoDate(
      Number.parseInt(ymd[1], 10),
      Number.parseInt(ymd[2], 10),
      Number.parseInt(ymd[3], 10)
    );
  }

  // 2. MM/DD/YYYY or MM-DD-YYYY (with unambiguous DD/MM/YYYY fallback if first > 12)
  const mdy = cleaned.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (mdy) {
    const first = Number.parseInt(mdy[1], 10);
    const second = Number.parseInt(mdy[2], 10);
    const year = Number.parseInt(mdy[3], 10);
    if (first > 12 && second <= 12) {
      return formatValidIsoDate(year, second, first);
    }
    return formatValidIsoDate(year, first, second);
  }

  // 3. MMM DD, YYYY / MMMM DD, YYYY / MMM. DD YYYY
  const monthFirst = cleaned.match(
    /^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/i
  );
  if (monthFirst) {
    const month = MONTH_NAME_TO_NUMBER[monthFirst[1].toLowerCase()];
    if (month) {
      return formatValidIsoDate(
        Number.parseInt(monthFirst[3], 10),
        month,
        Number.parseInt(monthFirst[2], 10)
      );
    }
  }

  // 4. DD-MMM-YYYY / DD MMM YYYY / DD-MMMM-YYYY
  const dayFirst = cleaned.match(
    /^(\d{1,2})(?:st|nd|rd|th)?[\s-]+([A-Za-z]{3,9})\.?[\s,-]+(\d{4})$/i
  );
  if (dayFirst) {
    const month = MONTH_NAME_TO_NUMBER[dayFirst[2].toLowerCase()];
    if (month) {
      return formatValidIsoDate(
        Number.parseInt(dayFirst[3], 10),
        month,
        Number.parseInt(dayFirst[1], 10)
      );
    }
  }

  return null;
}

function parseCircularRank(
  raw?: string | null
): { year: number; seq: number } | null {
  if (!raw) return null;
  const match = raw.trim().match(/(\d{4})\s*[-–/]\s*(\d+)/);
  if (!match) return null;
  return {
    year: Number.parseInt(match[1], 10),
    seq: Number.parseInt(match[2], 10),
  };
}

function compareCircularDesc(
  circA?: string | null,
  circB?: string | null
): number {
  const rankA = parseCircularRank(circA);
  const rankB = parseCircularRank(circB);
  if (rankA && rankB) {
    if (rankA.year !== rankB.year) return rankB.year - rankA.year;
    if (rankA.seq !== rankB.seq) return rankB.seq - rankA.seq;
  } else if (rankA || rankB) {
    return rankA ? -1 : 1;
  }
  return (circB ?? "").localeCompare(circA ?? "");
}

function comparePackageVersionsDesc(
  a: CatalogPackage,
  b: CatalogPackage
): number {
  const supA = Boolean(a.superseded_by && a.superseded_by.trim());
  const supB = Boolean(b.superseded_by && b.superseded_by.trim());
  if (supA !== supB) return supA ? 1 : -1;

  const verA = a.is_verified !== false;
  const verB = b.is_verified !== false;
  if (verA !== verB) return verA ? -1 : 1;

  const fromA = normalizeServiceDate(a.effective_from) ?? "0000-00-00";
  const fromB = normalizeServiceDate(b.effective_from) ?? "0000-00-00";
  if (fromA !== fromB) return fromB.localeCompare(fromA);

  const circA = formatCircularNumber(a.circular_number, a.circular_id);
  const circB = formatCircularNumber(b.circular_number, b.circular_id);
  return compareCircularDesc(circA, circB);
}

function compareStatutoryRuleVersionsDesc(
  a: StatutoryRule,
  b: StatutoryRule
): number {
  const supA = Boolean(a.superseded_by && a.superseded_by.trim());
  const supB = Boolean(b.superseded_by && b.superseded_by.trim());
  if (supA !== supB) return supA ? 1 : -1;

  const fromA = normalizeServiceDate(a.effective_from) ?? "0000-00-00";
  const fromB = normalizeServiceDate(b.effective_from) ?? "0000-00-00";
  if (fromA !== fromB) return fromB.localeCompare(fromA);

  return compareCircularDesc(a.circular_number, b.circular_number);
}

/**
 * Given multiple versioned rows in `statutory_rules`, selects the single active
 * statutory rule for `serviceDate` (ISO or common Philippine SOA date formats).
 * Falls back to the latest non-superseded version when `serviceDate` is missing
 * or outside explicit windows.
 */
export function selectStatutoryRuleForDate(
  rules: StatutoryRule[],
  serviceDate?: string,
  ruleCode = "SENIOR_PWD"
): StatutoryRule | undefined {
  if (!Array.isArray(rules) || rules.length === 0) return undefined;

  const matchingCode = rules.filter(
    (r) => (r.rule_code || "").toUpperCase() === ruleCode.toUpperCase()
  );
  const candidates = matchingCode.length > 0 ? matchingCode : rules;

  if (candidates.length === 1) {
    return candidates[0];
  }

  const parsedTarget = normalizeServiceDate(serviceDate);

  if (parsedTarget) {
    const matchingDate = candidates.filter((r) => {
      const from = normalizeServiceDate(r.effective_from) ?? "0000-00-00";
      const to = normalizeServiceDate(r.effective_to) ?? "9999-12-31";
      return from <= parsedTarget && parsedTarget <= to;
    });
    if (matchingDate.length > 0) {
      matchingDate.sort(compareStatutoryRuleVersionsDesc);
      return matchingDate[0];
    }
  }

  const fallback = [...candidates].sort(compareStatutoryRuleVersionsDesc);
  return fallback[0];
}

/**
 * Given multiple versioned rows per `case_code`, selects the single active
 * package version for each `case_code` on `serviceDate` (ISO or common
 * Philippine SOA date formats). Breaks ties deterministically by preferring
 * non-superseded, verified, latest `effective_from`, and newest circular number.
 */
export function selectActivePackagesForDate(
  packages: CatalogPackage[],
  serviceDate?: string
): CatalogPackage[] {
  const byCode = new Map<string, CatalogPackage[]>();
  for (const pkg of packages) {
    const key = pkg.code.trim().toUpperCase();
    const list = byCode.get(key) ?? [];
    list.push(pkg);
    byCode.set(key, list);
  }

  const parsedTarget = normalizeServiceDate(serviceDate);

  const selected: CatalogPackage[] = [];

  for (const versions of byCode.values()) {
    if (versions.length === 1) {
      selected.push(versions[0]);
      continue;
    }

    if (parsedTarget) {
      const matching = versions.filter((v) => {
        const from = normalizeServiceDate(v.effective_from) ?? "0000-00-00";
        const to = normalizeServiceDate(v.effective_to) ?? "9999-12-31";
        return from <= parsedTarget && parsedTarget <= to;
      });
      if (matching.length > 0) {
        matching.sort(comparePackageVersionsDesc);
        selected.push(matching[0]);
        continue;
      }
    }

    const fallback = [...versions].sort(comparePackageVersionsDesc);
    selected.push(fallback[0]);
  }

  return selected;
}

/**
 * Loads the PhilHealth package catalog with matcher aliases and statutory rules.
 * This is the single source of truth for case rates: there is no hardcoded
 * `BUILTIN_PACKAGES` fallback, so an empty table is reported clearly.
 */
export async function loadPackageCatalog(
  supabase: SupabaseClient<Database>
): Promise<PackageCatalogResult> {
  const { data: packageRows, error: packageError } = await supabase
    .from("philhealth_packages")
    .select("*");

  if (packageError) {
    return {
      packages: [],
      error: `Could not load PhilHealth packages: ${packageError.message}`,
    };
  }
  if (!packageRows || packageRows.length === 0) {
    return {
      packages: [],
      error:
        "The PhilHealth package catalog is empty. Run supabase/seeds/seed_philhealth_packages.sql before analyzing bills.",
    };
  }

  const { data: aliasRows } = await supabase
    .from("package_item_aliases")
    .select("package_id, alias, kind");

  const aliasesByPackage = new Map<string, PackageAlias[]>();
  for (const row of (aliasRows ?? []) as Array<
    Pick<AliasRow, "package_id" | "alias" | "kind">
  >) {
    const list = aliasesByPackage.get(row.package_id) ?? [];
    list.push(toAlias(row));
    aliasesByPackage.set(row.package_id, list);
  }

  let statutoryRule: StatutoryRule | undefined;
  let statutoryRules: StatutoryRule[] = [];
  try {
    const { data: ruleRows } = await supabase
      .from("statutory_rules")
      .select("*");
    if (Array.isArray(ruleRows) && ruleRows.length > 0) {
      statutoryRules = (ruleRows as StatutoryRuleRow[]).map((r) =>
        toStatutoryRule(r)
      );
      statutoryRule = selectStatutoryRuleForDate(statutoryRules);
    }
  } catch {
    // Optional table before migration 004 is applied
  }

  return {
    packages: (packageRows as PackageRow[]).map((row) =>
      toCatalogPackage(row, aliasesByPackage.get(row.id))
    ),
    statutoryRule,
    statutoryRules,
    error: null,
  };
}

const VALID_RATE_CATEGORIES = new Set([
  "All",
  "Surgical",
  "Medical",
  "Cardiovascular",
  "Maternal",
  "Renal",
  "General",
]);

export interface RatesPaginationParams {
  q: string;
  category: string;
  page: number;
  limit: number;
  includeHistorical: boolean;
}

export interface PaginatedCatalogResult {
  packages: CatalogPackage[];
  totalCount: number;
  historicalCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
  statutoryRule?: StatutoryRule;
  error: string | null;
}

export function parseRatesPaginationParams(
  searchParams: URLSearchParams
): RatesPaginationParams {
  const q = (searchParams.get("q") || "").trim();
  const rawCat = (searchParams.get("category") || "All").trim();
  const category = VALID_RATE_CATEGORIES.has(rawCat) ? rawCat : "All";

  const parsedPage = Number.parseInt(searchParams.get("page") || "1", 10);
  const page = Number.isFinite(parsedPage) && parsedPage >= 1 ? parsedPage : 1;

  const parsedLimit = Number.parseInt(searchParams.get("limit") || "50", 10);
  const limit =
    Number.isFinite(parsedLimit) && parsedLimit >= 1
      ? Math.min(parsedLimit, 100)
      : 50;

  const rawHist = (searchParams.get("includeHistorical") || "false")
    .trim()
    .toLowerCase();
  const includeHistorical = rawHist === "true" || rawHist === "1";

  return { q, category, page, limit, includeHistorical };
}

function sanitizePostgrestLike(raw: string): string {
  return raw
    .replace(/[\r\n\t"'`]/g, " ")
    .replace(/[,()%*\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 100);
}

async function loadScopedAliases(
  supabase: SupabaseClient<Database>,
  packageIds: string[]
): Promise<Map<string, PackageAlias[]>> {
  const aliasesByPackage = new Map<string, PackageAlias[]>();
  if (packageIds.length === 0) return aliasesByPackage;

  const { data: aliasRows } = await supabase
    .from("package_item_aliases")
    .select("package_id, alias, kind")
    .in("package_id", packageIds);

  for (const row of (aliasRows ?? []) as Array<
    Pick<AliasRow, "package_id" | "alias" | "kind">
  >) {
    const list = aliasesByPackage.get(row.package_id) ?? [];
    list.push(toAlias(row));
    aliasesByPackage.set(row.package_id, list);
  }

  return aliasesByPackage;
}

async function loadStatutoryRulesTable(
  supabase: SupabaseClient<Database>,
  serviceDate?: string
): Promise<{ statutoryRule?: StatutoryRule; statutoryRules: StatutoryRule[] }> {
  let statutoryRule: StatutoryRule | undefined;
  let statutoryRules: StatutoryRule[] = [];
  try {
    const { data: ruleRows } = await supabase
      .from("statutory_rules")
      .select("*");
    if (Array.isArray(ruleRows) && ruleRows.length > 0) {
      statutoryRules = (ruleRows as StatutoryRuleRow[]).map((r) =>
        toStatutoryRule(r)
      );
      statutoryRule = selectStatutoryRuleForDate(statutoryRules, serviceDate);
    }
  } catch {
    // Optional table before migration 004 is applied
  }
  return { statutoryRule, statutoryRules };
}

/**
 * Server-side paginated catalog loader for `GET /api/rates`.
 * Supports 9,000+ rows using Postgres trigram search, category filtering,
 * active-only default filtering, and `.in("package_id", pageIds)` scoped aliases.
 */
export async function loadPaginatedPackageCatalog(
  supabase: SupabaseClient<Database>,
  params: RatesPaginationParams,
  todayIso: string = new Date().toISOString().slice(0, 10)
): Promise<PaginatedCatalogResult> {
  const from = (params.page - 1) * params.limit;
  const to = from + params.limit - 1;
  const safeQ = sanitizePostgrestLike(params.q).replace(
    /^(?:RVS|ICD-?10|ICD)\s+(?=[A-Za-z0-9])/i,
    ""
  );

  const buildQuery = (applyCategoryFilter: boolean) => {
    let query = supabase
      .from("philhealth_packages")
      .select("*", { count: "exact" });

    if (!params.includeHistorical) {
      query = query.or(`effective_to.is.null,effective_to.gte.${todayIso}`);
    }

    if (applyCategoryFilter && params.category !== "All") {
      query = query.eq(
        "category",
        params.category as NonNullable<PackageRow["category"]>
      );
    }

    if (safeQ.length > 0) {
      query = query.or(
        `case_code.ilike.%${safeQ}%,procedure_keyword.ilike.%${safeQ}%,circular_number.ilike.%${safeQ}%,circular_id.ilike.%${safeQ}%`
      );
    }

    if (params.includeHistorical && safeQ.length === 0) {
      return query
        .order("effective_to", { ascending: false, nullsFirst: false })
        .order("procedure_keyword", { ascending: true })
        .order("effective_from", { ascending: false })
        .range(from, to);
    }

    return query
      .order("procedure_keyword", { ascending: true })
      .order("effective_from", { ascending: false })
      .range(from, to);
  };

  let { data: packageRows, count, error: packageError } = await buildQuery(true);

  // Graceful fallback if migration 011 (`category` column) has not yet been applied
  if (
    packageError &&
    params.category !== "All" &&
    /category/i.test(packageError.message)
  ) {
    const fallback = await buildQuery(false);
    packageRows = fallback.data;
    count = fallback.count;
    packageError = fallback.error;
  }

  if (packageError) {
    return {
      packages: [],
      totalCount: 0,
      historicalCount: 0,
      page: params.page,
      pageSize: params.limit,
      totalPages: 0,
      error: `Could not load PhilHealth packages: ${packageError.message}`,
    };
  }

  const rows = (packageRows ?? []) as PackageRow[];
  const pageIds = rows.map((r) => r.id).filter(Boolean);

  const [aliasesByPackage, { statutoryRule }, histResult] = await Promise.all([
    loadScopedAliases(supabase, pageIds),
    loadStatutoryRulesTable(supabase),
    supabase
      .from("philhealth_packages")
      .select("id", { count: "exact", head: true })
      .lt("effective_to", todayIso),
  ]);

  const totalCount = typeof count === "number" ? count : rows.length;
  const totalPages = totalCount > 0 ? Math.ceil(totalCount / params.limit) : 0;
  const historicalCount =
    typeof histResult.count === "number" ? histResult.count : 0;

  return {
    packages: rows.map((row) =>
      toCatalogPackage(row, aliasesByPackage.get(row.id))
    ),
    totalCount,
    historicalCount,
    page: params.page,
    pageSize: params.limit,
    totalPages,
    statutoryRule,
    error: null,
  };
}

const CLINICAL_STOPWORDS = new Set([
  "and",
  "the",
  "for",
  "with",
  "without",
  "from",
  "into",
  "due",
  "not",
  "other",
  "unspecified",
  "acute",
  "chronic",
  "mild",
  "moderate",
  "severe",
  "high",
  "low",
  "risk",
  "type",
  "stage",
  "grade",
  "class",
  "status",
  "post",
  "pre",
  "right",
  "left",
  "bilateral",
  "primary",
  "secondary",
  "patient",
  "disease",
  "disorder",
  "syndrome",
  "procedure",
  "surgery",
  "open",
  "total",
  "session",
  "sessions",
  "care",
  "hospital",
  "clinic",
  "center",
  "medical",
  "surgical",
  "treatment",
  "management",
  "monitoring",
  "observation",
  "evaluation",
  "consultation",
  "consult",
  "examination",
  "admission",
  "discharge",
  "confinement",
  "diagnosis",
  "admitting",
  "final",
  "working",
  "impression",
  "principal",
  "uncomplicated",
  "complicated",
  "suspected",
  "probable",
  "confirmed",
  "elsewhere",
  "classified",
  "package",
  "rate",
  "case",
]);

/**
 * Generic symptom/modifier tokens that match hundreds of unrelated ICD-10/RVS
 * rows when queried alone (e.g. "fever" in "Typhoid fever"). Kept for multi-word
 * phrase queries and only used as standalone tokens when no specific clinical
 * token exists.
 */
const BROAD_CLINICAL_TOKENS = new Set([
  "fever",
  "pain",
  "infection",
  "infectious",
  "inflammation",
  "inflammatory",
  "bleeding",
  "hemorrhage",
  "failure",
  "insufficiency",
  "deficiency",
  "obstruction",
  "injury",
  "trauma",
  "fracture",
  "wound",
  "lesion",
  "mass",
  "complication",
  "complications",
  "repair",
  "excision",
  "incision",
  "removal",
  "drainage",
  "biopsy",
  "therapy",
  "section",
  "tract",
  "abdominal",
  "chest",
  "blood",
  "skin",
  "soft",
  "tissue",
  "organ",
  "body",
]);

/**
 * Common Philippine/British clinical spelling & Cath Lab morphological variants
 * mapped to canonical ACR search equivalents so terms like "Caesarean" match
 * "Cesarean" and "Coronary angiogram + Angioplasty" matches both "Coronary
 * Angiography" (`93458`) and "Percutaneous Coronary Intervention (PCI / Angioplasty)" (`92920`).
 */
const CLINICAL_SPELLING_VARIANTS: Record<string, string[]> = {
  caesarean: ["caesarean", "cesarean"],
  caesarian: ["caesarian", "cesarean"],
  "c-section": ["cesarean", "caesarean"],
  haemodialysis: ["haemodialysis", "hemodialysis"],
  haemorrhage: ["haemorrhage", "hemorrhage"],
  haemorrhagic: ["haemorrhagic", "hemorrhagic"],
  diarrhoea: ["diarrhoea", "diarrhea"],
  anaemia: ["anaemia", "anemia"],
  oedema: ["oedema", "edema"],
  paediatric: ["paediatric", "pediatric"],
  gynaecologic: ["gynaecologic", "gynecologic"],
  angiogram: ["angiogram", "angiography"],
  angiograms: ["angiography", "angiogram"],
  angiography: ["angiography", "angiogram"],
  angioplasty: ["angioplasty", "percutaneous coronary intervention", "pci", "ptca"],
  ptca: ["ptca", "angioplasty", "percutaneous coronary intervention", "pci"],
  pci: ["pci", "angioplasty", "percutaneous coronary intervention"],
  "cath lab": ["cath lab", "cardiac catheterization"],
};

const LINE_ITEM_PROCEDURE_SUFFIX =
  /(?:ectomy|otomy|ostomy|plasty|scopy|rrhaphy|tripsy|centesis|dialysis|angioplasty|catheterization|phacoemulsification|resection|debridement|transplant|amputation)$/i;

const HIGH_SIGNAL_CLINICAL_TERMS = new Set([
  "typhoid",
  "dengue",
  "pneumonia",
  "bronchopneumonia",
  "hemodialysis",
  "haemodialysis",
  "dialysis",
  "caesarean",
  "caesarian",
  "cesarean",
  "c-section",
  "appendicitis",
  "appendectomy",
  "cholecystectomy",
  "cholecystitis",
  "cholelithiasis",
  "hernia",
  "herniorrhaphy",
  "cataract",
  "phacoemulsification",
  "coronary",
  "angiogram",
  "angiography",
  "angioplasty",
  "ptca",
  "hypertension",
  "hypertensive",
  "diabetes",
  "diabetic",
  "ketoacidosis",
  "gastroenteritis",
  "asthma",
  "sepsis",
  "septicemia",
  "stroke",
  "cerebrovascular",
  "infarction",
  "myocardial",
  "meningitis",
  "tuberculosis",
  "leptospirosis",
  "malaria",
  "hepatitis",
  "pancreatitis",
  "peritonitis",
  "cellulitis",
  "pyelonephritis",
  "bronchitis",
  "bronchiolitis",
  "tonsillitis",
  "myoma",
  "ectopic",
  "preeclampsia",
  "eclampsia",
  "chemotherapy",
  "radiotherapy",
  "delivery",
  "maternity",
  "curettage",
  "hysterectomy",
  "mastectomy",
  "thyroidectomy",
  "hemorrhoidectomy",
  "tonsillectomy",
  "prostatectomy",
  "circumcision",
  "laparoscopic",
  "endoscopy",
  "colonoscopy",
  "bronchoscopy",
  "cystoscopy",
]);

const LINE_ITEM_BILLING_NOISE = new Set([
  "room",
  "board",
  "ward",
  "suite",
  "private",
  "semi",
  "bed",
  "nursing",
  "professional",
  "doctor",
  "physician",
  "surgeon",
  "anesthesiologist",
  "supplies",
  "supply",
  "central",
  "csr",
  "pharmacy",
  "drugs",
  "drug",
  "medicine",
  "medicines",
  "medication",
  "medications",
  "laboratory",
  "lab",
  "diagnostic",
  "diagnostics",
  "radiology",
  "imaging",
  "operating",
  "emergency",
  "outpatient",
  "inpatient",
  "miscellaneous",
  "misc",
  "fee",
  "fees",
  "charge",
  "charges",
  "tablet",
  "tablets",
  "capsule",
  "capsules",
  "vial",
  "vials",
  "ampule",
  "ampules",
  "bottle",
  "bottles",
  "syrup",
  "solution",
  "saline",
  "pnss",
  "plain",
  "sterile",
  "disposable",
  "glove",
  "gloves",
  "syringe",
  "syringes",
  "needle",
  "needles",
  "gauze",
  "tape",
  "cotton",
  "alcohol",
  "bandage",
  "plaster",
  "fluid",
  "fluids",
  "tubing",
  "tube",
  "kit",
  "tray",
  "pack",
  "box",
  "pcs",
  "piece",
  "pieces",
  "oxygen",
  "cannula",
  "infusion",
  "catheter",
  "drape",
  "gown",
  "suture",
  "paracetamol",
  "ceftriaxone",
  "omeprazole",
  "tramadol",
  "ketorolac",
  "metoclopramide",
  "cbc",
  "urinalysis",
  "fecalysis",
  "xray",
  "x-ray",
  "ecg",
  "ultrasound",
  "scan",
  "mri",
  "panel",
  "test",
  "screen",
  "profile",
  "deposit",
  "payment",
  "payments",
  "cash",
  "hmo",
  "discount",
  "senior",
  "pwd",
  "citizen",
  "philhealth",
  "vat",
  "exempt",
  "subtotal",
  "balance",
  "less",
  "main",
  "dept",
  "department",
  "service",
  "services",
  "use",
  "usage",
  "per",
  "day",
  "days",
  "hour",
  "hours",
  "stat",
  "admin",
  "administration",
  "item",
  "items",
  "unit",
  "units",
  "general",
  "standard",
  "routine",
  "regular",
  "basic",
  "bill",
  "statement",
  "account",
]);

const MODIFIER_APPROACH_TOKENS = new Set([
  "laparoscopic",
  "endoscopic",
  "percutaneous",
  "transabdominal",
  "transvaginal",
  "diagnostic",
  "therapeutic",
  "closed",
  "simple",
  "radical",
  "partial",
  "complete",
  "unilateral",
  "community-acquired",
  "hospital-acquired",
]);

function expandClinicalTermVariants(term: string): string[] {
  const lower = term.toLowerCase().trim();
  if (!lower) return [];
  if (CLINICAL_SPELLING_VARIANTS[lower]) {
    return CLINICAL_SPELLING_VARIANTS[lower];
  }
  const expanded = new Set<string>([lower]);
  for (const [variant, replacements] of Object.entries(
    CLINICAL_SPELLING_VARIANTS
  )) {
    if (lower.includes(variant)) {
      for (const rep of replacements) {
        expanded.add(lower.replace(variant, rep));
      }
    }
  }
  return Array.from(expanded);
}

function extractEmbeddedCaseCodes(text?: string | null): string[] {
  if (!text || !text.trim()) return [];
  const found: string[] = [];

  // Explicit dotted ICD-10 codes (e.g. A01.0, J18.9, O82.0)
  for (const m of text.matchAll(/\b([A-Za-z]\d{2}\.\d[A-Za-z0-9]?)\b/g)) {
    found.push(m[1]);
  }

  // Explicit prefixed codes (e.g. "RVS 44950", "ICD-10: A010", "ICD 10: J18.9")
  for (const m of text.matchAll(
    /\b(?:RVS|ICD(?:-?\s*10(?:-?CM)?)?|CASE\s*RATE)\s*(?:CODE)?\s*[:#-]?\s*([A-Za-z]\d{2}(?:\.?[A-Za-z0-9]{1,3})?|\d{5})\b/gi
  )) {
    found.push(m[1]);
  }

  return normalizeCaseCodeCandidates(found);
}

function extractClinicalPhrases(
  diagnosisText?: string | null,
  maxPhrases = 5
): string[] {
  if (!diagnosisText || !diagnosisText.trim()) return [];
  const segments = diagnosisText
    .split(/[,;+&\n—–()]+|\s+-\s+|\/+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const phrases: string[] = [];
  const seen = new Set<string>();

  for (const segment of segments) {
    const words = segment
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, " ")
      .split(/\s+/)
      .map((w) => w.trim())
      .filter((w) => w.length >= 2 && !/^\d+$/.test(w));

    // Trim leading/trailing pure stopwords (e.g. "Acute Typhoid fever" -> "typhoid fever")
    let start = 0;
    let end = words.length;
    while (start < end && CLINICAL_STOPWORDS.has(words[start])) start++;
    while (end > start && CLINICAL_STOPWORDS.has(words[end - 1])) end--;

    const trimmed = words.slice(start, end);
    if (trimmed.length < 2 || trimmed.length > 5) continue;

    // Require at least one non-stopword clinical term
    const hasClinicalWord = trimmed.some(
      (w) => w.length >= 3 && !CLINICAL_STOPWORDS.has(w)
    );
    if (!hasClinicalWord) continue;

    const basePhrase = trimmed.join(" ");
    for (const variant of expandClinicalTermVariants(basePhrase)) {
      if (!seen.has(variant)) {
        seen.add(variant);
        phrases.push(variant);
      }
    }
    if (phrases.length >= maxPhrases) break;
  }

  return phrases.slice(0, maxPhrases);
}

const SINGLE_TOKEN_SYNONYMS: Record<string, string[]> = {
  angiogram: ["angiogram", "angiography"],
  angiograms: ["angiography", "angiogram"],
  ptca: ["ptca", "angioplasty", "pci"],
  angioplasty: ["angioplasty", "pci"],
};

export function extractClinicalSearchTokens(
  diagnosisText?: string | null,
  maxTokens = 6
): string[] {
  if (!diagnosisText || !diagnosisText.trim()) return [];
  const rawTokens = diagnosisText
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(
      (t) =>
        t.length >= 3 &&
        !/^\d+$/.test(t) &&
        !CLINICAL_STOPWORDS.has(t)
    );

  const specificTokens: string[] = [];
  const broadTokens: string[] = [];
  for (const token of rawTokens) {
    if (BROAD_CLINICAL_TOKENS.has(token)) {
      broadTokens.push(token);
    } else {
      const synonyms = SINGLE_TOKEN_SYNONYMS[token];
      if (synonyms) {
        specificTokens.push(...synonyms);
      } else {
        specificTokens.push(token);
      }
    }
  }

  if (/\bcath\s*lab\b|\bcatheterization\s+lab/i.test(diagnosisText)) {
    specificTokens.push("catheterization");
  }

  const chosen = specificTokens.length > 0 ? specificTokens : broadTokens;
  return Array.from(new Set(chosen)).slice(0, maxTokens);
}

/**
 * Extracts high-signal clinical/procedure tokens from SOA line-item descriptions
 * when explicit codes and diagnosis text are missing or return no catalog rows.
 */
export function extractLineItemClinicalTokens(
  descriptions?: ReadonlyArray<string | null | undefined>,
  maxTokens = 6
): string[] {
  if (!Array.isArray(descriptions) || descriptions.length === 0) return [];

  const highSignal: string[] = [];
  const secondary: string[] = [];

  for (const rawDesc of descriptions) {
    if (typeof rawDesc !== "string") continue;
    const trimmed = rawDesc.trim();
    if (!trimmed) continue;
    // Skip obvious SOA credit/summary rows
    if (
      /^\s*(?:less\s*:|subtotal|grand\s+total|total\s+(?:charges|hospital|deductions|bill)|balance\s+due|net\s+(?:payable|balance))/i.test(
        trimmed
      )
    ) {
      continue;
    }

    const words = trimmed
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, " ")
      .split(/\s+/)
      .map((w) => w.trim())
      .filter(
        (w) =>
          w.length >= 3 &&
          !/^\d+$/.test(w) &&
          !/^\d+(?:mg|mcg|ml|cc|g|kg|iu|meq|mm|cm|fr|ga|hrs?)$/.test(w)
      );

    for (const word of words) {
      if (
        HIGH_SIGNAL_CLINICAL_TERMS.has(word) ||
        (word.length >= 7 && LINE_ITEM_PROCEDURE_SUFFIX.test(word))
      ) {
        for (const variant of expandClinicalTermVariants(word)) {
          highSignal.push(variant);
        }
        continue;
      }

      if (
        !CLINICAL_STOPWORDS.has(word) &&
        !BROAD_CLINICAL_TOKENS.has(word) &&
        !LINE_ITEM_BILLING_NOISE.has(word) &&
        word.length >= 5
      ) {
        for (const variant of expandClinicalTermVariants(word)) {
          secondary.push(variant);
        }
      }
    }
  }

  const prioritized = highSignal.length > 0 ? highSignal : secondary;
  return Array.from(new Set(prioritized)).slice(0, maxTokens);
}

function prioritizeTokensForTargetedSearch(tokens: string[]): string[] {
  const expanded: string[] = [];
  const seen = new Set<string>();
  for (const token of tokens) {
    for (const variant of expandClinicalTermVariants(token)) {
      if (!seen.has(variant)) {
        seen.add(variant);
        expanded.push(variant);
      }
    }
  }

  return expanded.sort((a, b) => {
    const aMod = MODIFIER_APPROACH_TOKENS.has(a) ? 1 : 0;
    const bMod = MODIFIER_APPROACH_TOKENS.has(b) ? 1 : 0;
    if (aMod !== bMod) return aMod - bMod;
    const aHigh =
      HIGH_SIGNAL_CLINICAL_TERMS.has(a) || LINE_ITEM_PROCEDURE_SUFFIX.test(a)
        ? 0
        : 1;
    const bHigh =
      HIGH_SIGNAL_CLINICAL_TERMS.has(b) || LINE_ITEM_PROCEDURE_SUFFIX.test(b)
        ? 0
        : 1;
    if (aHigh !== bHigh) return aHigh - bHigh;
    return b.length - a.length;
  });
}

export interface CandidatePackageLookupOptions {
  codes?: string[];
  diagnosisText?: string | null;
  limit?: number;
  serviceDate?: string | null;
  lineItemDescriptions?: string[];
}

/**
 * Targeted candidate loader for OCR, Audit Studio, Negotiation Brief, Copilot,
 * and Circular Compiler. Queries only matching `case_code`s and prioritized
 * clinical phrases/tokens (capped at `limit`), avoiding Supabase's 1,000-row
 * PostgREST cap on 9,000+ row ACR catalogs and broad-token truncation.
 */
export async function loadCandidatePackagesForBill(
  supabase: SupabaseClient<Database>,
  options: CandidatePackageLookupOptions = {}
): Promise<PackageCatalogResult> {
  const limit = Math.max(1, Math.min(options.limit ?? 100, 500));
  const activeServiceDate = normalizeServiceDate(options.serviceDate);

  const embeddedDiagnosisCodes = extractEmbeddedCaseCodes(options.diagnosisText);
  const uniqueCodes = normalizeCaseCodeCandidates([
    ...(options.codes ?? []),
    ...embeddedDiagnosisCodes,
  ]);
  const diagnosisPhrases = extractClinicalPhrases(options.diagnosisText);
  const diagnosisTokens = prioritizeTokensForTargetedSearch(
    extractClinicalSearchTokens(options.diagnosisText)
  );

  const rowMap = new Map<string, PackageRow>();
  let firstError: string | null = null;
  let ranTargetedQuery = false;

  const executeBoundedQuery = async (
    orClause: string | null,
    queryLimit: number,
    dateFilter: string | null
  ): Promise<{
    rows: PackageRow[];
    error: string | null;
    usedDateFilter: boolean;
  }> => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let query: any = supabase.from("philhealth_packages").select("*");
    let usedDateFilter = false;

    if (dateFilter && typeof query.lte === "function") {
      query = query.lte("effective_from", dateFilter);
      usedDateFilter = true;
    }

    if (
      dateFilter &&
      typeof query.or === "function" &&
      (usedDateFilter || typeof query.order === "function")
    ) {
      const next = query.or(
        `effective_to.is.null,effective_to.gte.${dateFilter}`
      );
      if (
        next &&
        (orClause
          ? typeof next.or === "function"
          : typeof next.limit === "function")
      ) {
        query = next;
        usedDateFilter = true;
      }
    }

    if (orClause) {
      query = query.or(orClause);
    }

    if (typeof query.order === "function") {
      query = query.order("effective_from", { ascending: false });
    }

    const { data, error } = await query.limit(queryLimit);
    if (error) {
      return { rows: [], error: error.message, usedDateFilter };
    }
    return {
      rows: (data ?? []) as PackageRow[],
      error: null,
      usedDateFilter,
    };
  };

  const runBoundedQuery = async (
    orClause: string | null,
    queryLimit: number,
    errorPrefix: string
  ): Promise<void> => {
    let result = await executeBoundedQuery(
      orClause,
      queryLimit,
      activeServiceDate
    );

    // Fall back cleanly if the admission date predates all seeded rows
    if (!result.error && result.usedDateFilter && result.rows.length === 0) {
      result = await executeBoundedQuery(orClause, queryLimit, null);
    }

    if (result.error) {
      if (!firstError) {
        firstError = `${errorPrefix}: ${result.error}`;
      }
      return;
    }

    for (const row of result.rows) {
      rowMap.set(row.id, row);
    }
  };

  const runCodeQuery = async (codes: string[]): Promise<void> => {
    if (codes.length === 0) return;
    const { data, error } = await supabase
      .from("philhealth_packages")
      .select("*")
      .in("case_code", codes);
    if (error) {
      if (!firstError) {
        firstError = `Could not load PhilHealth packages by code: ${error.message}`;
      }
      return;
    }
    for (const row of (data ?? []) as PackageRow[]) {
      rowMap.set(row.id, row);
    }
  };

  const primaryQueries: Promise<void>[] = [];

  if (uniqueCodes.length > 0) {
    ranTargetedQuery = true;
    primaryQueries.push(runCodeQuery(uniqueCodes));
  }

  // 1. Prioritize exact multi-word clinical phrase matches (e.g. "typhoid fever")
  if (diagnosisPhrases.length > 0) {
    const phraseOr = diagnosisPhrases
      .map(
        (phrase) => `procedure_keyword.ilike.%${sanitizePostgrestLike(phrase)}%`
      )
      .filter((clause) => !clause.endsWith("%%"))
      .join(",");

    if (phraseOr) {
      ranTargetedQuery = true;
      primaryQueries.push(
        runBoundedQuery(
          phraseOr,
          limit,
          "Could not search PhilHealth packages by diagnosis phrase"
        )
      );
    }
  }

  // 2. Run dedicated per-token queries for top high-specificity clinical tokens
  //    so one broad term never crowds out a specific clinical match.
  if (diagnosisTokens.length > 0) {
    const targetedTokens = diagnosisTokens.slice(0, 4);
    for (const token of targetedTokens) {
      const safe = sanitizePostgrestLike(token);
      if (!safe) continue;
      ranTargetedQuery = true;
      primaryQueries.push(
        runBoundedQuery(
          `procedure_keyword.ilike.%${safe}%`,
          limit,
          "Could not search PhilHealth packages by diagnosis"
        )
      );
    }
  }

  await Promise.all(primaryQueries);

  // 3. Line-item clinical fallback when codes & diagnosisText are missing or matched nothing
  if (
    rowMap.size === 0 &&
    Array.isArray(options.lineItemDescriptions) &&
    options.lineItemDescriptions.length > 0
  ) {
    const lineItemCodes = normalizeCaseCodeCandidates(
      options.lineItemDescriptions.flatMap((desc) =>
        extractEmbeddedCaseCodes(desc)
      )
    );
    const lineItemTokens = prioritizeTokensForTargetedSearch(
      extractLineItemClinicalTokens(options.lineItemDescriptions)
    ).slice(0, 4);

    const lineItemQueries: Promise<void>[] = [];
    if (lineItemCodes.length > 0) {
      ranTargetedQuery = true;
      lineItemQueries.push(runCodeQuery(lineItemCodes));
    }
    for (const token of lineItemTokens) {
      const safe = sanitizePostgrestLike(token);
      if (!safe) continue;
      ranTargetedQuery = true;
      lineItemQueries.push(
        runBoundedQuery(
          `procedure_keyword.ilike.%${safe}%`,
          limit,
          "Could not search PhilHealth packages by line item"
        )
      );
    }
    if (lineItemQueries.length > 0) {
      await Promise.all(lineItemQueries);
    }
  }

  // 4. Final fallback only when no targeted code/diagnosis/line-item signal existed
  if (!ranTargetedQuery) {
    await runBoundedQuery(null, limit, "Could not load PhilHealth packages");
  }

  if (firstError && rowMap.size === 0) {
    return {
      packages: [],
      error: firstError,
    };
  }

  const candidateRows = Array.from(rowMap.values());
  const candidateIds = candidateRows.map((r) => r.id).filter(Boolean);

  const [aliasesByPackage, { statutoryRule, statutoryRules }] = await Promise.all([
    loadScopedAliases(supabase, candidateIds),
    loadStatutoryRulesTable(supabase, options.serviceDate ?? undefined),
  ]);

  return {
    packages: candidateRows.map((row) =>
      toCatalogPackage(row, aliasesByPackage.get(row.id))
    ),
    statutoryRule,
    statutoryRules,
    error: null,
  };
}

export interface SeedPackageInput {
  case_code: string;
  procedure_keyword: string;
  circular_id: string;
  circular_number?: string;
  effective_from: string;
  effective_to?: string | null;
  superseded_by?: string | null;
  source_url?: string | null;
  is_verified?: boolean;
  is_estimated_split?: boolean;
  hci_fee: number;
  prof_fee: number;
  total_case_rate: number;
  inclusive_items: string[];
  aliases: PackageAlias[];
}

function splitDelimitedList(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((x) => String(x).trim()).filter(Boolean);
  }
  if (typeof raw === "string") {
    return raw
      .split(/[|;\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

/** Tolerance (in pesos) before `hci_fee + prof_fee` is treated as inconsistent with `total_case_rate`. */
const PACKAGE_SPLIT_TOLERANCE = 1;

/** Official PhilHealth ACR HCI share for surgical RVS (numeric) codes: 60% HCI / 40% PF. */
const RVS_SURGICAL_HCI_SHARE = 0.6;

/** Official PhilHealth ACR HCI share for medical ICD-10 (alphanumeric) codes and AI fallback: 70% HCI / 30% PF. */
const ICD_MEDICAL_HCI_SHARE = 0.7;

export function isNumericRvsCode(caseCode?: string | null): boolean {
  return /^\d+$/.test((caseCode ?? "").trim());
}

export function formatCircularNumber(
  circularNumber?: string | null,
  circularId?: string | null
): string | undefined {
  const explicit = circularNumber?.trim();
  if (explicit) return explicit;
  const id = circularId?.trim();
  if (!id) return undefined;
  return /^PC-/i.test(id) ? id.toUpperCase() : `PC-${id}`;
}

function roundPeso(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Enforces consistency between `hci_fee`, `prof_fee`, and `total_case_rate`:
 *  1. If an explicit HCI/PF split is present (`hci + prof > 0`), it takes
 *     precedence (`is_estimated_split: false`), normalizing `total_case_rate`
 *     if it differs by more than ₱1.
 *  2. If a verified circular package (`is_verified === true`) omits the split,
 *     derives 60% HCI / 40% PF for numeric RVS surgical codes or 70% HCI / 30% PF
 *     for alphanumeric ICD-10 medical codes (`is_estimated_split: false`).
 *  3. If an unverified / AI-discovered package omits the split, applies the
 *     70% HCI / 30% PF fallback and flags `is_estimated_split: true`.
 */
export function reconcilePackageSplit(
  rawHci: number,
  rawProf: number,
  rawTotal: number,
  options?: { case_code?: string | null; is_verified?: boolean }
): {
  hci_fee: number;
  prof_fee: number;
  total_case_rate: number;
  is_estimated_split: boolean;
} {
  const hci = roundPeso(Math.max(0, Number.isFinite(rawHci) ? rawHci : 0));
  const prof = roundPeso(Math.max(0, Number.isFinite(rawProf) ? rawProf : 0));
  const total =
    Number.isFinite(rawTotal) && rawTotal > 0 ? roundPeso(rawTotal) : 0;
  const splitSum = roundPeso(hci + prof);

  if (splitSum > 0) {
    const total_case_rate =
      total > 0 && Math.abs(total - splitSum) <= PACKAGE_SPLIT_TOLERANCE
        ? total
        : splitSum;
    return {
      hci_fee: hci,
      prof_fee: prof,
      total_case_rate,
      is_estimated_split: false,
    };
  }

  if (total > 0) {
    const isVerified = options?.is_verified === true;
    const hciShare =
      isVerified && isNumericRvsCode(options?.case_code)
        ? RVS_SURGICAL_HCI_SHARE
        : ICD_MEDICAL_HCI_SHARE;
    const hci_fee = roundPeso(total * hciShare);
    return {
      hci_fee,
      prof_fee: roundPeso(total - hci_fee),
      total_case_rate: total,
      is_estimated_split: !isVerified,
    };
  }

  return {
    hci_fee: 0,
    prof_fee: 0,
    total_case_rate: 0,
    is_estimated_split: false,
  };
}

/**
 * Normalizes a raw JSON or CSV record into a validated `SeedPackageInput`.
 * Throws an error if required fields (`case_code`, `procedure_keyword`) are missing.
 */
export function normalizeSeedPackage(
  raw: Record<string, unknown>
): SeedPackageInput {
  const case_code = String(raw.case_code ?? raw.code ?? "").trim();
  const procedure_keyword = String(
    raw.procedure_keyword ?? raw.keyword ?? ""
  ).trim();

  if (!case_code || !procedure_keyword) {
    throw new Error(
      "Each PhilHealth package requires both `case_code` and `procedure_keyword`."
    );
  }

  const circular_id =
    String(raw.circular_id ?? "2024-0037").trim() || "2024-0037";
  const circular_number = formatCircularNumber(
    typeof raw.circular_number === "string" ? raw.circular_number : null,
    circular_id
  );
  const effective_from =
    String(raw.effective_from ?? "2024-10-01")
      .trim()
      .slice(0, 10) || "2024-10-01";
  const effective_to =
    typeof raw.effective_to === "string" && raw.effective_to.trim()
      ? raw.effective_to.trim().slice(0, 10)
      : null;
  const superseded_by =
    typeof raw.superseded_by === "string" && raw.superseded_by.trim()
      ? raw.superseded_by.trim()
      : null;
  const source_url =
    typeof raw.source_url === "string" && raw.source_url.trim()
      ? raw.source_url.trim()
      : null;

  const is_verified =
    typeof raw.is_verified === "boolean"
      ? raw.is_verified
      : typeof raw.isVerified === "boolean"
        ? raw.isVerified
        : source_url?.startsWith("ai_grounded")
          ? false
          : undefined;

  const { hci_fee, prof_fee, total_case_rate, is_estimated_split } =
    reconcilePackageSplit(
      Number(raw.hci_fee ?? raw.hciFee ?? 0),
      Number(raw.prof_fee ?? raw.profFee ?? 0),
      Number(raw.total_case_rate ?? raw.total_rate ?? raw.totalRate),
      { case_code, is_verified: is_verified === true }
    );

  const inclusive_items = splitDelimitedList(
    raw.inclusive_items ?? raw.inclusiveItems
  );

  const rawAliases = raw.aliases;
  const aliases: PackageAlias[] = [];
  if (Array.isArray(rawAliases)) {
    for (const entry of rawAliases) {
      if (typeof entry === "string" && entry.trim()) {
        aliases.push({ alias: entry.trim().toLowerCase(), kind: "token" });
      } else if (
        entry &&
        typeof entry === "object" &&
        typeof (entry as Record<string, unknown>).alias === "string"
      ) {
        const rec = entry as Record<string, unknown>;
        const aliasText = String(rec.alias).trim().toLowerCase();
        if (aliasText) {
          aliases.push({
            alias: aliasText,
            kind: rec.kind === "regex" ? "regex" : "token",
          });
        }
      }
    }
  } else if (typeof rawAliases === "string") {
    for (const token of splitDelimitedList(rawAliases)) {
      aliases.push({ alias: token.toLowerCase(), kind: "token" });
    }
  }

  return {
    case_code,
    procedure_keyword,
    circular_id,
    ...(circular_number ? { circular_number } : {}),
    effective_from,
    effective_to,
    ...(superseded_by !== null ? { superseded_by } : {}),
    source_url,
    ...(is_verified !== undefined ? { is_verified } : {}),
    ...(is_estimated_split ? { is_estimated_split } : {}),
    hci_fee,
    prof_fee,
    total_case_rate,
    inclusive_items,
    aliases,
  };
}

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      cells.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

/**
 * Parses a CSV string of PhilHealth case rates into `SeedPackageInput[]`.
 * Pipe (`|`) or semicolon (`;`) separates multiple `inclusive_items` or `aliases` inside a cell.
 */
export function parseCatalogCsv(csvText: string): SeedPackageInput[] {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("#"));

  if (lines.length < 2) {
    throw new Error(
      "CSV must include a header row and at least one package row."
    );
  }

  const headers = parseCsvLine(lines[0]).map((h) =>
    h.toLowerCase().replace(/\s+/g, "_")
  );
  const results: SeedPackageInput[] = [];

  for (let i = 1; i < lines.length; i++) {
    const values = parseCsvLine(lines[i]);
    const record: Record<string, unknown> = {};
    headers.forEach((header, idx) => {
      record[header] = values[idx] ?? "";
    });
    results.push(normalizeSeedPackage(record));
  }

  return results;
}

/**
 * Idempotently upserts one or more `SeedPackageInput` items and their matcher
 * aliases into Supabase.
 */
export async function upsertCatalogPackages(
  supabase: SupabaseClient<Database>,
  packages: SeedPackageInput[]
): Promise<{ upsertedPackages: number; upsertedAliases: number }> {
  let upsertedPackages = 0;
  let upsertedAliases = 0;

  for (const pkg of packages) {
    // 1. Check if (case_code, effective_from) already exists
    const { data: existing } = await supabase
      .from("philhealth_packages")
      .select("id")
      .eq("case_code", pkg.case_code)
      .eq("effective_from", pkg.effective_from)
      .maybeSingle();

    let packageId = existing?.id;

    const isVerified =
      typeof pkg.is_verified === "boolean"
        ? pkg.is_verified
        : !Boolean(pkg.source_url?.startsWith("ai_grounded"));

    if (packageId) {
      const updatePayload = {
        procedure_keyword: pkg.procedure_keyword,
        circular_id: pkg.circular_id,
        effective_to: pkg.effective_to ?? null,
        source_url: pkg.source_url ?? null,
        is_verified: isVerified,
        hci_fee: pkg.hci_fee,
        prof_fee: pkg.prof_fee,
        total_case_rate: pkg.total_case_rate,
        inclusive_items: pkg.inclusive_items,
      };
      let { error: updateErr } = await supabase
        .from("philhealth_packages")
        .update(updatePayload)
        .eq("id", packageId);

      if (updateErr && /is_verified/i.test(updateErr.message)) {
        const fallbackPayload = { ...updatePayload };
        delete (fallbackPayload as Record<string, unknown>).is_verified;
        const retry = await supabase
          .from("philhealth_packages")
          .update(fallbackPayload)
          .eq("id", packageId);
        updateErr = retry.error;
      }

      if (updateErr) {
        throw new Error(
          `Failed to update package ${pkg.case_code}: ${updateErr.message}`
        );
      }
      upsertedPackages++;
    } else {
      const insertPayload = {
        case_code: pkg.case_code,
        procedure_keyword: pkg.procedure_keyword,
        circular_id: pkg.circular_id,
        effective_from: pkg.effective_from,
        effective_to: pkg.effective_to ?? null,
        source_url: pkg.source_url ?? null,
        is_verified: isVerified,
        hci_fee: pkg.hci_fee,
        prof_fee: pkg.prof_fee,
        total_case_rate: pkg.total_case_rate,
        inclusive_items: pkg.inclusive_items,
      };
      let { data: inserted, error: insertErr } = await supabase
        .from("philhealth_packages")
        .insert(insertPayload)
        .select("id")
        .single();

      if (insertErr && /is_verified/i.test(insertErr.message)) {
        const fallbackPayload = { ...insertPayload };
        delete (fallbackPayload as Record<string, unknown>).is_verified;
        const retry = await supabase
          .from("philhealth_packages")
          .insert(fallbackPayload)
          .select("id")
          .single();
        inserted = retry.data;
        insertErr = retry.error;
      }

      if (insertErr || !inserted) {
        throw new Error(
          `Failed to insert package ${pkg.case_code}: ${insertErr?.message}`
        );
      }
      packageId = inserted.id;
      upsertedPackages++;
    }

    // 2. Sync aliases for this package
    if (packageId && pkg.aliases.length > 0) {
      for (const aliasItem of pkg.aliases) {
        const { error: aliasErr } = await supabase
          .from("package_item_aliases")
          .upsert(
            {
              package_id: packageId,
              alias: aliasItem.alias,
              kind: aliasItem.kind,
            },
            { onConflict: "package_id,alias" }
          );
        if (!aliasErr) {
          upsertedAliases++;
        }
      }
    }
  }

  return { upsertedPackages, upsertedAliases };
}
