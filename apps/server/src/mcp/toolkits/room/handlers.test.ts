import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as McpToolAccess from "../../McpToolAccess.ts";
import * as RoomHandlers from "./handlers.ts";
import { RoomToolkit } from "./tools.ts";

it.effect("builds the room tools, which must be offered to threads only", () =>
  Effect.gen(function* () {
    const { tools } = yield* RoomToolkit;
    expect(Object.keys(tools)).toEqual(["lc_room_read", "lc_room_post"]);
  }).pipe(Effect.provide(McpToolAccess.HandlersLayer.layer(RoomHandlers.layer))),
);
