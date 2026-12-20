import type { NextRequest } from "next/server";
import { registerAccount, signUpSchema } from "@/server/accounts";
import { handleRequest, privateJson, requestJson, requireSameOrigin, validate } from "@/server/http";
import { setSessionCookie } from "@/server/session";

export function POST(request: NextRequest) {
  return handleRequest(async () => {
    requireSameOrigin(request);
    const input = validate(signUpSchema, await requestJson(request));
    const token = await registerAccount(input);
    return setSessionCookie(privateJson({ authenticated: true }, 201), token);
  });
}
