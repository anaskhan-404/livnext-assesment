import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

const MAX_BODY_BYTES = 16 * 1024;

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryable = false,
    readonly headers?: HeadersInit,
  ) {
    super(message);
  }
}

export function privateJson(body: unknown, status = 200, headers?: HeadersInit) {
  const response = NextResponse.json(body, { status, headers });
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export function notFound() {
  return new HttpError(404, "not_found", "The requested resource was not found.");
}

export function requireSameOrigin(request: NextRequest) {
  const origin = request.headers.get("origin");
  const railwayDomain = process.env.RAILWAY_PUBLIC_DOMAIN;
  const configuredOrigin = process.env.APP_ORIGIN || (railwayDomain ? `https://${railwayDomain}` : undefined);
  const workspaceOrigin = configuredOrigin ? new URL(configuredOrigin).origin : request.nextUrl.origin;
  if ((origin && origin !== workspaceOrigin) || request.headers.get("sec-fetch-site") === "cross-site") {
    throw new HttpError(403, "cross_origin_request", "This request must come from the workspace origin.");
  }
}

export function validate<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const path = issue?.path.join(".");
  const message = issue?.code === "custom" ? issue.message : path ? `Check the ${path} field.` : "Check the request fields.";
  throw new HttpError(422, "invalid_fields", message);
}

export function validateId(id: string) {
  if (!z.uuid().safeParse(id).success) throw notFound();
  return id;
}

export async function requestJson(request: NextRequest) {
  if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    throw new HttpError(415, "unsupported_content_type", "Send an application/json request body.");
  }
  try {
    return JSON.parse(await readRequestText(request)) as unknown;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(422, "invalid_json", "Send a valid JSON request body.");
  }
}

export async function readRequestText(request: NextRequest) {
  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) {
    throw new HttpError(413, "request_too_large", "The request body is too large.");
  }
  const reader = request.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        void reader.cancel().catch(() => undefined);
        throw new HttpError(413, "request_too_large", "The request body is too large.");
      }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

export async function handleRequest(handler: () => Promise<Response> | Response) {
  try {
    return await handler();
  } catch (error) {
    const requestId = randomUUID();
    if (error instanceof HttpError) {
      return privateJson({ error: { code: error.code, message: error.message, requestId, retryable: error.retryable } }, error.status, error.headers);
    }
    console.error(JSON.stringify({ requestId, code: "request_failed" }));
    return privateJson({ error: {
      code: "request_failed",
      message: "The workspace could not complete the request. Try again shortly.",
      requestId,
      retryable: true,
    } }, 503);
  }
}
