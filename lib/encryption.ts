import crypto from 'crypto';

// Format: v1:<iv_hex>:<authTag_hex>:<ciphertext_hex>
const CIPHER_ALGORITHM = 'aes-256-gcm';
const IV_LENGTH_BYTES = 12; // 96 bits recommended for AES-GCM
const AUTH_TAG_LENGTH_BYTES = 16; // 128 bits
const VERSION_PREFIX = 'v1';

/**
 * Derives a valid 32-byte (256-bit) buffer key from the provided secret.
 * Accepts 64-character hex strings, 32-byte raw/base64 strings, or hashes long strings with SHA-256.
 */
function deriveKey(secretEnvVarName: string, explicitSecret?: string, opts: { allowLegacyShort?: boolean } = {}): Buffer {
  const secret = explicitSecret ?? process.env[secretEnvVarName] ?? process.env.ENCRYPTION_KEY;

  if (!secret || secret.trim().length === 0) {
    throw new Error(
      `Encryption key missing: ${secretEnvVarName} (or fallback ENCRYPTION_KEY) is required in environment variables.`,
    );
  }

  const trimmed = secret.trim();

  // If provided as 64-character hex string (32 bytes)
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }

  // If provided as exact 32-byte string
  if (Buffer.byteLength(trimmed, 'utf8') === 32) {
    return Buffer.from(trimmed, 'utf8');
  }

  // The current (encryption) key must carry at least 256 bits of configured
  // material: 64 hex chars, a 32-byte value, or a >=32-character secret that
  // is SHA-256-derived below. Shorter values fail closed so a weak or
  // placeholder secret can never silently encrypt production data.
  // Previous (decryption-only) keys keep the legacy >=16 floor so ciphertext
  // written under an older, shorter secret stays readable during rotation;
  // operators retire those entries once records have been re-encrypted.
  const minimumLength = opts.allowLegacyShort ? 16 : 32;
  if (trimmed.length < minimumLength) {
    throw new Error(
      `Encryption key for ${secretEnvVarName} is too short (must be at least ${minimumLength} characters or 64 hex characters).`,
    );
  }

  // Deterministically hash to 32 bytes using SHA-256
  return crypto.createHash('sha256').update(trimmed).digest();
}

/**
 * Builds the ordered list of keys to try for decryption.
 *
 * The first candidate is always the current key. Optional previous keys are
 * read from `<ENV>_PREVIOUS` (comma-separated) and `ENCRYPTION_KEY_PREVIOUS`
 * so operators can rotate secrets without making existing ciphertext
 * unreadable. Previous keys are decryption-only — new data is always encrypted
 * with the current key, and records are naturally re-encrypted on their next
 * write. Deduplicated so a rotation that reuses a value costs no extra work.
 */
function deriveKeyCandidates(secretEnvVarName: string): Buffer[] {
  const current = process.env[secretEnvVarName] ?? process.env.ENCRYPTION_KEY;
  const previousRaw = [
    process.env[`${secretEnvVarName}_PREVIOUS`],
    process.env.ENCRYPTION_KEY_PREVIOUS,
  ]
    .filter((value): value is string => Boolean(value && value.trim()))
    .flatMap((value) => value.split(','))
    .map((value) => value.trim())
    .filter(Boolean);

  if (!current || current.trim().length === 0) {
    throw new Error(
      `Encryption key missing: ${secretEnvVarName} (or fallback ENCRYPTION_KEY) is required in environment variables.`,
    );
  }

  const seen = new Set<string>();
  const keys: Buffer[] = [];
  // Current key: strict minimum. Previous keys: legacy tolerance so older
  // ciphertext remains decryptable during rotation (see deriveKey).
  const ordered: Array<{ secret: string; allowLegacyShort: boolean }> = [
    { secret: current, allowLegacyShort: false },
    ...previousRaw.map((secret) => ({ secret, allowLegacyShort: true })),
  ];
  for (const { secret, allowLegacyShort } of ordered) {
    const key = deriveKey(secretEnvVarName, secret, { allowLegacyShort });
    const fingerprint = key.toString('hex');
    if (!seen.has(fingerprint)) {
      seen.add(fingerprint);
      keys.push(key);
    }
  }
  return keys;
}

