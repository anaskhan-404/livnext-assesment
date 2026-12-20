import type { NextRequest } from "next/server";
import { z } from "zod";
import { handleRequest, HttpError, privateJson, requestJson, requireSameOrigin, validate } from "@/server/http";
import { accessTokenSchema, resolveAccessToken, resolveSession, setSessionCookie } from "@/server/session";

const sessionRequest = z.strictObject({ accessToken: accessTokenSchema });

export function GET(request: NextRequest) {
  return handleRequest(async () => privateJson({ authenticated: Boolean(await resolveSession(request)) }));
}

export function POST(request: NextRequest) {
  return handleRequest(async () => {
    requireSameOrigin(request);
    const { accessToken } = validate(sessionRequest, await requestJson(request));
    if (!await resolveAccessToken(accessToken)) {
      throw new HttpError(401, "invalid_access_token", "This access token is invalid or has expired.");
    }
    return setSessionCookie(privateJson({ authenticated: true }), accessToken);
  });
}

export function DELETE(request: NextRequest) {
  return handleRequest(() => {
    requireSameOrigin(request);
    return setSessionCookie(privateJson({ authenticated: false }));
  });
}
