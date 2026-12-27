import * as Schema from "effect/Schema";

const base64Url = (maxLength: number) =>
  Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]+$/), Schema.isMaxLength(maxLength));

/** What a browser hands out when it subscribes to push, as `PushSubscription.toJSON()` names it. */
export const AlertSubscription = Schema.Struct({
  endpoint: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2048)),
  /** The browser's P-256 public key, 65 bytes. */
  p256dh: base64Url(128),
  /** The browser's 16-byte authentication secret. */
  auth: base64Url(64),
});
export type AlertSubscription = typeof AlertSubscription.Type;

export const AlertStatus = Schema.Struct({
  /** The server's public push key, which a browser subscribes with. Null until one is made. */
  publicKey: Schema.NullOr(Schema.String),
  /** Where this device's alerts go, or null while it gets none. */
  endpoint: Schema.NullOr(Schema.String),
});
export type AlertStatus = typeof AlertStatus.Type;

export const AlertStatusInput = Schema.Struct({
  /** The device is about to subscribe, so the server makes its push key if it has none. */
  toSubscribe: Schema.optionalKey(Schema.Boolean),
});
export type AlertStatusInput = typeof AlertStatusInput.Type;

export const AlertKind = Schema.Literals([
  "finished",
  "failed",
  "approval",
  "input",
  "room-answer",
  "room-task",
  "room-failed",
  "test",
]);
export type AlertKind = typeof AlertKind.Type;

/**
 * What one push message carries, under short names because a message has to stay small. It names
 * who and where, never the conversation: the service worker builds the sentence from it.
 */
export const AlertMessage = Schema.Struct({
  /** Kind. */
  k: AlertKind,
  /** The agent or model. */
  a: Schema.optionalKey(Schema.String),
  /** A thread or task title. */
  t: Schema.optionalKey(Schema.String),
  /** A room title. */
  r: Schema.optionalKey(Schema.String),
  /** The path to open, on the server's own origin. */
  u: Schema.String,
  /** Alerts with the same tag replace each other on the device. */
  g: Schema.String,
});
export type AlertMessage = typeof AlertMessage.Type;

export class AlertError extends Schema.TaggedError<AlertError>()("AlertError", {
  reason: Schema.Literals([
    "not_allowed",
    "invalid_subscription",
    "unsupported_push_service",
    "not_subscribed",
    "delivery_failed",
    "storage_failed",
  ]),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message() {
    switch (this.reason) {
      case "not_allowed":
        return "This device may not get alerts.";
      case "invalid_subscription":
        return "The browser's push subscription is not valid.";
      case "unsupported_push_service":
        return "Alerts work with the push services of Chrome, Edge, Firefox and Safari. This browser uses another one.";
      case "not_subscribed":
        return "This device has no alerts turned on.";
      case "delivery_failed":
        return "The browser's push service did not take the alert.";
      case "storage_failed":
        return "The alert settings could not be saved.";
    }
  }
}