/**
 * Encrypts a plaintext string using AES-256-GCM.
 * Output format: `v1:<iv_hex>:<authTag_hex>:<ciphertext_hex>`
 */
export function encrypt(plaintext: string, envVarName: string = 'PAYMENT_TOKEN_ENCRYPTION_KEY'): string {
  if (typeof plaintext !== 'string') {
    throw new Error('encrypt: plaintext must be a string');
  }

  // New ciphertext is always written with the current (first) key.
  const key = deriveKeyCandidates(envVarName)[0];
  const iv = crypto.randomBytes(IV_LENGTH_BYTES);
  const cipher = crypto.createCipheriv(CIPHER_ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH_BYTES });

  let encrypted = cipher.update(plaintext, 'utf8', 'hex');
  encrypted += cipher.final('hex');

  const authTag = cipher.getAuthTag().toString('hex');
  const ivHex = iv.toString('hex');

  return `${VERSION_PREFIX}:${ivHex}:${authTag}:${encrypted}`;
}

/**
 * Decrypts a versioned AES-256-GCM ciphertext string.
 * Expects format: `v1:<iv_hex>:<authTag_hex>:<ciphertext_hex>`
 */
export function decrypt(ciphertext: string, envVarName: string = 'PAYMENT_TOKEN_ENCRYPTION_KEY'): string {
  if (!ciphertext || typeof ciphertext !== 'string') {
    throw new Error('decrypt: ciphertext must be a non-empty string');
  }

  const parts = ciphertext.split(':');
  if (parts.length !== 4 || parts[0] !== VERSION_PREFIX) {
    throw new Error('decrypt: invalid ciphertext format (expected versioned v1:<iv>:<tag>:<data>)');
  }

  const [, ivHex, authTagHex, encryptedHex] = parts;
  if (!ivHex || !authTagHex || !encryptedHex) {
    throw new Error('decrypt: corrupted ciphertext components');
  }

  const iv = Buffer.from(ivHex, 'hex');
  const authTag = Buffer.from(authTagHex, 'hex');

  if (iv.length !== IV_LENGTH_BYTES || authTag.length !== AUTH_TAG_LENGTH_BYTES) {
    throw new Error('decrypt: invalid IV or authTag byte length');
  }

  // Try the current key first, then any configured previous keys. A failed
  // GCM authentication tag simply means "wrong key" (or tampered data); only
  // after every candidate fails do we report tampering/validation failure.
  for (const key of deriveKeyCandidates(envVarName)) {
    try {
      const decipher = crypto.createDecipheriv(CIPHER_ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH_BYTES });
      decipher.setAuthTag(authTag);
      let decrypted = decipher.update(encryptedHex, 'hex', 'utf8');
      decrypted += decipher.final('utf8');
      return decrypted;
    } catch {
      // Try the next key.
    }
  }

  throw new Error('decrypt: authentication tag verification failed (bad key or tampered ciphertext)');
}

/**
 * Convenience helper: Encrypt payment authorization tokens (Paystack authorization_code, Flutterwave card token)
 */
export function encryptPaymentToken(token: string): string {
  return encrypt(token, 'PAYMENT_TOKEN_ENCRYPTION_KEY');
}

/**
 * Convenience helper: Decrypt payment authorization tokens immediately before renewal charge
 */
export function decryptPaymentToken(encryptedToken: string): string {
  return decrypt(encryptedToken, 'PAYMENT_TOKEN_ENCRYPTION_KEY');
}

/**
 * Convenience helper: Encrypt TOTP base32 secret before writing to User database record
 */
export function encryptTotpSecret(secret: string): string {
  return encrypt(secret, 'TOTP_ENCRYPTION_KEY');
}

/**
 * Convenience helper: Decrypt TOTP secret before evaluating OTP code
 */
export function decryptTotpSecret(encryptedSecret: string): string {
  return decrypt(encryptedSecret, 'TOTP_ENCRYPTION_KEY');
}
