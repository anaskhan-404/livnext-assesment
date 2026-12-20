import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { getPool } from "./db/connection";
import { HttpError } from "./http";
import { sessionDigest } from "./session";

const email = z.string().trim().toLowerCase().pipe(z.email().max(254));
export const signInSchema = z.strictObject({ email, password: z.string().min(1).max(128) });
export const signUpSchema = signInSchema.extend({ password: z.string().min(15).max(128) });

const dummySalt = randomBytes(16);
let activeDerivations = 0;

async function derivePassword(password: string, salt: Buffer) {
  if (activeDerivations >= 3) {
    throw new HttpError(429, "auth_busy", "Sign-in is busy. Try again in a few seconds.", true, { "Retry-After": "5" });
  }
  activeDerivations++;
  try {
    return await new Promise<Buffer>((resolve, reject) => {
      scrypt(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }, (error, key) => {
        if (error) reject(error);
        else resolve(key);
      });
    });
  } finally {
    activeDerivations--;
  }
}

export async function registerAccount(input: z.infer<typeof signUpSchema>) {
  const salt = randomBytes(16);
  const key = await derivePassword(input.password, salt);
  const digest = `${salt.toString("hex")}:${key.toString("hex")}`;
  const token = randomBytes(32).toString("base64url");
  try {
    await getPool().query("SELECT livnext.register_account($1, $2, $3)", [input.email, digest, sessionDigest(token)]);
    return token;
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "23505" &&
        "constraint" in error && error.constraint === "accounts_pkey") {
      throw new HttpError(409, "email_in_use", "An account already uses this email. Sign in instead.");
    }
    throw error;
  }
}

export async function signInAccount(input: z.infer<typeof signInSchema>) {
  const pool = getPool();
  const result = await pool.query<{ password_digest: string }>("SELECT password_digest FROM livnext.begin_account_login($1)", [input.email]);
  const digest = result.rows[0]?.password_digest;
  const [salt, expected] = digest?.split(":") ?? [];
  const key = await derivePassword(input.password, salt ? Buffer.from(salt, "hex") : dummySalt);
  if (!digest || !expected || !timingSafeEqual(key, Buffer.from(expected, "hex"))) return null;
  const token = randomBytes(32).toString("base64url");
  const session = await pool.query<{ created: boolean }>(
    "SELECT livnext.open_account_session($1, $2, $3) AS created", [input.email, digest, sessionDigest(token)],
  );
  return session.rows[0]?.created ? token : null;
}
