import { createHash } from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getPool } from "./db/connection";
import { findSessionTenant } from "./db/repository";
import { HttpError } from "./http";

const cookieName = "livnext_session";
export const accessTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export function sessionDigest(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export async function resolveAccessToken(token: string | undefined) {
  const parsed = accessTokenSchema.safeParse(token);
  if (!parsed.success) return null;
  return findSessionTenant(sessionDigest(parsed.data));
}

export function resolveSession(request: NextRequest) {
  return resolveAccessToken(request.cookies.get(cookieName)?.value);
}

export async function revokeSession(request: NextRequest) {
  const token = accessTokenSchema.safeParse(request.cookies.get(cookieName)?.value);
  if (token.success) {
    await getPool().query("SELECT livnext.revoke_account_session($1)", [sessionDigest(token.data)]);
  }
}

export async function requireTenant(request: NextRequest) {
  const session = await resolveSession(request);
  if (!session) throw new HttpError(401, "sign_in_required", "Sign in to your workspace to continue.");
  return session.tenantId;
}

export function setSessionCookie(response: NextResponse, token = "") {
  response.cookies.set(cookieName, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    ...(token ? {} : { maxAge: 0 }),
  });
  return response;
}
