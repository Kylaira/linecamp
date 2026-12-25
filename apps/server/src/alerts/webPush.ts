// oxlint-disable-next-line effecttsgo/node-builtin-import -- Web push needs P-256 ECDH, HKDF and AES-GCM, which Effect's crypto modules do not have.
import * as NodeCrypto from "node:crypto";

/**
 * The browser makers' own push services. A subscription anywhere else is refused, so a paired
 * device can never make the server send a request to an address of its choosing.
 */
const PUSH_SERVICE_HOSTS: ReadonlyArray<(host: string) => boolean> = [
  (host) => host === "fcm.googleapis.com",
  (host) => host === "updates.push.services.mozilla.com",
  (host) => host === "web.push.apple.com",
  (host) => host.endsWith(".notify.windows.com"),
];

/** The push service's origin for an endpoint this server may send to, or null. */
export function pushServiceOrigin(endpoint: string): string | null {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return null;
  if (url.port !== "" && url.port !== "443") return null;
  return PUSH_SERVICE_HOSTS.some((matches) => matches(url.hostname)) ? url.origin : null;
}

export interface VapidKeys {
  /** The uncompressed P-256 point, 65 bytes, base64url: what a browser subscribes with. */
  readonly publicKey: string;
  /** The private scalar, 32 bytes, base64url. */
  readonly privateKey: string;
}

const CURVE = "prime256v1";

export function generateVapidKeys(): VapidKeys {
  const pair = NodeCrypto.createECDH(CURVE);
  pair.generateKeys();
  // Node drops a leading zero byte, and a JWK wants all 32.
  const privateKey = Buffer.alloc(32);
  const scalar = pair.getPrivateKey();
  scalar.copy(privateKey, 32 - scalar.length);
  return {
    publicKey: pair.getPublicKey().toString("base64url"),
    privateKey: privateKey.toString("base64url"),
  };
}

/** Whether the two halves belong together, so a damaged secret is found before it is used. */
export function isVapidKeyPair(keys: VapidKeys): boolean {
  try {
    const pair = NodeCrypto.createECDH(CURVE);
    pair.setPrivateKey(Buffer.from(keys.privateKey, "base64url"));
    return pair.getPublicKey().toString("base64url") === keys.publicKey;
  } catch {
    return false;
  }
}

/** The `Authorization` header of RFC 8292: a short-lived token saying which server sends. */
export function vapidAuthorization(input: {
  readonly keys: VapidKeys;
  /** The push service's origin. */
  readonly audience: string;
  /** A contact for the push service: a `mailto:` or `https:` address. */
  readonly subject: string;
  readonly expiresAtSeconds: number;
}): string {
  const point = Buffer.from(input.keys.publicKey, "base64url");
  const key = NodeCrypto.createPrivateKey({
    format: "jwk",
    key: {
      kty: "EC",
      crv: "P-256",
      d: input.keys.privateKey,
      x: point.subarray(1, 33).toString("base64url"),
      y: point.subarray(33, 65).toString("base64url"),
    },
  });
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part({
    aud: input.audience,
    exp: input.expiresAtSeconds,
    sub: input.subject,
  })}`;
  const signature = NodeCrypto.sign("sha256", Buffer.from(unsigned), {
    key,
    dsaEncoding: "ieee-p1363",
  });
  return `vapid t=${unsigned}.${signature.toString("base64url")}, k=${input.keys.publicKey}`;
}

const hmac = (key: Uint8Array, ...parts: ReadonlyArray<Uint8Array>) => {
  const mac = NodeCrypto.createHmac("sha256", key);
  for (const part of parts) mac.update(part);
  return mac.digest();
};
const ONE = Buffer.from([1]);
const info = (label: string) => Buffer.from(`${label}\0`, "latin1");

/** One record of RFC 8188 holds at most this much; an alert is far smaller. */
const RECORD_SIZE = 4096;
/** A 16-byte tag and the one-byte end marker share the record with the text. */
export const MAX_PUSH_PAYLOAD_BYTES = RECORD_SIZE - 17;

/**
 * Encrypts a push message for one browser (RFC 8291, `aes128gcm`). Only that browser can read it:
 * the push service in between sees the length and nothing else. `padTo` rounds that length up so
 * it says little about the text.
 */
export function encryptPushMessage(input: {
  readonly p256dh: Uint8Array;
  readonly auth: Uint8Array;
  readonly payload: Uint8Array;
  readonly padTo?: number;
  /** Fixed values, for the RFC's test vector only. */
  readonly salt?: Uint8Array;
  readonly senderPrivateKey?: Uint8Array;
}): Uint8Array {
  if (input.p256dh.length !== 65 || input.p256dh[0] !== 4) {
    throw new Error("The browser's push key is not an uncompressed P-256 point.");
  }
  if (input.auth.length !== 16) throw new Error("The browser's push secret is not 16 bytes.");
  if (input.payload.length > MAX_PUSH_PAYLOAD_BYTES) throw new Error("The alert is too long.");
  const sender = NodeCrypto.createECDH(CURVE);
  if (input.senderPrivateKey) sender.setPrivateKey(input.senderPrivateKey);
  else sender.generateKeys();
  const senderPublic = sender.getPublicKey();
  const salt = input.salt ?? NodeCrypto.randomBytes(16);
  const shared = sender.computeSecret(input.p256dh);

  const keyInfo = Buffer.concat([info("WebPush: info"), input.p256dh, senderPublic]);
  const inputKey = hmac(hmac(input.auth, shared), keyInfo, ONE);
  const pseudoRandomKey = hmac(salt, inputKey);
  const contentKey = hmac(pseudoRandomKey, info("Content-Encoding: aes128gcm"), ONE).subarray(
    0,
    16,
  );
  const nonce = hmac(pseudoRandomKey, info("Content-Encoding: nonce"), ONE).subarray(0, 12);

  const padding = Math.max(
    0,
    Math.min(input.padTo ?? 0, MAX_PUSH_PAYLOAD_BYTES) - input.payload.length,
  );
  // 2 marks the last record; what follows it is padding.
  const record = Buffer.concat([input.payload, Buffer.from([2]), Buffer.alloc(padding)]);
  const cipher = NodeCrypto.createCipheriv("aes-128-gcm", contentKey, nonce);
  const sealed = Buffer.concat([cipher.update(record), cipher.final(), cipher.getAuthTag()]);

  const header = Buffer.alloc(21);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(senderPublic.length, 20);
  Buffer.from(salt).copy(header, 0);
  return Buffer.concat([header, senderPublic, sealed]);
}
