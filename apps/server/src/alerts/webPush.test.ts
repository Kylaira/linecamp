// oxlint-disable-next-line effecttsgo/node-builtin-import -- Decrypts as a browser does, apart from the code under test.
import * as NodeCrypto from "node:crypto";

import { expect, it } from "@effect/vitest";

import { decryptPushMessage } from "./webPush.testkit.ts";
import {
  encryptPushMessage,
  generateVapidKeys,
  isVapidKeyPair,
  pushServiceOrigin,
  vapidAuthorization,
} from "./webPush.ts";

const bytes = (value: string) => Buffer.from(value, "base64url");

// RFC 8291, section 5 and appendix A.
const RFC = {
  plaintext: "When I grow up, I want to be a watermelon",
  senderPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  receiverPrivate: "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94",
  receiverPublic:
    "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  body: "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
};

it("encrypts a push message exactly as RFC 8291's example does", () => {
  const body = encryptPushMessage({
    p256dh: bytes(RFC.receiverPublic),
    auth: bytes(RFC.auth),
    payload: Buffer.from(RFC.plaintext),
    salt: bytes(RFC.salt),
    senderPrivateKey: bytes(RFC.senderPrivate),
  });
  expect(Buffer.from(body).toString("base64url")).toBe(RFC.body);
});

it("pads a message to a fixed length that the browser still reads", () => {
  const receiver = NodeCrypto.createECDH("prime256v1");
  receiver.generateKeys();
  const auth = NodeCrypto.randomBytes(16);
  const seal = (text: string) =>
    Buffer.from(
      encryptPushMessage({
        p256dh: receiver.getPublicKey(),
        auth,
        payload: Buffer.from(text),
        padTo: 512,
      }),
    );
  const short = seal("a");
  const long = seal("Claude finished: Fix the login test on the settings page");
  expect(short.length).toBe(long.length);
  expect(decryptPushMessage(long, receiver.getPrivateKey(), auth).toString()).toBe(
    "Claude finished: Fix the login test on the settings page",
  );
  expect(short.equals(seal("a"))).toBe(false);
});

it("signs a token a push service can check with the public key alone", () => {
  const keys = generateVapidKeys();
  expect(isVapidKeyPair(keys)).toBe(true);
  expect(isVapidKeyPair({ ...keys, privateKey: generateVapidKeys().privateKey })).toBe(false);
  const header = vapidAuthorization({
    keys,
    audience: "https://fcm.googleapis.com",
    subject: "https://example.com/contact",
    expiresAtSeconds: 2_000_000_000,
  });
  const match = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(header);
  expect(match?.[4]).toBe(keys.publicKey);
  const [, head, claims, signature] = match!;
  expect(JSON.parse(bytes(head!).toString())).toEqual({ typ: "JWT", alg: "ES256" });
  expect(JSON.parse(bytes(claims!).toString())).toEqual({
    aud: "https://fcm.googleapis.com",
    exp: 2_000_000_000,
    sub: "https://example.com/contact",
  });
  const point = bytes(keys.publicKey);
  const publicKey = NodeCrypto.createPublicKey({
    format: "jwk",
    key: {
      kty: "EC",
      crv: "P-256",
      x: point.subarray(1, 33).toString("base64url"),
      y: point.subarray(33).toString("base64url"),
    },
  });
  expect(
    NodeCrypto.verify(
      "sha256",
      Buffer.from(`${head}.${claims}`),
      { key: publicKey, dsaEncoding: "ieee-p1363" },
      bytes(signature!),
    ),
  ).toBe(true);
});

it("sends only to a browser maker's push service", () => {
  const cases: ReadonlyArray<readonly [string, string | null]> = [
    ["https://fcm.googleapis.com/fcm/send/abc", "https://fcm.googleapis.com"],
    [
      "https://updates.push.services.mozilla.com/wpush/v2/abc",
      "https://updates.push.services.mozilla.com",
    ],
    ["https://web.push.apple.com/QGabc", "https://web.push.apple.com"],
    ["https://wns2-by3p.notify.windows.com/w/?token=abc", "https://wns2-by3p.notify.windows.com"],
    ["http://fcm.googleapis.com/fcm/send/abc", null],
    ["https://fcm.googleapis.com.evil.example/x", null],
    ["https://evilnotify.windows.com/x", null],
    ["https://user@fcm.googleapis.com/x", null],
    ["https://fcm.googleapis.com:8443/x", null],
    ["https://127.0.0.1/x", null],
    ["https://192.0.2.10:13773/api", null],
    ["not a url", null],
  ];
  for (const [endpoint, origin] of cases) {
    expect([endpoint, pushServiceOrigin(endpoint)]).toEqual([endpoint, origin]);
  }
});
