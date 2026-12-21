import { type JWTPayload, type JWTVerifyOptions, jwtVerify } from "jose";

/**
 * Encode an operator JWT secret string into HS256 key bytes. The configured
 * value is the encoded key material (unpadded base64url or hex) and is used
 * directly as UTF-8 bytes, preserving tokens minted before rotation support.
 */
export function encodeJwtSecret(secret: string): Uint8Array {
  return new TextEncoder().encode(secret);
}

/**
 * Verification keys: the current signing secret first, then the optional
 * previous secret kept for a controlled rotation window. Signing paths use
 * only the current secret.
 */
export function jwtVerificationKeys(jwtSecret: string, jwtPreviousSecret?: string): Uint8Array[] {
  const keys = [encodeJwtSecret(jwtSecret)];
  if (jwtPreviousSecret && jwtPreviousSecret.trim().length > 0 && jwtPreviousSecret !== jwtSecret) {
    keys.push(encodeJwtSecret(jwtPreviousSecret));
  }
  return keys;
}

function isExpiredJwtError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ERR_JWT_EXPIRED"
  );
}

/**
 * Verify a JWT against a list of candidate keys. When every key fails, prefer
 * an expiry failure so callers keep classifying expired tokens as expired
 * rather than as a signature mismatch.
 */
export async function verifyJwtWithKeys(
  token: string,
  keys: readonly Uint8Array[],
  options?: JWTVerifyOptions,
): Promise<JWTPayload> {
  let firstError: unknown;
  let expiredError: unknown;
  for (const key of keys) {
    try {
      const { payload } = await jwtVerify(token, key, options);
      return payload;
    } catch (error) {
      if (firstError === undefined) firstError = error;
      if (isExpiredJwtError(error)) expiredError = error;
    }
  }
  throw expiredError ?? firstError ?? new Error("JWT verification failed");
}

/**
 * Verify a JWT against the current secret and, when configured, the previous
 * secret from a controlled rotation window.
 */
export async function verifyJwtWithRotation(
  token: string,
  jwtSecret: string,
  jwtPreviousSecret?: string,
  options?: JWTVerifyOptions,
): Promise<JWTPayload> {
  return verifyJwtWithKeys(token, jwtVerificationKeys(jwtSecret, jwtPreviousSecret), options);
}
