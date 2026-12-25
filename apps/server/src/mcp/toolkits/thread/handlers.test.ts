import { expect, it } from "@effect/vitest";
import { MessageId, RunId } from "@linecamp/contracts/baseSchemas";
import { LIVE_AGENT_INSTANCE_ID } from "@linecamp/contracts/liveAgent";
import type { OrchestrationV2ThreadProjection } from "@linecamp/contracts/orchestrationV2";
import { ProviderInstanceId } from "@linecamp/contracts/providerInstance";

import { goesToConnectedAgent, normalizeAnswerKeys, queueEntry } from "./handlers.ts";

it("goesToConnectedAgent finds a waiting message bound for a connected agent", () => {
  const runId = RunId.make("run-1");
  const codex = { instanceId: ProviderInstanceId.make("codex"), model: "m" };
  const live = { instanceId: LIVE_AGENT_INSTANCE_ID, model: "profile-1" };
  const bound = (thread: typeof codex, run: typeof codex | undefined) =>
    goesToConnectedAgent(
      {
        thread: { modelSelection: thread },
        runs: [{ id: runId, status: "queued", modelSelection: run }],
      } as unknown as Parameters<typeof goesToConnectedAgent>[0],
      runId,
    );

  expect(bound(codex, codex)).toBe(false);
  expect(bound(codex, undefined)).toBe(false);
  // The run keeps the choice it was queued with; one that follows the thread has the thread's.
  expect(bound(codex, live)).toBe(true);
  expect(bound(live, codex)).toBe(true);
});

it("queueEntry cuts queued text at a whole grapheme", () => {
  const runId = RunId.make("run-1");
  const entry = (text: string) =>
    queueEntry(
      {
        runs: [{ id: runId, status: "queued", userMessageId: MessageId.make("message-1") }],
        messages: [{ id: MessageId.make("message-1"), text }],
      } as unknown as Pick<OrchestrationV2ThreadProjection, "runs" | "messages">,
      runId,
      1000,
    );

  expect(entry(`${"a".repeat(999)}🇺🇸`)).toMatchObject({ text: "a".repeat(999), truncated: true });
  expect(entry(`${"a".repeat(999)}ကါ`)).toMatchObject({ text: "a".repeat(999), truncated: true });
  expect(entry("a".repeat(1000))).toMatchObject({ text: "a".repeat(1000), truncated: false });
});

it("normalizeAnswerKeys unwraps a quoted key only when it uniquely matches a question id", () => {
  expect(normalizeAnswerKeys({ '"0"': "Allow" }, new Set(["0"]))).toEqual({ "0": "Allow" });

  const withQuotes = 'Should I update "fs_backend.py"?';
  expect(
    normalizeAnswerKeys({ [JSON.stringify(withQuotes)]: "Yes" }, new Set([withQuotes])),
  ).toEqual({ [withQuotes]: "Yes" });
  expect(normalizeAnswerKeys({ [`"${withQuotes}"`]: "Yes" }, new Set([withQuotes]))).toEqual({
    [withQuotes]: "Yes",
  });

  for (const [answers, ids] of [
    [{ '"0"': "Literal" }, ['"0"']],
    [{ "0": "Direct", '"0"': "Quoted" }, ["0"]],
    [{ '"a\\"b"': "First", '"a"b"': "Second" }, ['a"b']],
    [{ '"99"': "Unknown" }, ["0"]],
  ] as const) {
    expect(normalizeAnswerKeys(answers, new Set(ids))).toBe(answers);
  }
});
