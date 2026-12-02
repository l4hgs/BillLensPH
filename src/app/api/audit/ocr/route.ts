import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import {
  extractMultiPageBillWithGemini,
  inferFacilityOwnershipFromHospitalName,
  type GeminiVisionOptions,
} from "@/lib/gemini";
import {
  normalizeEligibilitySnapshot,
  normalizeStatutoryDiscountSelection,
  runAuditEngine,
} from "@/lib/auditEngine";
import { loadCandidatePackagesForBill } from "@/lib/packageCatalog";
import { checkRateLimit, rateLimitResponse } from "@/lib/rateLimit";
import {
  isOwnedStoragePath,
  validateExtractedHospitalBill,
  validateUploadedPayload,
} from "@/lib/uploadSecurity";
import type { Json } from "@/lib/supabase/database.types";
import type {
  EligibilitySnapshot,
  FacilityOwnership,
  FacilityOwnershipSelection,
  StatutoryDiscountSelection,
  StatutoryDiscountType,
} from "@/types/audit";

export const maxDuration = 60; // Allow sufficient time for multimodal AI processing
const MAX_OCR_PAGES = 10;
const MAX_TOTAL_DECODED_BYTES = 15 * 1024 * 1024; // 15 MB

function estimateBase64DecodedBytes(base64: string): number {
  const cleaned = base64.replace(/^data:[^;]+;base64,/, "").replace(/\s+/g, "");
  const padding = cleaned.endsWith("==") ? 2 : cleaned.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((cleaned.length * 3) / 4) - padding);
}

interface StagedFileRecord {
  path: string;
  mime_type?: string;
  original_name?: string;
}

interface InlinePagePayload {
  imageBase64: string;
  mimeType?: string;
}

function inferMimeType(filePath: string, explicitMime?: string): string {
  if (explicitMime) return explicitMime;
  if (filePath.endsWith(".png")) return "image/png";
  if (filePath.endsWith(".webp")) return "image/webp";
  if (filePath.endsWith(".pdf")) return "application/pdf";
  return "image/jpeg";
}

