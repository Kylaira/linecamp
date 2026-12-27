// oxlint-disable-next-line effecttsgo/node-builtin-import -- Decrypts as a browser does, apart from the code under test.
import * as NodeCrypto from "node:crypto";

/** What a browser does with a push message, written from RFC 8291 and not from the sender. */
export function decryptPushMessage(
  body: Uint8Array,
  receiverPrivateKey: Uint8Array,
  auth: Uint8Array,
): Buffer {
  const message = Buffer.from(body);
  const salt = message.subarray(0, 16);
  const keyLength = message.readUInt8(20);
  const senderPublic = message.subarray(21, 21 + keyLength);
  const sealed = message.subarray(21 + keyLength);
  const receiver = NodeCrypto.createECDH("prime256v1");
  receiver.setPrivateKey(receiverPrivateKey);
  const inputKey = Buffer.from(
    NodeCrypto.hkdfSync(
      "sha256",
      receiver.computeSecret(senderPublic),
      auth,
      Buffer.concat([Buffer.from("WebPush: info\0"), receiver.getPublicKey(), senderPublic]),
      32,
    ),
  );
  const derive = (label: string, length: number) =>
    Buffer.from(NodeCrypto.hkdfSync("sha256", inputKey, salt, Buffer.from(`${label}\0`), length));
  const decipher = NodeCrypto.createDecipheriv(
    "aes-128-gcm",
    derive("Content-Encoding: aes128gcm", 16),
    derive("Content-Encoding: nonce", 12),
  );
  decipher.setAuthTag(sealed.subarray(sealed.length - 16));
  const record = Buffer.concat([
    decipher.update(sealed.subarray(0, sealed.length - 16)),
    decipher.final(),
  ]);
  return record.subarray(0, record.lastIndexOf(2));
}

/** A browser that has subscribed to push at `endpoint`. */
export function makeTestBrowser(endpoint: string) {
  const keys = NodeCrypto.createECDH("prime256v1");
  keys.generateKeys();
  const auth = NodeCrypto.randomBytes(16);
  return {
    subscription: {
      endpoint,
      p256dh: keys.getPublicKey().toString("base64url"),
      auth: auth.toString("base64url"),
    },
    read: (body: Uint8Array) => decryptPushMessage(body, keys.getPrivateKey(), auth).toString(),
  };
}
