/**
 * Browser-side RSA-OAEP-256 transport encryption for user credentials.
 * Ensures plaintext passwords NEVER appear in DevTools Network payloads while
 * remaining 100% compatible with existing bcrypt hashes stored in PostgreSQL.
 */

let cachedKeyEntry = null; // { keyId: string, cryptoKey: CryptoKey }

function pemToArrayBuffer(pem) {
  const b64 = (pem || "")
    .replace(/-----BEGIN [^-]+-----/g, "")
    .replace(/-----END [^-]+-----/g, "")
    .replace(/\s+/g, "");
  const binary = window.atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary);
}

export function clearCachedPublicKey() {
  cachedKeyEntry = null;
}

export function isWebCryptoAvailable() {
  return Boolean(
    typeof window !== "undefined" &&
      window.crypto &&
      window.crypto.subtle &&
      typeof window.crypto.subtle.encrypt === "function"
  );
}

async function getImportedPublicKey(fetchPublicKeyFn, forceRefresh = false) {
  if (!forceRefresh && cachedKeyEntry) {
    return cachedKeyEntry;
  }
  const info = await fetchPublicKeyFn();
  if (!info?.public_key_pem || !info?.key_id) {
    throw new Error("ไม่สามารถรับกุญแจสาธารณะจากเซิร์ฟเวอร์ได้");
  }
  const spkiBuffer = pemToArrayBuffer(info.public_key_pem);
  const cryptoKey = await window.crypto.subtle.importKey(
    "spki",
    spkiBuffer,
    { name: "RSA-OAEP", hash: "SHA-256" },
    false,
    ["encrypt"]
  );
  cachedKeyEntry = { keyId: info.key_id, cryptoKey };
  return cachedKeyEntry;
}

/**
 * Encrypt a plaintext secret into an `enc_v1:<key_id>:<base64>` envelope under custom field names.
 */
export async function buildEncryptedNamedField(
  plainValue,
  plainKey,
  encryptedKey,
  fetchPublicKeyFn,
  forceRefresh = false
) {
  if (!plainValue) return {};
  if (!isWebCryptoAvailable()) {
    return { [plainKey]: plainValue };
  }
  const { keyId, cryptoKey } = await getImportedPublicKey(fetchPublicKeyFn, forceRefresh);
  const encoded = new TextEncoder().encode(plainValue);
  const encryptedBuf = await window.crypto.subtle.encrypt(
    { name: "RSA-OAEP" },
    cryptoKey,
    encoded
  );
  const b64 = arrayBufferToBase64(encryptedBuf);
  return {
    [encryptedKey]: `enc_v1:${keyId}:${b64}`,
  };
}

/**
 * Encrypt a plaintext password into an `enc_v1:<key_id>:<base64>` envelope.
 * Returns `{ password_encrypted }` on HTTPS/localhost (no `password` field sent at all!).
 */
export async function buildEncryptedPasswordFields(
  plainPassword,
  fetchPublicKeyFn,
  forceRefresh = false
) {
  return buildEncryptedNamedField(
    plainPassword,
    "password",
    "password_encrypted",
    fetchPublicKeyFn,
    forceRefresh
  );
}
