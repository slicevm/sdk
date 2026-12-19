// Sealing a secret value for Slice Cloud, so only the gateway can open it (format v1, the same
// as the slice CLI and the console):
//
//   eph      = a fresh X25519 key pair
//   shared   = X25519(eph.private, gateway.public)            (all-zero is refused)
//   key      = HKDF-SHA256(ikm = shared, salt = eph.public || gateway.public, info = "slice-secret-v1"), 32 bytes
//   sealed   = AES-256-GCM(key, 12-byte random nonce, value as UTF-8, aad = "slice-secret-v1|<account id>|<NAME>")
//   envelope = "v1.<key id>.<b64url eph.public>.<b64url nonce>.<b64url sealed and tag>"
//
// The key id is the first 16 hex characters of SHA-256(gateway.public).
import { createCipheriv, createHash, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes } from "node:crypto";
import { SliceApiError } from "./errors.js";

/** `GET /v1/manage/secrets/public-key`. */
export interface SecretsPublicKey {
  keyId: string;
  /** base64url of the gateway's 32-byte X25519 public key. */
  publicKey: string;
  accountId: string;
}

const INFO = Buffer.from("slice-secret-v1");

/** The additional data a sealed value is bound to: it opens only for this account and name. */
export const secretAad = (accountId: string, name: string): Buffer => Buffer.from(`slice-secret-v1|${accountId}|${name}`);

/** Seals `value` for the gateway key; returns the envelope the management API takes. */
export function sealSecret(key: SecretsPublicKey, name: string, value: string): string {
  const gateway = Buffer.from(key.publicKey, "base64url");
  if (gateway.length !== 32 || !/^[A-Za-z0-9_-]{43}$/.test(key.publicKey)) {
    throw new SliceApiError("internal", "the service sent a malformed secrets public key");
  }
  if (createHash("sha256").update(gateway).digest("hex").slice(0, 16) !== key.keyId) {
    throw new SliceApiError("internal", "the secrets public key does not match its key id");
  }
  const gatewayKey = createPublicKey({ key: { kty: "OKP", crv: "X25519", x: key.publicKey }, format: "jwk" });
  const eph = generateKeyPairSync("x25519");
  const ephPublic = Buffer.from(String(eph.publicKey.export({ format: "jwk" }).x), "base64url");
  const shared = diffieHellman({ privateKey: eph.privateKey, publicKey: gatewayKey });
  if (shared.every((b) => b === 0)) throw new SliceApiError("internal", "the secrets public key is a low-order point");
  const aesKey = Buffer.from(hkdfSync("sha256", shared, Buffer.concat([ephPublic, gateway]), INFO, 32));
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", aesKey, nonce);
  cipher.setAAD(secretAad(key.accountId, name));
  const sealed = Buffer.concat([cipher.update(value, "utf8"), cipher.final(), cipher.getAuthTag()]);
  shared.fill(0);
  aesKey.fill(0);
  return `v1.${key.keyId}.${ephPublic.toString("base64url")}.${nonce.toString("base64url")}.${sealed.toString("base64url")}`;
}
