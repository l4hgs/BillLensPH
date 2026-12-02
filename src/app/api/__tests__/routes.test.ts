import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mockGetUser = vi.fn();
const mockExchangeCodeForSession = vi.fn();
const mockFrom = vi.fn();
const mockStorageRemove = vi.fn();
const mockExtractMultiPageBillWithGemini = vi.fn();
const mockLoadCandidatePackagesForBill = vi.fn();
const mockCookieGet = vi.fn();
const mockCookieSet = vi.fn();
const mockCookieGetAll = vi.fn(() => []);

const mockSupabaseClient = {
  auth: {
    getUser: mockGetUser,
    exchangeCodeForSession: mockExchangeCodeForSession,
  },
  from: mockFrom,
  storage: {
    from: () => ({
      remove: mockStorageRemove,
      download: vi.fn(),
    }),
  },
};

const mockCreateClient = vi.fn(async () => mockSupabaseClient);

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({
    get: mockCookieGet,
    set: mockCookieSet,
    getAll: mockCookieGetAll,
  })),
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: vi.fn(() => mockSupabaseClient),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: mockCreateClient,
}));

vi.mock("@/lib/gemini", async () => {
  const actual = await vi.importActual<typeof import("@/lib/gemini")>(
    "@/lib/gemini"
  );
  return {
    ...actual,
    extractMultiPageBillWithGemini: (...args: unknown[]) =>
      mockExtractMultiPageBillWithGemini(...args),
  };
});

vi.mock("@/lib/packageCatalog", async () => {
  const actual = await vi.importActual<typeof import("@/lib/packageCatalog")>(
    "@/lib/packageCatalog"
  );
  return {
    ...actual,
    loadCandidatePackagesForBill: (...args: unknown[]) =>
      mockLoadCandidatePackagesForBill(...args),
  };
});

function makePostRequest(url: string, body: string): NextRequest {
  return new NextRequest(url, {
    method: "POST",
    body,
    headers: { "content-type": "application/json" },
  });
}

