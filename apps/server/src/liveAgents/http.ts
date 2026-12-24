import {
  LIVE_AGENT_ADDON_PREFIX,
  LIVE_AGENT_API_PREFIX,
  LiveAgentError,
  LiveAgentJoinRequest,
  LiveAgentPollRequest,
  LiveAgentReport,
} from "@linecamp/contracts";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

import { rawAsset } from "../rawAsset.ts";
import { liveAgentInstallScript } from "./installScript.ts";
import { LiveAgents } from "./LiveAgents.ts";

const NO_STORE = { "cache-control": "no-store" };
/** The longest reply, with room for characters that take several bytes. */
const MAX_BODY_BYTES = 512 * 1024;

const decodeJoin = Schema.decodeUnknownEffect(LiveAgentJoinRequest);
const decodePoll = Schema.decodeUnknownEffect(LiveAgentPollRequest);
const decodeReport = Schema.decodeUnknownEffect(LiveAgentReport);

const STATUS = {
  invalid_input: 400,
  invalid_code: 403,
  unauthorized: 401,
  not_found: 404,
  id_conflict: 409,
  storage_failed: 500,
} as const;
const failure = (error: LiveAgentError) =>
  HttpServerResponse.json(
    { reason: error.reason, message: error.message },
    { status: STATUS[error.reason], headers: NO_STORE },
  );

const readJson = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (Number(request.headers["content-length"] ?? "0") > MAX_BODY_BYTES)
    return yield* new LiveAgentError({ reason: "invalid_input" });
  return yield* request.json.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(MAX_BODY_BYTES)),
    Effect.mapError((cause) => new LiveAgentError({ reason: "invalid_input", cause })),
  );
});
const invalid = (cause: unknown) => new LiveAgentError({ reason: "invalid_input", cause });
const bearer = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const match = /^Bearer (\S{1,200})$/.exec(request.headers["authorization"] ?? "");
  if (!match) return yield* new LiveAgentError({ reason: "unauthorized" });
  return match[1]!;
});

const api = <A, R>(path: string, handler: Effect.Effect<A, LiveAgentError, R>) =>
  HttpRouter.add(
    "POST",
    `${LIVE_AGENT_API_PREFIX}/${path}`,
    handler.pipe(
      Effect.flatMap((body) => HttpServerResponse.json(body ?? {}, { headers: NO_STORE })),
      Effect.catchTags({ LiveAgentError: failure }),
    ),
  );

const joinRoute = api(
  "join",
  Effect.gen(function* () {
    const input = yield* readJson.pipe(Effect.flatMap(decodeJoin), Effect.mapError(invalid));
    return yield* (yield* LiveAgents).join(input);
  }),
);
const pollRoute = api(
  "poll",
  Effect.gen(function* () {
    const token = yield* bearer;
    const input = yield* readJson.pipe(Effect.flatMap(decodePoll), Effect.mapError(invalid));
    return yield* (yield* LiveAgents).poll(token, input.busy === true);
  }),
);
const reportRoute = api(
  "report",
  Effect.gen(function* () {
    const token = yield* bearer;
    const input = yield* readJson.pipe(Effect.flatMap(decodeReport), Effect.mapError(invalid));
    return yield* (yield* LiveAgents).report(token, input);
  }),
);

const download = (file: string, contentType: string, body: () => string) =>
  HttpRouter.add(
    "GET",
    `${LIVE_AGENT_ADDON_PREFIX}/${file}`,
    Effect.sync(() =>
      HttpServerResponse.text(body(), {
        contentType,
        headers: { ...NO_STORE, "x-content-type-options": "nosniff" },
      }),
    ),
  );
/** Each add-on is one file, so the shared connection code goes in front of the tool's own part. */
const addon = (tool: "pi" | "opencode") => () =>
  `${rawAsset("liveAgents/addons/connection.raw.js")}\n${
    tool === "pi"
      ? rawAsset("liveAgents/addons/pi.raw.js")
      : rawAsset("liveAgents/addons/opencode.raw.js")
  }`;

export const layer = Layer.mergeAll(
  joinRoute,
  pollRoute,
  reportRoute,
  download("install.sh", "text/x-shellscript; charset=utf-8", () => liveAgentInstallScript),
  download("pi.js", "text/javascript; charset=utf-8", addon("pi")),
  download("opencode.js", "text/javascript; charset=utf-8", addon("opencode")),
);
