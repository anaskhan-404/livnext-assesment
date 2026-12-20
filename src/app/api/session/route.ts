import type { NextRequest } from "next/server";
import { z } from "zod";
import { signInAccount, signInSchema } from "@/server/accounts";
import { handleRequest, HttpError, privateJson, requestJson, requireSameOrigin, validate } from "@/server/http";
import { accessTokenSchema, resolveAccessToken, resolveSession, revokeSession, setSessionCookie } from "@/server/session";

const sessionRequest = z.union([signInSchema, z.strictObject({ accessToken: accessTokenSchema })]);

export function GET(request: NextRequest) {
  return handleRequest(async () => privateJson({ authenticated: Boolean(await resolveSession(request)) }));
}

export function POST(request: NextRequest) {
  return handleRequest(async () => {
    requireSameOrigin(request);
    const input = validate(sessionRequest, await requestJson(request));
    if ("email" in input) {
      const token = await signInAccount(input);
      if (!token) throw new HttpError(401, "invalid_credentials", "Unable to sign in. Check your email and password or try again later.");
      return setSessionCookie(privateJson({ authenticated: true }), token);
    }
    const { accessToken } = input;
    if (!await resolveAccessToken(accessToken)) {
      throw new HttpError(401, "invalid_access_token", "This access token is invalid or has expired.");
    }
    return setSessionCookie(privateJson({ authenticated: true }), accessToken);
  });
}

export function DELETE(request: NextRequest) {
  return handleRequest(async () => {
    requireSameOrigin(request);
    await revokeSession(request);
    return setSessionCookie(privateJson({ authenticated: false }));
  });
}
