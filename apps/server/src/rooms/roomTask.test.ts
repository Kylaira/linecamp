import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as Sqlite from "../persistence/Sqlite.ts";
import { isRoomTaskSql, parseRoomTask } from "./roomTask.ts";

const answers: ReadonlyArray<readonly [string, ReturnType<typeof parseRoomTask>]> = [
  ["TASK: Fix the login page", { title: "Fix the login page", project: null }],
  ["TASK: Fix it\r\nPROJECT: Shop\r\n", { title: "Fix it", project: "Shop" }],
  ["Sure.\n\n**TASK:** `Fix it`", { title: "Fix it", project: null }],
  ["TASK:", { title: "Room task", project: null }],
  [`TASK: ${"x".repeat(300)}`, { title: "x".repeat(120), project: null }],
  ["TASK: Fix\u001b\u0008 \u202Eit\u0007", { title: "Fix it", project: null }],
  ["The TASK: line is for work.", null],
  ["task: lower case is ordinary text", null],
  [`${"An answer. ".repeat(30)}\nTASK: quoted`, null],
  // The database counts an emoji as one character, so the server does too.
  [`${"🎉".repeat(120)}\nTASK: Fix it`, { title: "Fix it", project: null }],
  [`${"🎉".repeat(200)}\nTASK: Fix it`, null],
  ["", null],
];

it.effect("the server and the database agree on what is a task", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    for (const [answer, expected] of answers) {
      expect(parseRoomTask(answer)).toEqual(expected);
      const rows = yield* sql<{ task: number }>`SELECT ${sql.literal(isRoomTaskSql("s"))} AS task
        FROM (SELECT json_quote(${answer}) AS result_json) s`;
      expect(rows[0]!.task === 1).toBe(expected !== null);
    }
    const none = yield* sql<{ task: number }>`SELECT ${sql.literal(isRoomTaskSql("s"))} AS task
      FROM (SELECT NULL AS result_json) s`;
    expect(none[0]!.task).toBe(0);
  }).pipe(Effect.provide(Layer.fresh(Sqlite.layerMemory))),
);
