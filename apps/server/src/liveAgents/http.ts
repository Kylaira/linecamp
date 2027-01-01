import {
  LIVE_AGENT_API_PREFIX,
  LIVE_AGENT_REPLY_MAX_LENGTH,
  LiveAgentActivity,
  LiveAgentError,
  LiveAgentInviteCheck,
  LiveAgentJoinRequest,
  LiveAgentPermissionRequest,
  LiveAgentPollRequest,
  LiveAgentReport,
} from "@linecamp/contracts/liveAgent";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

import { rawAsset } from "../rawAsset.ts";
import { RoomRead } from "../rooms/agentRoom.ts";
import { LiveAgents } from "./LiveAgents.ts";
import { permissionInCodex, permissionInHook } from "./permissionHook.ts";
import { stepsInToolLog } from "./toolLog.ts";

const NO_STORE = { "cache-control": "no-store" };
/** The longest reply, with room for characters that a form writes as several bytes. */
const MAX_BODY_BYTES = 1024 * 1024;

const decodeInviteCheck = Schema.decodeUnknownEffect(LiveAgentInviteCheck);
const decodeJoin = Schema.decodeUnknownEffect(LiveAgentJoinRequest);
const decodePoll = Schema.decodeUnknownEffect(LiveAgentPollRequest);
const decodePermission = Schema.decodeUnknownEffect(LiveAgentPermissionRequest);
const decodeActivity = Schema.decodeUnknownEffect(LiveAgentActivity);
// curl sends every field as text.
const decodeRoom = Schema.decodeUnknownEffect(
  Schema.Struct({
    ...RoomRead.fields,
    before: Schema.optionalKey(Schema.NumberFromString.check(Schema.isInt())),
    message: Schema.optionalKey(Schema.NumberFromString.check(Schema.isInt())),
    post: Schema.optionalKey(Schema.String),
  }),
);
const decodeReport = Schema.decodeUnknownEffect(LiveAgentReport);

const STATUS = {
  invalid_input: 400,
  invalid_code: 403,
  unauthorized: 401,
  not_found: 404,
  id_conflict: 409,
  room_full: 409,
  storage_failed: 500,
} as const;
const wantsText = HttpServerRequest.HttpServerRequest.pipe(
  Effect.map((request) => request.headers["accept"] === "text/plain"),
);
const failure = Effect.fn("LiveAgents.failure")(function* (error: LiveAgentError) {
  const options = { status: STATUS[error.reason], headers: NO_STORE };
  return (yield* wantsText)
    ? HttpServerResponse.text(error.message, options)
    : yield* HttpServerResponse.json({ reason: error.reason, message: error.message }, options);
});

const invalid = (cause: unknown) => new LiveAgentError({ reason: "invalid_input", cause });

const decodeEvent = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      last_assistant_message: Schema.optionalKey(Schema.NullOr(Schema.String)),
      payload: Schema.optionalKey(
        Schema.Struct({ last_agent_message: Schema.optionalKey(Schema.NullOr(Schema.String)) }),
      ),
      content: Schema.optionalKey(Schema.String),
    }),
  ),
);
/** These tools record a finished answer as JSON, which a shell add-on passes on unread. */
const answerIn = (event: string) =>
  Option.match(decodeEvent(event), {
    onNone: () => "",
    onSome: (value) =>
      value.last_assistant_message ?? value.payload?.last_agent_message ?? value.content ?? "",
  }).slice(0, LIVE_AGENT_REPLY_MAX_LENGTH);

/** Shell add-ons send forms, because a shell cannot safely write JSON. */
const readInput = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const limit = Effect.provideService(
    HttpIncomingMessage.MaxBodySize,
    ByteSize.bytes(MAX_BODY_BYTES),
  );
  if (Number(request.headers["content-length"] ?? "0") > MAX_BODY_BYTES)
    return yield* new LiveAgentError({ reason: "invalid_input" });
  if (!request.headers["content-type"]) return {};
  if (!request.headers["content-type"].startsWith("application/x-www-form-urlencoded"))
    return yield* request.json.pipe(limit, Effect.mapError(invalid));
  const form = new URLSearchParams(yield* request.text.pipe(limit, Effect.mapError(invalid)));
  const { event, busy, log, hook, key, codex, ...fields } = Object.fromEntries(form);
  return {
    ...fields,
    ...(hook === undefined ? {} : { permission: permissionInHook(key ?? "", hook) }),
    ...(codex === undefined ? {} : { permission: permissionInCodex(codex) }),
    ...(busy === undefined ? {} : { busy: busy === "1" }),
    ...(event === undefined ? {} : { text: answerIn(event) }),
    ...(log === undefined ? {} : { items: stepsInToolLog(log) }),
  };
});
const bearer = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const match = /^Bearer (\S{1,200})$/.exec(request.headers["authorization"] ?? "");
  if (!match) return yield* new LiveAgentError({ reason: "unauthorized" });
  return match[1]!;
});

