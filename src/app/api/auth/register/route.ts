import { NextResponse } from "next/server";

/**
 * Public self-registration is strictly disabled.
 * BotBuddy is a private multi-branch document system; only Super Admin creates branch logins.
 */
export async function POST() {
  return NextResponse.json(
    {
      error:
        "Public registration is disabled. Please contact your Super Admin for branch login credentials.",
    },
    { status: 403 }
  );
}
