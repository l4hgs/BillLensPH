#!/usr/bin/env node
/**
 * BillLens PH — Deterministic Bulk PhilHealth ACR Importer
 * ========================================================
 * Imports up to 10,000+ PhilHealth All Case Rates (ACR) rows from CSV or JSON
 * in 500-row batches with official RVS (60/40) / ICD-10 (70/30) split rules,
 * deterministic category classification, and atomic version chaining.
 *
 * Usage:
 *   npm run import:acr -- --file ./annex.csv --circular PC-2024-0037 --effective-from 2025-01-01
 *   npm run import:acr -- --file ./supabase/seeds/philhealth_catalog.json --circular PC-2024-0037 --effective-from 2025-01-01 --dry-run
 */

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";

export const BATCH_SIZE = 500;
export const VALID_CATEGORIES = new Set([
  "Surgical",
  "Medical",
  "Cardiovascular",
  "Maternal",
  "Renal",
  "General",
]);

function round2(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function isRvsProcedureCode(caseCode) {
  return /^\d{4,6}$/.test(String(caseCode || "").trim());
}

export function formatCircularNumber(rawCircular) {
  const cleaned = String(rawCircular || "").trim();
  if (!cleaned) return "PC-2024-0037";
  if (/^PC-/i.test(cleaned)) {
    return `PC-${cleaned.slice(3)}`;
  }
  return `PC-${cleaned}`;
}

export function stripCircularPrefix(circularNumber) {
  return formatCircularNumber(circularNumber).replace(/^PC-/i, "");
}

export function subtractOneDay(isoDate) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(isoDate || "").trim());
  if (!m) return "2024-12-31";
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  dt.setUTCDate(dt.getUTCDate() - 1);
  return dt.toISOString().slice(0, 10);
}

/**
 * Reconciles HCI/PF splits for bulk circular imports:
 * - Preserves explicit splits whenever `hci_fee > 0 || prof_fee > 0`
 *   (so zero-PF packages like Hemodialysis 90935 keep `prof_fee === 0`).
 * - Only derives 60/40 (numeric RVS) or 70/30 (alphanumeric ICD-10) when
 *   both `hci_fee === 0 && prof_fee === 0` and `total_case_rate > 0`.
 */
export function reconcileBulkPackageSplit(rawHci, rawProf, rawTotal, caseCode) {
  const hci = Math.max(0, Number(rawHci) || 0);
  const pf = Math.max(0, Number(rawProf) || 0);
  const total = Math.max(0, Number(rawTotal) || 0);

  if (hci > 0 || pf > 0) {
    const sum = round2(hci + pf);
    return {
      hci_fee: round2(hci),
      prof_fee: round2(pf),
      total_case_rate:
        total > 0 && Math.abs(sum - total) <= 1 ? round2(total) : sum,
    };
  }

  if (total > 0) {
    const hciRatio = isRvsProcedureCode(caseCode) ? 0.6 : 0.7;
    const derivedHci = round2(total * hciRatio);
    const derivedPf = round2(total - derivedHci);
    return {
      hci_fee: derivedHci,
      prof_fee: derivedPf,
      total_case_rate: round2(total),
    };
  }

  return { hci_fee: 0, prof_fee: 0, total_case_rate: 0 };
}

export function inferPackageCategory(keyword, caseCode) {
  const k = String(keyword || "").toLowerCase();
  const c = String(caseCode || "").trim().toUpperCase();

  if (
    /(cholecystectomy|appendectomy|cataract|hernia|herniorrhaphy|hysterectomy|repair|thyroidectomy|mastectomy|laparoscop|craniotomy|amputation|excision|resection|arthroplasty|fracture|debridement|tonsillectomy|prostatectomy)/i.test(
      k
    )
  ) {
    return "Surgical";
  }
  if (
    /(coronary|angio|cardiac|hypertens|myocardial|arrhythmia|heart|aortic|pacemaker|stent|bypass|valve)/i.test(
      k
    ) ||
    /^I\d/.test(c)
  ) {
    return "Cardiovascular";
  }
  if (
    /(delivery|cesarean|caesarean|matern|nsd|obstetric|pregnan|ectopic|pre-?eclampsia|eclampsia|postpartum|abortion)/i.test(
      k
    ) ||
    /^O\d/.test(c) ||
    c === "59400" ||
    c === "59510"
  ) {
    return "Maternal";
  }
  if (
    /(dialysis|hemodialysis|peritoneal|renal|kidney|nephrit|nephrolith|ureter|urinary|pyelonephritis|uti)/i.test(
      k
    ) ||
    /^N[0-3]/.test(c) ||
    c === "90935"
  ) {
    return "Renal";
  }
  if (isRvsProcedureCode(c)) {
    return "Surgical";
  }
  if (
    /^[A-Z]/.test(c) ||
    /(pneumonia|dengue|gastroenteritis|diabetes|asthma|sepsis|typhoid|tuberculosis|stroke|infarction|bronchitis|infection|fever)/i.test(
      k
    )
  ) {
    return "Medical";
  }
  return "General";
}

