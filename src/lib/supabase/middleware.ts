import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { Database } from "./database.types";
import {
  clockSkewSafeFetch,
  repairSkewedCookieArray,
} from "./clockSkewFetch";

const PROTECTED_APP_PREFIXES = [
  "/scanner",
  "/audits",
  "/rates",
  "/chatbot",
  "/copilot",
];

function isProtectedAppRoute(pathname: string): boolean {
  return PROTECTED_APP_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

export async function updateSession(request: NextRequest) {
  let supabaseResponse = NextResponse.next({
    request,
  });

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  // Gracefully bypass if Supabase env vars are not set during early local prototyping
  if (!supabaseUrl || !supabaseAnonKey) {
    return supabaseResponse;
  }

  const pathname = request.nextUrl.pathname;

  // Defensive OAuth PKCE fallback: if Supabase ever redirects to `/?code=...`
  // (e.g., Site URL fallback), forward to `/auth/callback` BEFORE `getUser()`
  // can run and wipe the PKCE `code_verifier` cookie.
  if (
    pathname === "/" &&
    (request.nextUrl.searchParams.has("code") ||
      request.nextUrl.searchParams.has("error") ||
      request.nextUrl.searchParams.has("error_description"))
  ) {
    const callbackUrl = request.nextUrl.clone();
    callbackUrl.pathname = "/auth/callback";
    return NextResponse.redirect(callbackUrl);
  }

  // Never run `getUser()` in middleware on `/auth/callback`: if an expired session
  // cookie is present alongside a fresh PKCE `code_verifier` cookie, a failed
  // `getUser()` triggers `_removeSession()` -> `removeAllPKCEVerifiers()`, which
  // wipes the PKCE verifier before the callback route handler can exchange `code`!
  if (pathname.startsWith("/auth/callback")) {
    return supabaseResponse;
  }

  const requiresAuth = isProtectedAppRoute(pathname);
  const redirectToAuth = () => {
    const authUrl = request.nextUrl.clone();
    const nextPath = `${pathname}${request.nextUrl.search || ""}`;
    authUrl.pathname = "/auth";
    authUrl.search = `?next=${encodeURIComponent(nextPath)}`;
    return NextResponse.redirect(authUrl);
  };

  const allRequestCookies = request.cookies.getAll();
  const hasAuthTokenCookie = allRequestCookies.some((c) =>
    /^sb-[a-z0-9]+-auth-token(?:\.\d+)?$/.test(c.name)
  );
  if (!hasAuthTokenCookie) {
    if (requiresAuth) {
      return redirectToAuth();
    }
    return supabaseResponse;
  }

  const supabase = createServerClient<Database>(supabaseUrl, supabaseAnonKey, {
    global: {
      fetch: clockSkewSafeFetch,
    },
    cookies: {
      getAll() {
        return repairSkewedCookieArray(request.cookies.getAll());
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value }) =>
          request.cookies.set(name, value)
        );
        supabaseResponse = NextResponse.next({
          request,
        });
        cookiesToSet.forEach(({ name, value, options }) =>
          supabaseResponse.cookies.set(name, value, options)
        );
      },
    },
  });

  // Refresh the auth token if needed and verify session on protected routes
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (requiresAuth && !user) {
    return redirectToAuth();
  }

  return supabaseResponse;
}
