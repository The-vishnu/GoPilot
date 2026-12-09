import crypto from "node:crypto";
import { AppError } from "./errors.js";

const DEV_FALLBACK_SECRET = "gopilot-dev-only-secret-change-in-production";

function getEncryptionKey(): Buffer {
  const raw =
    process.env.AUTH_SECRET?.trim() ||
    process.env.SESSION_SECRET?.trim() ||
    (process.env.NODE_ENV === "production" ? "" : DEV_FALLBACK_SECRET);

  if (!raw) {
    throw new AppError(
      500,
      "AUTH_SECRET must be configured in production",
      "CONFIG_ERROR"
    );
  }

  return crypto.createHash("sha256").update(raw).digest();
}

export function generateRandomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString("base64url");
}

export function hashToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

/**
 * Encrypts sensitive secrets (e.g., GitHub access tokens) at rest using AES-256-GCM.
 */
export function encryptSecret(plaintext: string): string {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${iv.toString("base64url")}:${authTag.toString("base64url")}:${encrypted.toString("base64url")}`;
}

/**
 * Decrypts AES-256-GCM encrypted secrets stored in the database.
 */
export function decryptSecret(payload: string): string {
  const parts = payload.split(":");
  if (parts.length !== 3) {
    throw new AppError(500, "Corrupted encrypted token payload", "CRYPTO_ERROR");
  }

  const [ivB64, tagB64, dataB64] = parts;
  const key = getEncryptionKey();
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(ivB64, "base64url")
  );
  decipher.setAuthTag(Buffer.from(tagB64, "base64url"));

  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, "base64url")),
    decipher.final()
  ]);

  return decrypted.toString("utf8");
}

export function safeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}
