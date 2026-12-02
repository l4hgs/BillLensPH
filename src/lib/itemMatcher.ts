import type { CatalogPackage, PackageAlias } from "@/types/audit";

/**
 * Text matching for the audit engine.
 *
 * Everything is compared after `normalizeText`, and terms only match on whole
 * words. This replaces the old substring rules, which flagged any line that
 * shared a word longer than 4 letters with a package inclusion (so a
 * "Standard Surgical Consult" matched "Standard surgical trocars").
 */

/** Words that say nothing about which package or supply a line belongs to. */
const STOPWORDS = new Set([
  "a",
  "an",
  "and",
  "or",
  "of",
  "the",
  "with",
  "without",
  "for",
  "in",
  "on",
  "to",
  "per",
]);

/** Lowercases, turns punctuation into spaces, and collapses whitespace. */
export function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Morphological & spelling canonical forms for Philippine clinical terminology. */
const CLINICAL_TOKEN_CANONICAL: Record<string, string> = {
  angiogram: "angiography",
  angiograms: "angiography",
  angioplasties: "angioplasty",
  catheterizations: "catheterization",
  caesarean: "cesarean",
  caesarian: "cesarean",
  haemodialysis: "hemodialysis",
  haemorrhage: "hemorrhage",
  haemorrhagic: "hemorrhagic",
  diarrhoea: "diarrhea",
  anaemia: "anemia",
  oedema: "edema",
};

/**
 * High-specificity standalone clinical procedure terms that uniquely identify
 * a PhilHealth package even when they appear as a single-word parenthetical or
 * slash alternative inside `procedure_keyword` (e.g. "(PCI / Angioplasty)").
 */
const STANDALONE_PROCEDURE_TERMS = new Set([
  "angioplasty",
  "ptca",
  "pci",
  "angiography",
  "hemodialysis",
  "appendectomy",
  "cholecystectomy",
  "herniorrhaphy",
  "phacoemulsification",
  "hysterectomy",
  "typhoid",
]);

function canonicalizeClinicalToken(token: string): string {
  return CLINICAL_TOKEN_CANONICAL[token] ?? token;
}

function significantTokens(text: string): string[] {
  return normalizeText(text)
    .split(" ")
    .filter((token) => token.length > 0 && !STOPWORDS.has(token))
    .map(canonicalizeClinicalToken);
}

/**
 * Expands clinical tokens with well-established Philippine Cath Lab / procedure
 * synonyms so e.g. `"Coronary angiogram"` matches `"Coronary Angiography (Cardiac Catheterization)"`
 * and `"Angioplasty"` / `"PTCA"` matches `"Percutaneous Coronary Intervention (PCI / Angioplasty)"`.
 */
function expandedClinicalTokenSet(text: string): Set<string> {
  const base = significantTokens(text);
  const out = new Set<string>(base);
  const norm = normalizeText(text);

  if (out.has("angioplasty") || out.has("ptca") || out.has("pci")) {
    out.add("angioplasty");
    out.add("ptca");
    out.add("pci");
    out.add("percutaneous");
    out.add("coronary");
    out.add("intervention");
  }

  if (
    out.has("angiography") &&
    (out.has("coronary") || out.has("cardiac") || out.has("heart"))
  ) {
    out.add("coronary");
    out.add("cardiac");
    out.add("catheterization");
  }

  if (
    /\bcath\s*lab\b/.test(norm) ||
    /\bcatheterization\s+lab(?:oratory)?\b/.test(norm)
  ) {
    out.add("cardiac");
    out.add("catheterization");
  }

  return out;
}

/**
 * Extracts alternative naming segments from a catalog `procedure_keyword`
 * (e.g., `"Percutaneous Coronary Intervention (PCI / Angioplasty)"` ->
 * `["Percutaneous Coronary Intervention", "PCI", "Angioplasty"]`) so matching
 * against a concise clinical term printed on an SOA succeeds reliably.
 */
function extractKeywordSegments(keyword: string): string[] {
  const segments: string[] = [];
  const mainPart = keyword.replace(/\([^)]*\)/g, " ").trim();
  if (mainPart) {
    for (const part of mainPart.split(/\s*[/;]\s*/)) {
      const trimmed = part.trim();
      if (trimmed) segments.push(trimmed);
    }
  }
  const parenRe = /\(([^)]+)\)/g;
  let m: RegExpExecArray | null;
  while ((m = parenRe.exec(keyword)) !== null) {
    for (const part of m[1].split(/\s*[/;]\s*/)) {
      const trimmed = part.trim();
      if (trimmed) segments.push(trimmed);
    }
  }
  return segments;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const patternCache = new Map<string, RegExp | null>();

/**
 * Compiles an alias once. Token aliases become a whole-word pattern whose last
 * word may take a plural "s"/"es". An invalid regex alias compiles to null and
 * never matches, so one bad catalog row cannot break an audit.
 */
function compileAlias(alias: PackageAlias): RegExp | null {
  const key = `${alias.kind}:${alias.alias}`;
  if (patternCache.has(key)) return patternCache.get(key) ?? null;

  let pattern: RegExp | null = null;
  if (alias.kind === "regex") {
    try {
      pattern = new RegExp(alias.alias, "i");
    } catch {
      pattern = null;
    }
  } else {
    const words = normalizeText(alias.alias).split(" ").filter(Boolean);
    if (words.length > 0) {
      const body = words.map(escapeRegExp).join(" ");
      pattern = new RegExp(`(?:^| )${body}(?:s|es)?(?= |$)`);
    }
  }

  patternCache.set(key, pattern);
  return pattern;
}

