import { expect, it } from "vite-plus/test";

import { agentsAskedIn } from "./roomMentions.ts";

const agents = [
  { id: "nova", name: "Nova" },
  { id: "bo", name: "Bo" },
];
const asked = (markdown: string) => agentsAskedIn(markdown, agents);

it("finds the agents a message asks, but not the ones in code and quotes", () => {
  expect(asked("**@Nova** and @bo, please look.")).toEqual(["nova", "bo"]);
  expect(asked("Write `@Nova` or ``@Nova`` to ask. @Bo?")).toEqual(["bo"]);
  expect(asked("```sh\n@Nova\n```\n@Bo")).toEqual(["bo"]);
  expect(asked("~~~~\n@Nova\n~~~\n@Nova\n~~~~\n@Bo")).toEqual(["bo"]);
  expect(asked("```\n@Nova")).toEqual([]);
  expect(asked("> @Nova said so\n@Bo")).toEqual(["bo"]);
});

// The server does nothing else while it reads a message. These take milliseconds, and would take many
// minutes if a pattern tried the parts of a run as well.
it.each([
  ["backticks", "`".repeat(2_000_000)],
  ["tildes", "~".repeat(2_000_000)],
  ["backticks before text", "`".repeat(1_000_000) + "a".repeat(1_000_000)],
  ["runs that never match", "`a``a".repeat(400_000)],
  ["unfinished names", " @".repeat(1_000_000)],
])("reads a long run of %s at once", (_, text) => {
  expect(asked(text)).toEqual([]);
});