describe("API Route Auth, Role & Validation Gates", () => {
  const originalGeminiKey = process.env.GEMINI_API_KEY;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.GEMINI_API_KEY = "test-gemini-key";
    mockCreateClient.mockResolvedValue(mockSupabaseClient);
    mockGetUser.mockResolvedValue({ data: { user: null } });
  });

  afterEach(() => {
    if (originalGeminiKey === undefined) {
      delete process.env.GEMINI_API_KEY;
    } else {
      process.env.GEMINI_API_KEY = originalGeminiKey;
    }
  });

  it("returns 401 for unauthenticated requests across all protected endpoints", async () => {
    const { POST: postOcr } = await import("@/app/api/audit/ocr/route");
    const { POST: postChat } = await import("@/app/api/audit/chat/route");
    const { POST: postRates } = await import("@/app/api/rates/route");
    const { DELETE: deleteAudit } = await import(
      "@/app/api/audit/[id]/route"
    );

    const ocrRes = await postOcr(
      makePostRequest("http://localhost/api/audit/ocr", "{}")
    );
    const chatRes = await postChat(
      makePostRequest("http://localhost/api/audit/chat", "{}")
    );
    const ratesRes = await postRates(
      makePostRequest("http://localhost/api/rates", "{}")
    );
    const deleteRes = await deleteAudit(
      new NextRequest("http://localhost/api/audit/audit-123", {
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: "audit-123" }) }
    );

    expect(ocrRes.status).toBe(401);
    expect(chatRes.status).toBe(401);
    expect(ratesRes.status).toBe(401);
    expect(deleteRes.status).toBe(401);
  });

  it("returns 400 for malformed JSON request bodies on POST endpoints", async () => {
    mockGetUser.mockResolvedValue({
      data: { user: { id: "user-123" } },
    });

    // Allow POST /api/rates to pass the admin gate so it reaches JSON parsing
    mockFrom.mockReturnValue({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: { role: "admin" },
            error: null,
          }),
        }),
      }),
    });

    const { POST: postOcr } = await import("@/app/api/audit/ocr/route");
    const { POST: postChat } = await import("@/app/api/audit/chat/route");
    const { POST: postRates } = await import("@/app/api/rates/route");

    const badJson = "{not-valid-json";

    const ocrRes = await postOcr(
      makePostRequest("http://localhost/api/audit/ocr", badJson)
    );
    const chatRes = await postChat(
      makePostRequest("http://localhost/api/audit/chat", badJson)
    );
    const ratesRes = await postRates(
      makePostRequest("http://localhost/api/rates", badJson)
    );

    expect(ocrRes.status).toBe(400);
    expect(chatRes.status).toBe(400);
    expect(ratesRes.status).toBe(400);

    expect(await ocrRes.json()).toEqual({ error: "Invalid JSON request body." });
    expect(await chatRes.json()).toEqual({ error: "Invalid JSON request body." });
    expect(await ratesRes.json()).toEqual({
      error: "Invalid JSON request body.",
    });
  });

  it("returns 403 when a non-admin member attempts POST /api/rates", async () => {
    mockGetUser.mockResolvedValue({
      data: { user: { id: "member-1" } },
    });

    mockFrom.mockReturnValue({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: { role: "member" },
            error: null,
          }),
        }),
      }),
    });

    const { POST: postRates } = await import("@/app/api/rates/route");
    const res = await postRates(
      makePostRequest(
        "http://localhost/api/rates",
        JSON.stringify({ case_code: "47562", procedure_keyword: "Test" })
      )
    );

    expect(res.status).toBe(403);
  });

  it("returns sanitized 500 payloads without leaking raw stack traces or internal details", async () => {
    const consoleErrSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    mockCreateClient.mockRejectedValue(
      new Error("INTERNAL_DB_FAILURE: postgres://secret-host/db")
    );

    const { POST: postOcr } = await import("@/app/api/audit/ocr/route");
    const { POST: postChat } = await import("@/app/api/audit/chat/route");
    const { POST: postRates } = await import("@/app/api/rates/route");
    const { DELETE: deleteAudit } = await import(
      "@/app/api/audit/[id]/route"
    );

    const responses = await Promise.all([
      postOcr(makePostRequest("http://localhost/api/audit/ocr", "{}")),
      postChat(makePostRequest("http://localhost/api/audit/chat", "{}")),
      postRates(makePostRequest("http://localhost/api/rates", "{}")),
      deleteAudit(
        new NextRequest("http://localhost/api/audit/audit-123", {
          method: "DELETE",
        }),
        { params: Promise.resolve({ id: "audit-123" }) }
      ),
    ]);

    for (const res of responses) {
      expect(res.status).toBe(500);
      const text = await res.text();
      expect(text).not.toContain("INTERNAL_DB_FAILURE");
      expect(text).not.toContain("postgres://");
      expect(text).not.toContain("secret-host");
    }

    consoleErrSpy.mockRestore();
  });

  it("wires 'auto' vs explicit privilege and facility_type overrides in POST /api/audit/ocr", async () => {
    const { sanitizeExtractedBill } = await import("@/lib/gemini");
    const { DEFAULT_ELIGIBILITY_SNAPSHOT } = await import("@/lib/auditEngine");
    const { POST: postOcr } = await import("@/app/api/audit/ocr/route");

    mockGetUser.mockResolvedValue({
      data: { user: { id: "ocr-auto-user-1" } },
    });
    mockFrom.mockReturnValue({
      select: () => ({ count: 10, error: null }),
    });
    mockLoadCandidatePackagesForBill.mockResolvedValue({
      packages: [],
      statutoryRule: undefined,
      statutoryRules: [],
      error: null,
    });

    // Valid tiny 1x1 PNG data payload so upload payload validation passes
    const validPngBase64 =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

    // 1. St. Mary's General Hospital (Age: 68 – Senior Citizen ID #SC-2026-8841) with Auto -> Senior (60+) & Private
    mockExtractMultiPageBillWithGemini.mockResolvedValueOnce(
      sanitizeExtractedBill({
        is_hospital_bill: true,
        hospital_name: "St. Mary's General Hospital",
        patient_name: "Reyes, Jose (Age: 68 – Senior Citizen ID #SC-2026-8841)",
        admission_date: "2026-03-10",
        discharge_date: "2026-03-12",
        case_rate_codes_detected: [],
        line_items: [
          {
            id: "1",
            description: "Private Room Accommodation",
            category: "Room & Board",
            quantity: 2,
            unit_price: 5000,
            total_amount: 10000,
          },
        ],
        gross_total: 10000,
        philhealth_total: 0,
        senior_pwd_discount_total: 0,
        net_balance_due: 10000,
      })
    );

    const stMarysRes = await postOcr(
      makePostRequest(
        "http://localhost/api/audit/ocr",
        JSON.stringify({
          imageBase64: validPngBase64,
          mimeType: "image/png",
          statutoryDiscountType: "auto",
          eligibilitySnapshot: DEFAULT_ELIGIBILITY_SNAPSHOT,
        })
      )
    );
    expect(stMarysRes.status).toBe(200);
    const stMarysJson = await stMarysRes.json();
    expect(stMarysJson.audit.statutory_discount_type).toBe("senior");
    expect(stMarysJson.audit.facility_ownership).toBe("private");

    // 2. Manila Doctors Hospital (Arazo, Edna C. 54/F) with Auto -> Regular & Private Hospital
    mockExtractMultiPageBillWithGemini.mockResolvedValueOnce(
      sanitizeExtractedBill({
        is_hospital_bill: true,
        hospital_name: "Manila Doctors Hospital",
        patient_name: "Arazo, Edna C. 54/F",
        admission_date: "2026-03-14",
        discharge_date: "2026-03-16",
        case_rate_codes_detected: [],
        is_senior_or_pwd: true,
        statutory_discount_type: "senior",
        line_items: [
          {
            id: "1",
            description: "Semi-Private Room",
            category: "Room & Board",
            quantity: 2,
            unit_price: 4500,
            total_amount: 9000,
          },
        ],
        gross_total: 9000,
        philhealth_total: 0,
        senior_pwd_discount_total: 0,
        net_balance_due: 9000,
      })
    );

    const manilaDoctorsRes = await postOcr(
      makePostRequest(
        "http://localhost/api/audit/ocr",
        JSON.stringify({
          imageBase64: validPngBase64,
          mimeType: "image/png",
          statutoryDiscountType: "auto",
          eligibilitySnapshot: DEFAULT_ELIGIBILITY_SNAPSHOT,
        })
      )
    );
    expect(manilaDoctorsRes.status).toBe(200);
    const manilaDoctorsJson = await manilaDoctorsRes.json();
    expect(manilaDoctorsJson.audit.statutory_discount_type).toBe("regular");
    expect(manilaDoctorsJson.audit.facility_ownership).toBe("private");

    // 3. Explicit manual overrides ('regular' on Senior SOA + 'government' on Private SOA)
    mockExtractMultiPageBillWithGemini.mockResolvedValueOnce(
      sanitizeExtractedBill({
        is_hospital_bill: true,
        hospital_name: "St. Mary's General Hospital",
        patient_name: "Reyes, Jose (Age: 68 – Senior Citizen ID #SC-2026-8841)",
        admission_date: "2026-03-10",
        discharge_date: "2026-03-12",
        case_rate_codes_detected: [],
        line_items: [
          {
            id: "1",
            description: "Private Room Accommodation",
            category: "Room & Board",
            quantity: 2,
            unit_price: 5000,
            total_amount: 10000,
          },
        ],
        gross_total: 10000,
        philhealth_total: 0,
        senior_pwd_discount_total: 0,
        net_balance_due: 10000,
      })
    );

    const overrideRes = await postOcr(
      makePostRequest(
        "http://localhost/api/audit/ocr",
        JSON.stringify({
          imageBase64: validPngBase64,
          mimeType: "image/png",
          statutoryDiscountType: "regular",
          eligibilitySnapshot: {
            ...DEFAULT_ELIGIBILITY_SNAPSHOT,
            facility_ownership: "government",
          },
        })
      )
    );
    expect(overrideRes.status).toBe(200);
    const overrideJson = await overrideRes.json();
    expect(overrideJson.audit.statutory_discount_type).toBe("regular");
    expect(overrideJson.audit.facility_ownership).toBe("government");
  });

  it("recovers gracefully in /auth/callback when PKCE verifier is missing but session already exists, or shows clean message otherwise", async () => {
    const { GET: getAuthCallback } = await import(
      "@/app/auth/callback/route"
    );

    mockCookieGet.mockImplementation((name: string) =>
      name === "billlens_auth_next" ? { value: "/audits" } : undefined
    );
    mockExchangeCodeForSession.mockResolvedValue({
      data: { user: null, session: null },
      error: { message: "PKCE code verifier not found in storage" },
    });

    // Case 1: Another tab already completed sign-in -> session exists -> redirect cleanly to /audits
    mockGetUser.mockResolvedValueOnce({
      data: { user: { id: "user-already-signed-in" } },
    });
    const recoveredRes = await getAuthCallback(
      new NextRequest("http://localhost:3000/auth/callback?code=stale-code")
    );
    expect(recoveredRes.status).toBe(307);
    expect(recoveredRes.headers.get("location")).toBe(
      "http://localhost:3000/audits"
    );

    // Case 2: No active session -> redirect to /auth with clean user-friendly message (no raw PKCE error)
    mockGetUser.mockResolvedValueOnce({
      data: { user: null },
    });
    const failedRes = await getAuthCallback(
      new NextRequest("http://localhost:3000/auth/callback?code=expired-code")
    );
    expect(failedRes.status).toBe(307);
    const location = failedRes.headers.get("location") ?? "";
    expect(location).toContain("/auth?error=auth_exchange_failed");
    expect(location).toContain(
      encodeURIComponent(
        "Your sign-in session expired or was completed in another tab. Please try signing in again."
      )
    );
    expect(location).not.toContain("PKCE");
    expect(location).not.toContain("verifier");
  });
});