export async function POST(req: NextRequest) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json(
        { error: "Authentication required." },
        { status: 401 }
      );
    }

    const rateCheck = checkRateLimit(`ocr:${user.id}`, {
      limit: 10,
      windowMs: 10 * 60 * 1000,
    });
    if (!rateCheck.allowed) {
      return rateLimitResponse(rateCheck.retryAfterSeconds);
    }

    let body: Record<string, unknown>;
    try {
      const parsed = await req.json();
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return NextResponse.json(
          { error: "Invalid JSON request body." },
          { status: 400 }
        );
      }
      body = parsed as Record<string, unknown>;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body." },
        { status: 400 }
      );
    }

    const {
      auditId,
      imageBase64,
      mimeType,
      pages,
      isSeniorOrPwd,
      statutoryDiscountType,
      statutory_discount_type: statutoryDiscountTypeSnake,
      facilityType,
      facility_type: facilityTypeSnake,
      eligibilitySnapshot,
      eligibility_snapshot: eligibilitySnapshotSnake,
    } = body as {
      auditId?: string;
      imageBase64?: string;
      mimeType?: string;
      pages?: InlinePagePayload[];
      isSeniorOrPwd?: boolean;
      statutoryDiscountType?: unknown;
      statutory_discount_type?: unknown;
      facilityType?: unknown;
      facility_type?: unknown;
      eligibilitySnapshot?: unknown;
      eligibility_snapshot?: unknown;
    };

    const targetAuditId = auditId || `audit-${Date.now()}`;
    let existingRaw: Record<string, Json | undefined> = {};

    // 1. Verify the PhilHealth package catalog is populated (fast head-only check)
    //    before invoking Vision OCR, avoiding a full-table scan across 9,000+ rows.
    const { count: catalogCount, error: catalogCheckErr } = await supabase
      .from("philhealth_packages")
      .select("id", { count: "exact", head: true });
    if (catalogCheckErr || !catalogCount || catalogCount === 0) {
      return NextResponse.json(
        {
          error: catalogCheckErr
            ? `Could not reach PhilHealth catalog: ${catalogCheckErr.message}`
            : "The PhilHealth package catalog is empty. Please seed philhealth_packages before running OCR.",
        },
        { status: 503 }
      );
    }

    // 2. Collect all page payloads (inline `pages[]`, inline `imageBase64`, or all staged files in Supabase Storage)
    const pageInputs: GeminiVisionOptions[] = [];
    let totalDecodedBytes = 0;

    if (Array.isArray(pages) && pages.length > 0) {
      if (pages.length > MAX_OCR_PAGES) {
        return NextResponse.json(
          {
            error: `Too many statement pages (${pages.length}). Maximum allowed per request is ${MAX_OCR_PAGES}.`,
          },
          { status: 400 }
        );
      }
      for (const p of pages as InlinePagePayload[]) {
        if (p && typeof p.imageBase64 === "string" && p.imageBase64.trim()) {
          const check = validateUploadedPayload(p.imageBase64, p.mimeType);
          if (!check.valid) {
            return NextResponse.json({ error: check.error }, { status: 400 });
          }
          totalDecodedBytes += estimateBase64DecodedBytes(p.imageBase64);
          if (totalDecodedBytes > MAX_TOTAL_DECODED_BYTES) {
            return NextResponse.json(
              {
                error:
                  "Total statement payload exceeds the 15 MB limit. Please compress or upload fewer pages.",
              },
              { status: 413 }
            );
          }
          pageInputs.push({
            base64Data: p.imageBase64,
            mimeType: check.mimeType,
          });
        }
      }
    } else if (typeof imageBase64 === "string" && imageBase64.trim()) {
      const check = validateUploadedPayload(imageBase64, mimeType);
      if (!check.valid) {
        return NextResponse.json({ error: check.error }, { status: 400 });
      }
      totalDecodedBytes += estimateBase64DecodedBytes(imageBase64);
      if (totalDecodedBytes > MAX_TOTAL_DECODED_BYTES) {
        return NextResponse.json(
          {
            error:
              "Total statement payload exceeds the 15 MB limit. Please compress the image and try again.",
          },
          { status: 413 }
        );
      }
      pageInputs.push({
        base64Data: imageBase64,
        mimeType: check.mimeType,
      });
    }

    if (auditId && pageInputs.length === 0) {
      const { data: auditRecord, error: auditFetchErr } = await supabase
        .from("audits")
        .select("*")
        .eq("id", auditId)
        .eq("user_id", user.id)
        .single();

      if (auditFetchErr || !auditRecord) {
        return NextResponse.json(
          {
            error: "Audit record not found.",
          },
          { status: 404 }
        );
      }

      existingRaw = (auditRecord.raw_extracted_data ?? {}) as Record<
        string,
        Json | undefined
      >;

      const rawMeta = auditRecord.raw_extracted_data as {
        files?: StagedFileRecord[];
        storage_paths?: string[];
      } | null;

      const stagedFiles: StagedFileRecord[] =
        Array.isArray(rawMeta?.files) && rawMeta.files.length > 0
          ? rawMeta.files
          : Array.isArray(rawMeta?.storage_paths)
            ? rawMeta.storage_paths.map((p) => ({ path: p }))
            : [];

      if (stagedFiles.length === 0) {
        return NextResponse.json(
          { error: "No staged file paths found in this audit record." },
          { status: 400 }
        );
      }

      if (stagedFiles.length > MAX_OCR_PAGES) {
        return NextResponse.json(
          {
            error: `Too many staged pages (${stagedFiles.length}). Maximum allowed per request is ${MAX_OCR_PAGES}.`,
          },
          { status: 400 }
        );
      }

      // Download EVERY staged page in order so multi-page SOAs never drop pages 2..N
      for (const staged of stagedFiles) {
        if (!staged.path) continue;
        if (!isOwnedStoragePath(staged.path, user.id)) {
          return NextResponse.json(
            { error: "Forbidden: Invalid or unowned statement file path." },
            { status: 403 }
          );
        }
        const { data: fileBlob, error: downloadErr } = await supabase.storage
          .from("bill-uploads")
          .download(staged.path);

        if (downloadErr || !fileBlob) {
          console.error(
            `Failed to download staged file "${staged.path}" from storage:`,
            downloadErr
          );
          return NextResponse.json(
            {
              error:
                "Could not retrieve one of the uploaded statement pages from secure storage.",
            },
            { status: 500 }
          );
        }

        const arrayBuffer = await fileBlob.arrayBuffer();
        totalDecodedBytes += arrayBuffer.byteLength;
        if (totalDecodedBytes > MAX_TOTAL_DECODED_BYTES) {
          return NextResponse.json(
            {
              error:
                "Total statement payload exceeds the 15 MB limit. Please compress or upload fewer pages.",
            },
            { status: 413 }
          );
        }
        pageInputs.push({
          base64Data: Buffer.from(arrayBuffer).toString("base64"),
          mimeType: inferMimeType(staged.path, staged.mime_type),
        });
      }
    } else if (auditId) {
      // Preserve existing raw_extracted_data metadata when auditId is passed alongside inline pages
      const { data: auditRecord } = await supabase
        .from("audits")
        .select("raw_extracted_data")
        .eq("id", auditId)
        .eq("user_id", user.id)
        .maybeSingle();
      if (auditRecord?.raw_extracted_data) {
        existingRaw = auditRecord.raw_extracted_data as Record<
          string,
          Json | undefined
        >;
      }
    }

    if (pageInputs.length === 0) {
      return NextResponse.json(
        {
          error:
            "Missing required bill image (provide auditId with staged files, pages[], or imageBase64).",
        },
        { status: 400 }
      );
    }

    // 3. Run Gemini Flash Vision OCR across all pages and merge
    const extractedData = await extractMultiPageBillWithGemini(pageInputs);

    // 3.0 Document Classification Gate: reject non-hospital/non-bill uploads
    //     BEFORE running catalog queries or persisting any audit record, and
    //     delete any staged Storage files + draft audit row (RA 10173).
    const billValidation = validateExtractedHospitalBill(extractedData);
    if (!billValidation.valid) {
      const cleanupPaths = new Set<string>();
      const rawMeta = existingRaw as {
        files?: StagedFileRecord[];
        storage_paths?: unknown[];
      };
      if (Array.isArray(rawMeta.files)) {
        for (const f of rawMeta.files) {
          if (f?.path && isOwnedStoragePath(f.path, user.id)) {
            cleanupPaths.add(f.path.trim());
          }
        }
      }
      if (Array.isArray(rawMeta.storage_paths)) {
        for (const p of rawMeta.storage_paths) {
          if (typeof p === "string" && isOwnedStoragePath(p, user.id)) {
            cleanupPaths.add(p.trim());
          }
        }
      }

      if (cleanupPaths.size > 0) {
        try {
          await supabase.storage
            .from("bill-uploads")
            .remove(Array.from(cleanupPaths));
        } catch (cleanupErr) {
          console.warn(
            "Could not remove rejected non-bill storage files:",
            cleanupErr
          );
        }
      }

      if (auditId) {
        try {
          await supabase
            .from("audits")
            .delete()
            .eq("id", auditId)
            .eq("user_id", user.id);
        } catch (draftDeleteErr) {
          console.warn(
            "Could not delete rejected draft audit row:",
            draftDeleteErr
          );
        }
      }

      return NextResponse.json(
        {
          error: billValidation.error,
          message: billValidation.message,
          detectedDocumentType: billValidation.detectedDocumentType,
        },
        { status: 422 }
      );
    }

    // 3a. Load targeted candidate packages for the extracted codes, diagnosis,
    //     service date, and line items (fallback when codes/diagnosis are absent)
    const diagnosisParts = Array.from(
      new Set(
        [extractedData.primary_diagnosis, extractedData.diagnosis_or_procedure]
          .map((s) => s?.trim())
          .filter((s): s is string => Boolean(s))
      )
    );
    const serviceDate =
      extractedData.admission_date ||
      extractedData.discharge_date ||
      extractedData.statement_date ||
      undefined;
    const lineItemDescriptions = (extractedData.line_items ?? [])
      .map((i) => i.description)
      .filter((d): d is string => typeof d === "string" && d.trim().length > 0);

    const catalog = await loadCandidatePackagesForBill(supabase, {
      codes: extractedData.case_rate_codes_detected,
      diagnosisText: diagnosisParts.join(" — ") || undefined,
      serviceDate,
      lineItemDescriptions,
    });
    if (catalog.error) {
      return NextResponse.json({ error: catalog.error }, { status: 503 });
    }

    // 4. Run Automated PhilHealth & Statutory Audit Engine
    // When `statutory_discount_type` is `"auto"` (or omitted), delegate to Gemini Vision +
    // `sanitizeExtractedBill()` + `runAuditEngine()` for auto-detection (with the `patient_age < 60`
    // guard against false `"senior"` inference). When the user explicitly selects `"regular"`,
    // `"senior"`, or `"pwd"`, pass it through as an explicit manual override (still subject to
    // the `< 60` age guard for `"senior"` unless explicit Senior/OSCA text appears on the SOA).
    const rawPrivilegeParam =
      statutoryDiscountType ?? statutoryDiscountTypeSnake;
    let privilegeSelection: StatutoryDiscountSelection;
    if (rawPrivilegeParam !== undefined && rawPrivilegeParam !== null) {
      privilegeSelection =
        normalizeStatutoryDiscountSelection(rawPrivilegeParam);
    } else if (typeof isSeniorOrPwd === "boolean") {
      privilegeSelection = isSeniorOrPwd
        ? extractedData.statutory_discount_type === "pwd"
          ? "pwd"
          : "senior"
        : "regular";
    } else if (
      existingRaw.statutory_discount_type !== undefined &&
      existingRaw.statutory_discount_type !== null
    ) {
      privilegeSelection = normalizeStatutoryDiscountSelection(
        existingRaw.statutory_discount_type
      );
    } else if (typeof existingRaw.is_senior_or_pwd === "boolean") {
      privilegeSelection = existingRaw.is_senior_or_pwd
        ? extractedData.statutory_discount_type === "pwd"
          ? "pwd"
          : "senior"
        : "regular";
    } else {
      privilegeSelection = "auto";
    }

    const inferredFacilityOwnership: FacilityOwnership =
      extractedData.facility_ownership === "government" ||
      extractedData.facility_ownership === "private"
        ? extractedData.facility_ownership
        : extractedData.eligibility_snapshot?.facility_ownership ===
              "government" ||
            extractedData.eligibility_snapshot?.facility_ownership === "private"
          ? extractedData.eligibility_snapshot.facility_ownership
          : inferFacilityOwnershipFromHospitalName(extractedData.hospital_name);

    const rawFacilityParam = facilityType ?? facilityTypeSnake;
    const normalizedFacilityParam: FacilityOwnershipSelection | undefined =
      typeof rawFacilityParam === "string"
        ? (() => {
            const norm = rawFacilityParam.trim().toLowerCase();
            if (norm === "government" || norm === "private" || norm === "auto") {
              return norm;
            }
            return undefined;
          })()
        : undefined;

    const rawEligibilityInput =
      eligibilitySnapshot ??
      eligibilitySnapshotSnake ??
      existingRaw.eligibility_snapshot ??
      extractedData.eligibility_snapshot;

    const mergedEligibilityInput =
      normalizedFacilityParam !== undefined
        ? {
            ...(rawEligibilityInput &&
            typeof rawEligibilityInput === "object" &&
            !Array.isArray(rawEligibilityInput)
              ? (rawEligibilityInput as Record<string, unknown>)
              : {}),
            facility_ownership: normalizedFacilityParam,
          }
        : rawEligibilityInput;

    const resolvedEligibility: EligibilitySnapshot =
      normalizeEligibilitySnapshot(
        mergedEligibilityInput,
        inferredFacilityOwnership
      );

    const auditResult = runAuditEngine(extractedData, {
      auditId: targetAuditId,
      statutoryDiscountType: privilegeSelection,
      facilityType: normalizedFacilityParam,
      eligibilitySnapshot: resolvedEligibility,
      referencePackages: catalog.packages,
      statutoryRule: catalog.statutoryRule,
      statutoryRules: catalog.statutoryRules,
    });

    // 5. Persist results (always overwrite stale statutory_discount_type in Supabase)
    if (auditId && user) {
      const updatedRaw = {
        ...existingRaw,
        status: "ocr_complete",
        page_count: pageInputs.length,
        statutory_discount_type: auditResult.statutory_discount_type,
        is_senior_or_pwd: auditResult.statutory_discount_type !== "regular",
        eligibility_snapshot: resolvedEligibility as unknown as Json,
        ocr: extractedData as unknown as Json,
        overrides: {},
      };

      const fullUpdatePayload: {
        hospital_name: string;
        total_billed: number;
        estimated_out_of_pocket: number;
        statutory_discount_type?: StatutoryDiscountType;
        eligibility_snapshot?: Json;
        raw_extracted_data: Json;
        audit_results: Json;
      } = {
        hospital_name: auditResult.hospital_name,
        total_billed: auditResult.gross_total,
        estimated_out_of_pocket: auditResult.fair_out_of_pocket,
        statutory_discount_type: auditResult.statutory_discount_type,
        eligibility_snapshot: resolvedEligibility as unknown as Json,
        raw_extracted_data: updatedRaw as unknown as Json,
        audit_results: auditResult as unknown as Json,
      };

      let { error: updateErr } = await supabase
        .from("audits")
        .update(fullUpdatePayload)
        .eq("id", auditId)
        .eq("user_id", user.id);

      if (
        updateErr &&
        /eligibility_snapshot|statutory_discount_type/i.test(updateErr.message)
      ) {
        const fallbackPayload = { ...fullUpdatePayload };
        if (/statutory_discount_type/i.test(updateErr.message)) {
          delete fallbackPayload.statutory_discount_type;
        }
        if (/eligibility_snapshot/i.test(updateErr.message)) {
          delete fallbackPayload.eligibility_snapshot;
        }
        const retry = await supabase
          .from("audits")
          .update(fallbackPayload)
          .eq("id", auditId)
          .eq("user_id", user.id);
        updateErr = retry.error;

        if (
          updateErr &&
          /eligibility_snapshot|statutory_discount_type/i.test(updateErr.message)
        ) {
          delete fallbackPayload.statutory_discount_type;
          delete fallbackPayload.eligibility_snapshot;
          const retry2 = await supabase
            .from("audits")
            .update(fallbackPayload)
            .eq("id", auditId)
            .eq("user_id", user.id);
          updateErr = retry2.error;
        }
      }

      if (updateErr) {
        console.error(
          "Could not update audit record in database:",
          updateErr.message
        );
        return NextResponse.json(
          {
            error:
              "Statement was analyzed, but saving the audit results failed. Please try again.",
          },
          { status: 500 }
        );
      }
    }

    return NextResponse.json({
      success: true,
      auditId: targetAuditId,
      pageCount: pageInputs.length,
      extracted: extractedData,
      audit: auditResult,
    });
  } catch (err: unknown) {
    console.error("OCR Audit API Route error:", err);
    return NextResponse.json(
      {
        error:
          "Unable to process the statement right now. Please try again shortly.",
      },
      { status: 500 }
    );
  }
}