export function defaultInclusiveItems(caseCode) {
  if (isRvsProcedureCode(caseCode)) {
    return [
      "Standard operating room / procedure room use and nursing care",
      "Routine surgical supplies, sterile drapes, gloves, and suture materials",
      "Standard recovery room (PACU) monitoring",
    ];
  }
  return [
    "Standard ward accommodation and routine nursing care",
    "Essential diagnostic workup and routine laboratory tests",
    "Standard IV hydration supplies and first-line medications",
  ];
}

export function parseCsvLine(line) {
  const fields = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      fields.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

export function parseBulkCsv(csvText) {
  const lines = String(csvText || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length < 2) return [];

  const headers = parseCsvLine(lines[0]).map((h) =>
    h.replace(/^\uFEFF/, "").toLowerCase().replace(/\s+/g, "_")
  );

  const rows = [];
  for (let i = 1; i < lines.length; i += 1) {
    const cols = parseCsvLine(lines[i]);
    const record = {};
    headers.forEach((header, idx) => {
      record[header] = cols[idx] ?? "";
    });
    rows.push(record);
  }
  return rows;
}

export function normalizeBulkRow(raw, options) {
  const caseCode = String(
    raw.case_code || raw.code || raw.rvs_code || raw.icd_code || ""
  )
    .trim()
    .toUpperCase();
  const keyword = String(
    raw.procedure_keyword || raw.keyword || raw.description || ""
  ).trim();

  if (!caseCode || !keyword) {
    return null;
  }

  const parseNum = (val) => {
    if (typeof val === "number") return Number.isFinite(val) ? val : 0;
    const cleaned = String(val ?? "")
      .replace(/[₱P,\s]/gi, "")
      .trim();
    const num = Number(cleaned);
    return Number.isFinite(num) ? num : 0;
  };

  const split = reconcileBulkPackageSplit(
    parseNum(raw.hci_fee ?? raw.hci),
    parseNum(raw.prof_fee ?? raw.pf_fee ?? raw.pf),
    parseNum(raw.total_case_rate ?? raw.total_rate ?? raw.case_rate ?? raw.rate),
    caseCode
  );

  if (split.total_case_rate <= 0) {
    return null;
  }

  const rawCategory = String(raw.category || "").trim();
  const category = VALID_CATEGORIES.has(rawCategory)
    ? rawCategory
    : inferPackageCategory(keyword, caseCode);

  let inclusiveItems = [];
  if (Array.isArray(raw.inclusive_items)) {
    inclusiveItems = raw.inclusive_items
      .map((s) => String(s || "").trim())
      .filter(Boolean);
  } else if (typeof raw.inclusive_items === "string" && raw.inclusive_items.trim()) {
    inclusiveItems = raw.inclusive_items
      .split(/[|\n;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (inclusiveItems.length === 0) {
    inclusiveItems = defaultInclusiveItems(caseCode);
  }

  const circularNumber = formatCircularNumber(options.circular);
  const circularId = stripCircularPrefix(circularNumber);

  return {
    case_code: caseCode,
    procedure_keyword: keyword,
    hci_fee: split.hci_fee,
    prof_fee: split.prof_fee,
    total_case_rate: split.total_case_rate,
    category,
    inclusive_items: inclusiveItems,
    circular_id: circularId,
    circular_number: circularNumber,
    effective_from: options.effectiveFrom,
    effective_to: null,
    superseded_by: null,
    source_url:
      String(raw.source_url || "").trim() ||
      `https://www.philhealth.gov.ph/circulars/${options.effectiveFrom.slice(0, 4)}/`,
    is_verified: true,
  };
}

export function loadRawRowsFromFile(filePath) {
  const absPath = path.resolve(filePath);
  const rawContent = fs.readFileSync(absPath, "utf8");
  const ext = path.extname(absPath).toLowerCase();

  if (ext === ".json") {
    const parsed = JSON.parse(rawContent);
    if (Array.isArray(parsed)) return parsed;
    if (Array.isArray(parsed.packages)) return parsed.packages;
    throw new Error("JSON file must be an array or an object with a `packages` array.");
  }

  return parseBulkCsv(rawContent);
}

function loadEnvFallback() {
  for (const envFile of [".env.local", ".env"]) {
    const full = path.resolve(process.cwd(), envFile);
    if (!fs.existsSync(full)) continue;
    const lines = fs.readFileSync(full, "utf8").split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (!process.env[key]) {
        process.env[key] = val;
      }
    }
  }
}

export function parseCliArgs(argv) {
  const args = {
    file: "",
    circular: "PC-2024-0037",
    effectiveFrom: "2025-01-01",
    noSupersede: false,
    dryRun: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--file" && argv[i + 1]) {
      args.file = argv[++i];
    } else if (token === "--circular" && argv[i + 1]) {
      args.circular = argv[++i];
    } else if (token === "--effective-from" && argv[i + 1]) {
      args.effectiveFrom = argv[++i];
    } else if (token === "--no-supersede") {
      args.noSupersede = true;
    } else if (token === "--dry-run") {
      args.dryRun = true;
    }
  }

  return args;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  if (!args.file) {
    console.error(
      "Usage: npm run import:acr -- --file <path.csv|path.json> --circular <PC-2024-0037> --effective-from <YYYY-MM-DD> [--no-supersede] [--dry-run]"
    );
    process.exit(1);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(args.effectiveFrom)) {
    console.error("--effective-from must be in YYYY-MM-DD format.");
    process.exit(1);
  }

  const rawRows = loadRawRowsFromFile(args.file);
  const dedupedByCode = new Map();
  let skipped = 0;

  for (const raw of rawRows) {
    const normalized = normalizeBulkRow(raw, {
      circular: args.circular,
      effectiveFrom: args.effectiveFrom,
    });
    if (!normalized) {
      skipped += 1;
      continue;
    }
    dedupedByCode.set(normalized.case_code, normalized);
  }

  const rows = Array.from(dedupedByCode.values());
  const circularNumber = formatCircularNumber(args.circular);
  const closeDate = subtractOneDay(args.effectiveFrom);

  const categoryCounts = {};
  for (const r of rows) {
    categoryCounts[r.category] = (categoryCounts[r.category] || 0) + 1;
  }

  console.log(
    `Parsed ${rows.length} unique ACR package(s) from ${args.file} (skipped ${skipped}).`
  );
  console.log(
    `Circular: ${circularNumber} | Effective From: ${args.effectiveFrom} | Version Chaining: ${
      args.noSupersede ? "OFF (--no-supersede)" : `Close prior rows at ${closeDate}`
    }`
  );
  console.log("Category breakdown:", JSON.stringify(categoryCounts));

  if (args.dryRun) {
    console.log("Dry-run sample (first 3 normalized rows):");
    console.log(JSON.stringify(rows.slice(0, 3), null, 2));
    console.log("Dry-run complete — no database writes performed.");
    return;
  }

  loadEnvFallback();
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !serviceRoleKey) {
    console.error(
      "Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY environment variable."
    );
    process.exit(1);
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  let totalUpserted = 0;
  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    const batch = rows.slice(i, i + BATCH_SIZE);
    const batchCodes = batch.map((r) => r.case_code);

    if (!args.noSupersede) {
      const { error: closeErr } = await supabase
        .from("philhealth_packages")
        .update({
          effective_to: closeDate,
          superseded_by: circularNumber,
        })
        .in("case_code", batchCodes)
        .lt("effective_from", args.effectiveFrom)
        .or(`effective_to.is.null,effective_to.gte.${args.effectiveFrom}`);

      if (closeErr) {
        throw new Error(
          `Version-chaining closeout failed on batch ${i / BATCH_SIZE + 1}: ${closeErr.message}`
        );
      }
    }

    const { error: upsertErr } = await supabase
      .from("philhealth_packages")
      .upsert(batch, { onConflict: "case_code,effective_from" });

    if (upsertErr) {
      throw new Error(
        `Upsert failed on batch ${i / BATCH_SIZE + 1}: ${upsertErr.message}`
      );
    }

    totalUpserted += batch.length;
    console.log(
      `Batch ${Math.floor(i / BATCH_SIZE) + 1}: upserted ${totalUpserted}/${rows.length} rows.`
    );
  }

  console.log(`Bulk ACR import complete: ${totalUpserted} rows synced.`);
}

const isMain =
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  main().catch((err) => {
    console.error("Bulk ACR import failed:", err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
