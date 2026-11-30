import { createClient } from "@/lib/supabase/server";
import { AuthClient } from "@/components/auth/AuthClient";
import type { User } from "@supabase/supabase-js";

export default async function AuthPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  let initialUser: User | null = null;

  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    initialUser = user ?? null;
  } catch {
    initialUser = null;
  }

  const resolvedParams = await searchParams;
  const pick = (key: string): string | null => {
    const val = resolvedParams[key];
    return typeof val === "string" ? val : Array.isArray(val) ? (val[0] ?? null) : null;
  };

  const initialView: "signin" | "signup" | "forgot" | "reset" =
    pick("recovery") === "1"
      ? "reset"
      : pick("mode") === "signup"
        ? "signup"
        : pick("mode") === "forgot"
          ? "forgot"
          : "signin";

  const errParam = pick("error");
  const msgParam = pick("message") || pick("error_description");
  let initialError: string | null = null;
  if (errParam === "account_not_found") {
    initialError =
      msgParam ||
      "No existing account was found for that Google email. Please use Create Account below to register first.";
  } else if (errParam || msgParam) {
    initialError = msgParam
      ? `Authentication failed: ${msgParam}`
      : `Authentication failed (${errParam}). Please check your Supabase API key and Redirect URLs.`;
  }

  return (
    <AuthClient
      initialUser={initialUser}
      initialView={initialView}
      initialError={initialError}
    />
  );
}