/** Returns the first alias that matches the text, or undefined. */
export function findMatchingAlias(
  text: string,
  aliases: PackageAlias[]
): PackageAlias | undefined {
  const normalized = normalizeText(text);
  if (!normalized) return undefined;
  return aliases.find((alias) => compileAlias(alias)?.test(normalized) ?? false);
}

/** True when `phrase` appears in `text` as whole words. */
export function containsPhrase(text: string, phrase: string): boolean {
  const words = normalizeText(phrase).split(" ").filter(Boolean);
  if (words.length === 0) return false;
  return (
    compileAlias({ alias: words.join(" "), kind: "token" })?.test(
      normalizeText(text)
    ) ?? false
  );
}

/**
 * Share of a package keyword's significant words found in the text, from 0 to
 * 1. Used to match a diagnosis like "Laparoscopic Appendectomy" to the right
 * package instead of the first one that merely shares "laparoscopic".
 * Handles clinical morphological variants (`angiogram` <-> `angiography`),
 * Cath Lab synonyms (`angioplasty` / `ptca` <-> `percutaneous coronary intervention`),
 * and parenthetical / slash alternatives in `procedure_keyword`.
 */
export function keywordCoverage(text: string, keyword: string): number {
  const keywordTokens = Array.from(new Set(significantTokens(keyword)));
  if (keywordTokens.length === 0) return 0;
  const textTokens = expandedClinicalTokenSet(text);
  const fullHits = keywordTokens.filter((token) => textTokens.has(token)).length;
  let bestScore = fullHits / keywordTokens.length;

  const segments = extractKeywordSegments(keyword);
  for (const segment of segments) {
    const segTokens = Array.from(new Set(significantTokens(segment)));
    if (segTokens.length === 0) continue;
    // Allow single-token alternative segments only for unambiguous procedure terms
    if (
      segTokens.length === 1 &&
      !STANDALONE_PROCEDURE_TERMS.has(segTokens[0])
    ) {
      continue;
    }
    const segHits = segTokens.filter((token) => textTokens.has(token)).length;
    const segScore = segHits / segTokens.length;
    if (segScore > bestScore) {
      bestScore = segScore;
    }
  }

  return bestScore;
}

/** Minimum keyword coverage for a diagnosis to select a package. */
export const DIAGNOSIS_MATCH_THRESHOLD = 0.6;

/**
 * Splits compound procedure / diagnosis descriptions separated by `+`, `&`, `/`,
 * `;`, `,`, `and`, or `with` (e.g., `"Coronary angiogram + Angioplasty"` ->
 * `["Coronary angiogram", "Angioplasty"]`).
 */
export function splitCompoundProcedures(diagnosis: string): string[] {
  const trimmed = (diagnosis || "").trim();
  if (!trimmed) return [];
  const clauses = trimmed
    .split(/\s*(?:\+|&|\/|;|,|\band\b|\bwith\b)\s*/i)
    .map((part) => part.trim())
    .filter((part) => significantTokens(part).length > 0);
  return clauses.length > 0 ? clauses : [trimmed];
}

/**
 * Picks the single package whose keyword best covers the diagnosis text.
 * Returns undefined when nothing clears the threshold or the best score is a
 * tie, because guessing between two packages is worse than matching none.
 */
export function bestPackageForDiagnosis(
  diagnosis: string,
  packages: CatalogPackage[]
): CatalogPackage | undefined {
  let best: CatalogPackage | undefined;
  let bestScore = 0;
  let tied = false;

  for (const pkg of packages) {
    const score = keywordCoverage(diagnosis, pkg.keyword);
    if (score > bestScore) {
      best = pkg;
      bestScore = score;
      tied = false;
    } else if (score === bestScore && score > 0) {
      tied = true;
    }
  }

  if (bestScore < DIAGNOSIS_MATCH_THRESHOLD || tied) return undefined;
  return best;
}

/**
 * Matches one or more PhilHealth case-rate packages from a diagnosis or
 * compound procedure string (e.g. `"Coronary angiogram + Angioplasty"` matches
 * both `93458` Coronary Angiography and `92920` PCI / Angioplasty so the
 * PhilHealth 2nd Case Rate rule can apply).
 */
export function matchPackagesForDiagnosis(
  diagnosis: string,
  packages: CatalogPackage[]
): CatalogPackage[] {
  const trimmed = (diagnosis || "").trim();
  if (!trimmed || packages.length === 0) return [];

  const matched: CatalogPackage[] = [];
  const seenCodes = new Set<string>();
  const add = (pkg?: CatalogPackage) => {
    if (!pkg) return;
    const key = pkg.code.toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (!seenCodes.has(key)) {
      seenCodes.add(key);
      matched.push(pkg);
    }
  };

  const clauses = splitCompoundProcedures(trimmed);
  if (clauses.length > 1) {
    const firstClauseTokens = significantTokens(clauses[0]);
    const leadingAnatomy =
      firstClauseTokens.length >= 2 ? firstClauseTokens[0] : "";

    for (let i = 0; i < clauses.length; i++) {
      const clause = clauses[i];
      let hit = bestPackageForDiagnosis(clause, packages);
      if (
        !hit &&
        i > 0 &&
        leadingAnatomy &&
        !significantTokens(clause).includes(leadingAnatomy)
      ) {
        hit = bestPackageForDiagnosis(`${leadingAnatomy} ${clause}`, packages);
      }
      add(hit);
    }
  }

  if (matched.length === 0) {
    add(bestPackageForDiagnosis(trimmed, packages));
  }

  return matched;
}