/** `lines` is the same answer for a shell add-on, one value per line. */
const api = <A extends object, R>(
  path: string,
  handler: Effect.Effect<A, LiveAgentError, R>,
  lines: (result: A) => ReadonlyArray<string>,
) =>
  HttpRouter.add(
    "POST",
    `${LIVE_AGENT_API_PREFIX}/${path}`,
    Effect.gen(function* () {
      const result = yield* handler;
      return (yield* wantsText)
        ? HttpServerResponse.text(lines(result).join("\n"), { headers: NO_STORE })
        : yield* HttpServerResponse.json(result, { headers: NO_STORE });
    }).pipe(Effect.catchTags({ LiveAgentError: failure })),
  );

const joinRoute = api(
  "join",
  Effect.gen(function* () {
    const input = yield* readInput.pipe(Effect.flatMap(decodeJoin), Effect.mapError(invalid));
    const connected = yield* bearer.pipe(Effect.option);
    return yield* (yield* LiveAgents).join(input, Option.getOrUndefined(connected));
  }),
  (joined) => [joined.token, joined.name.replaceAll(/\s+/g, " "), ""],
);
const checkInviteRoute = api(
  "check-invite",
  Effect.gen(function* () {
    const { code } = yield* readInput.pipe(
      Effect.flatMap(decodeInviteCheck),
      Effect.mapError(invalid),
    );
    yield* (yield* LiveAgents).checkInvite(code);
    return {};
  }),
  () => [],
);
const pollRoute = api(
  "poll",
  Effect.gen(function* () {
    const token = yield* bearer;
    const input = yield* readInput.pipe(Effect.flatMap(decodePoll), Effect.mapError(invalid));
    return yield* (yield* LiveAgents).poll(
      token,
      input.busy === true,
      input.id,
      input.roomFile,
      input.next,
    );
  }),
  ({ delivery }) => (delivery ? [delivery.id, delivery.prompt, ""] : []),
);
const activityRoute = api(
  "activity",
  Effect.gen(function* () {
    const token = yield* bearer;
    const input = yield* readInput.pipe(Effect.flatMap(decodeActivity), Effect.mapError(invalid));
    return yield* (yield* LiveAgents).activity(token, input);
  }),
  ({ stop }) => (stop ? ["stop", ""] : []),
);
const permissionRoute = api(
  "permission",
  Effect.gen(function* () {
    const token = yield* bearer;
    const input = yield* readInput.pipe(Effect.flatMap(decodePermission), Effect.mapError(invalid));
    return yield* (yield* LiveAgents).permission(token, input);
  }),
  ({ decision, stop }) => [stop ? "stop" : (decision ?? "wait"), ""],
);
const roomRoute = api(
  "room",
  Effect.gen(function* () {
    const token = yield* bearer;
    const input = yield* readInput.pipe(Effect.flatMap(decodeRoom), Effect.mapError(invalid));
    return { text: yield* (yield* LiveAgents).room(token, input) };
  }),
  ({ text }) => [text, ""],
);
const reportRoute = api(
  "report",
  Effect.gen(function* () {
    const token = yield* bearer;
    const input = yield* readInput.pipe(Effect.flatMap(decodeReport), Effect.mapError(invalid));
    yield* (yield* LiveAgents).report(token, input);
    return {};
  }),
  () => [],
);

const download = (file: string, contentType: string, body: () => string) =>
  HttpRouter.add(
    "GET",
    `${LIVE_AGENT_API_PREFIX}/${file}`,
    Effect.sync(() =>
      HttpServerResponse.text(body(), {
        contentType,
        headers: { ...NO_STORE, "x-content-type-options": "nosniff" },
      }),
    ),
  );
/** Each add-on is one file, so the shared connection code goes in front of the tool's own part. */
const joined = (connection: string, tool: string) => `${connection}\n${tool}`;
const script = (tool: "pi" | "opencode") => () =>
  joined(
    rawAsset("liveAgents/addons/connection.raw.js"),
    tool === "pi"
      ? rawAsset("liveAgents/addons/pi.raw.js")
      : rawAsset("liveAgents/addons/opencode.raw.js"),
  );
const shell = (tool: "antigravity" | "codex" | "claude") => () =>
  joined(
    rawAsset("liveAgents/addons/connection.raw.sh"),
    tool === "codex"
      ? rawAsset("liveAgents/addons/codex.raw.sh")
      : tool === "claude"
        ? rawAsset("liveAgents/addons/claude.raw.sh")
        : rawAsset("liveAgents/addons/antigravity.raw.sh"),
  );
const JAVASCRIPT = "text/javascript; charset=utf-8";
const SHELL = "text/x-shellscript; charset=utf-8";

export const layer = Layer.mergeAll(
  joinRoute,
  checkInviteRoute,
  pollRoute,
  activityRoute,
  permissionRoute,
  roomRoute,
  reportRoute,
  download("install.sh", SHELL, () => rawAsset("liveAgents/addons/install.raw.sh")),
  download("pi.js", JAVASCRIPT, script("pi")),
  download("opencode.js", JAVASCRIPT, script("opencode")),
  download("invite.sh", SHELL, () =>
    joined(
      rawAsset("liveAgents/addons/connection.raw.sh"),
      rawAsset("liveAgents/addons/invite.raw.sh"),
    ),
  ),
  download("codex.sh", SHELL, shell("codex")),
  download("antigravity.sh", SHELL, shell("antigravity")),
  download("claude.sh", SHELL, shell("claude")),
);
