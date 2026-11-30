import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import {
  clearRateLimitKey,
  peekRateLimit,
  recordRateLimitFailure,
} from "@/lib/rateLimit";

const MAX_PASSWORD_ATTEMPTS = 5;
const LOCKOUT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const MAX_IP_ATTEMPTS = 20;

function getClientIp(req: NextRequest): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  return req.headers.get("x-real-ip")?.trim() || "unknown";
}

function formatWaitDuration(seconds: number): string {
  if (seconds >= 60) {
    const mins = Math.ceil(seconds / 60);
    return `${mins} minute${mins === 1 ? "" : "s"}`;
  }
  return `${seconds} second${seconds === 1 ? "" : "s"}`;
}

export async function POST(req: NextRequest) {
  try {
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

    const email = typeof body.email === "string" ? body.email.trim() : "";
    const password = typeof body.password === "string" ? body.password : "";

    if (!email || !password) {
      return NextResponse.json(
        { error: "Email and password are required." },
        { status: 400 }
      );
    }

    const normalizedEmail = email.toLowerCase();
    const emailKey = `signin:email:${normalizedEmail}`;
    const ipKey = `signin:ip:${getClientIp(req)}`;

    const emailLimit = peekRateLimit(emailKey, {
      limit: MAX_PASSWORD_ATTEMPTS,
      windowMs: LOCKOUT_WINDOW_MS,
    });
    if (!emailLimit.allowed) {
      return NextResponse.json(
        {
          error: `Too many failed sign-in attempts (${MAX_PASSWORD_ATTEMPTS}/${MAX_PASSWORD_ATTEMPTS}). Please wait ${formatWaitDuration(emailLimit.retryAfterSeconds)} or use Forgot password.`,
          locked: true,
          remainingAttempts: 0,
          retryAfterSeconds: emailLimit.retryAfterSeconds,
        },
        {
          status: 429,
          headers: { "Retry-After": String(emailLimit.retryAfterSeconds) },
        }
      );
    }

    const ipLimit = peekRateLimit(ipKey, {
      limit: MAX_IP_ATTEMPTS,
      windowMs: LOCKOUT_WINDOW_MS,
    });
    if (!ipLimit.allowed) {
      return NextResponse.json(
        {
          error: `Too many failed sign-in attempts from this network. Please wait ${formatWaitDuration(ipLimit.retryAfterSeconds)}.`,
          locked: true,
          remainingAttempts: 0,
          retryAfterSeconds: ipLimit.retryAfterSeconds,
        },
        {
          status: 429,
          headers: { "Retry-After": String(ipLimit.retryAfterSeconds) },
        }
      );
    }

    const supabase = await createClient();
    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });

    if (error || !data.session?.user) {
      recordRateLimitFailure(ipKey, {
        limit: MAX_IP_ATTEMPTS,
        windowMs: LOCKOUT_WINDOW_MS,
      });
      const failResult = recordRateLimitFailure(emailKey, {
        limit: MAX_PASSWORD_ATTEMPTS,
        windowMs: LOCKOUT_WINDOW_MS,
      });

      if (!failResult.allowed) {
        return NextResponse.json(
          {
            error: `Too many failed sign-in attempts (${MAX_PASSWORD_ATTEMPTS}/${MAX_PASSWORD_ATTEMPTS}). Please wait ${formatWaitDuration(failResult.retryAfterSeconds)} or use Forgot password.`,
            locked: true,
            remainingAttempts: 0,
            retryAfterSeconds: failResult.retryAfterSeconds,
          },
          {
            status: 429,
            headers: { "Retry-After": String(failResult.retryAfterSeconds) },
          }
        );
      }

      const attemptsLeft = failResult.remaining;
      const baseMsg =
        error?.message && !error.message.toLowerCase().includes("invalid login")
          ? error.message
          : "Invalid email or password.";

      return NextResponse.json(
        {
          error: `${baseMsg} ${attemptsLeft} attempt${attemptsLeft === 1 ? "" : "s"} remaining.`,
          locked: false,
          remainingAttempts: attemptsLeft,
        },
        { status: 401 }
      );
    }

    clearRateLimitKey(emailKey);

    return NextResponse.json({
      success: true,
      user: { id: data.session.user.id, email: data.session.user.email },
    });
  } catch (err: unknown) {
    console.error("POST /api/auth/signin error:", err);
    return NextResponse.json(
      { error: "Sign-in failed. Please try again." },
      { status: 500 }
    );
  }
}
