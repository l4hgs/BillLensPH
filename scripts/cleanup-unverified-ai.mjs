#!/usr/bin/env node
/**
 * BillLens PH — Unverified AI Case-Rate Cleanup Script
 * ====================================================
 * Audits `public.philhealth_packages` for any unverified AI-discovered rows
 * (`is_verified = false` or `source_url ILIKE 'ai_grounded%'`) and safely
 * removes redundant or all AI rows with before/after verification counts.
 *
 * Usage:
 *   npm run cleanup:ai-rates -- --dry-run
 *   npm run cleanup:ai-rates -- --duplicates-only
 *   npm run cleanup:ai-rates -- --all
 */

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";

const NON_BILLABLE_SCREENING_RE = /^Z0[0-3](?:\.|$)/i;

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
    mode: "duplicates-only",
    dryRun: false,
  };

  for (const token of argv) {
    if (token === "--all") {
      args.mode = "all";
    } else if (token === "--duplicates-only") {
      args.mode = "duplicates-only";
    } else if (token === "--dry-run") {
      args.dryRun = true;
    }
  }

  return args;
}

async function fetchCatalogCounts(supabase, todayIso) {
  const [activeVerified, historicalVerified, unverified] = await Promise.all([
    supabase
      .from("philhealth_packages")
      .select("id", { count: "exact", head: true })
      .eq("is_verified", true)
      .or(`effective_to.is.null,effective_to.gte.${todayIso}`),
    supabase
      .from("philhealth_packages")
      .select("id", { count: "exact", head: true })
      .eq("is_verified", true)
      .lt("effective_to", todayIso),
    supabase
      .from("philhealth_packages")
      .select("id", { count: "exact", head: true })
      .or("is_verified.eq.false,source_url.ilike.ai_grounded%"),
  ]);

  if (activeVerified.error) throw new Error(activeVerified.error.message);
  if (historicalVerified.error) throw new Error(historicalVerified.error.message);
  if (unverified.error) throw new Error(unverified.error.message);

  return {
    activeVerified: activeVerified.count ?? 0,
    historicalVerified: historicalVerified.count ?? 0,
    unverified: unverified.count ?? 0,
  };
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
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

  const todayIso = new Date().toISOString().slice(0, 10);
  const beforeCounts = await fetchCatalogCounts(supabase, todayIso);

  console.log("=== BEFORE COUNTS ===");
  console.log(
    `Active Verified: ${beforeCounts.activeVerified} | Historical Verified: ${beforeCounts.historicalVerified} | Unverified AI: ${beforeCounts.unverified}`
  );

  const { data: unverifiedRows, error: fetchErr } = await supabase
    .from("philhealth_packages")
    .select(
      "id, case_code, procedure_keyword, total_case_rate, effective_from, source_url, is_verified"
    )
    .or("is_verified.eq.false,source_url.ilike.ai_grounded%")
    .order("case_code", { ascending: true });

  if (fetchErr) {
    throw new Error(`Failed to query unverified packages: ${fetchErr.message}`);
  }

  const rows = unverifiedRows ?? [];
  if (rows.length === 0) {
    console.log("No unverified AI-discovered rows found. Catalog is already 100% verified.");
    return;
  }

  const candidateCodes = Array.from(
    new Set(rows.map((r) => String(r.case_code || "").trim()).filter(Boolean))
  );

  const verifiedCodeSet = new Set();
  if (candidateCodes.length > 0) {
    const { data: verifiedMatches, error: vErr } = await supabase
      .from("philhealth_packages")
      .select("case_code")
      .eq("is_verified", true)
      .in("case_code", candidateCodes);
    if (vErr) {
      throw new Error(`Failed to check verified sibling codes: ${vErr.message}`);
    }
    for (const v of verifiedMatches ?? []) {
      if (v.case_code) {
        verifiedCodeSet.add(String(v.case_code).trim().toUpperCase());
      }
    }
  }

  console.log(`\nFound ${rows.length} unverified / AI-grounded row(s):`);
  const targets = [];

  for (const row of rows) {
    const normCode = String(row.case_code || "").trim().toUpperCase();
    const hasVerifiedSibling = verifiedCodeSet.has(normCode);
    const isNonBillableScreening = NON_BILLABLE_SCREENING_RE.test(normCode);
    const shouldDelete =
      args.mode === "all" || hasVerifiedSibling || isNonBillableScreening;

    if (shouldDelete) {
      targets.push(row);
    }

    console.log(
      `  - [${row.case_code}] ${row.procedure_keyword} | PHP ${row.total_case_rate} | eff=${row.effective_from} | verified=${row.is_verified} | src=${row.source_url || "null"} | id=${row.id} | verifiedSibling=${hasVerifiedSibling}`
    );
  }

  console.log(
    `\nMode: --${args.mode}${args.dryRun ? " --dry-run" : ""} -> ${targets.length} of ${rows.length} row(s) selected for deletion.`
  );

  if (args.dryRun) {
    console.log("Dry-run complete — no database rows were deleted.");
    return;
  }

  if (targets.length === 0) {
    console.log("No rows matched deletion criteria.");
    return;
  }

  const targetIds = targets.map((t) => t.id);
  const { error: deleteErr } = await supabase
    .from("philhealth_packages")
    .delete()
    .in("id", targetIds);

  if (deleteErr) {
    throw new Error(`Failed to delete unverified packages: ${deleteErr.message}`);
  }

  console.log(`Deleted ${targetIds.length} unverified AI row(s).`);

  const afterCounts = await fetchCatalogCounts(supabase, todayIso);
  console.log("\n=== AFTER COUNTS ===");
  console.log(
    `Active Verified: ${afterCounts.activeVerified} | Historical Verified: ${afterCounts.historicalVerified} | Unverified AI: ${afterCounts.unverified}`
  );
}

const isMain =
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  main().catch((err) => {
    console.error(
      "AI rate cleanup failed:",
      err instanceof Error ? err.message : err
    );
    process.exit(1);
  });
}
