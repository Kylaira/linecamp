import { assert, it } from "@effect/vitest";

import { readableToolInput, redactSecrets } from "./redactSecrets.ts";

// Joined here so that no scanner reads these as real keys.
const key = (...parts: ReadonlyArray<string>) => parts.join("");

it.each([
  ["export DB_PASSWORD=hunter2hunter2 && run", "export DB_PASSWORD=**** && run"],
  ['curl -d \'{"apiKey": "abcd1234efgh"}\'', 'curl -d \'{"apiKey": ****"}\''],
  ["curl -H 'Authorization: Bearer 8f2d0c1e9b7a4f6e'", "curl -H 'Authorization: Bearer ****'"],
  ["psql postgres://me:pa55word@db/app", "psql postgres://me:****@db/app"],
  ["login --token abc123def456 --user me", "login --token **** --user me"],
  ["curl -u chris:letmein https://x.test", "curl -u chris:**** https://x.test"],
  ["sshpass -p letmein ssh host", "sshpass -p **** ssh host"],
  ["echo 'letmein' | sudo -S ls", "echo **** | sudo -S ls"],
  [
    key("git clone https://", "ghp_", "a".repeat(36), "@github.com/x"),
    "git clone https://****@github.com/x",
  ],
  [key("ANTHROPIC ", "sk-ant-", "api03-", "b1".repeat(30)), "ANTHROPIC ****"],
  [
    key("-----BEGIN OPENSSH PRIVATE ", "KEY-----\nabc\ndef\n-----END OPENSSH PRIVATE KEY-----"),
    "-----BEGIN OPENSSH PRIVATE KEY-----****-----END OPENSSH PRIVATE KEY-----",
  ],
])("hides the credential in %s", (text, expected) => {
  assert.equal(redactSecrets(text), expected);
});

it.each([
  "systemctl --user restart relay",
  'curl -H "Authorization: Bearer $TOKEN" https://x.test',
  "API_KEY=$(cat ~/.key) node run.ts",
  "git commit -m 'Rotate the session token'",
  "rg -n 'max_tokens: 4096' src",
  "docker run -u 1000:1000 image",
  "cat src/tokens.ts src/risk-assessment-and-planning-notes.md",
])("keeps %s", (text) => {
  assert.equal(redactSecrets(text), text);
});

it("reads a tool's input without the values its keys call secret", () => {
  assert.equal(
    readableToolInput({ path: "/src/a.ts", password: "letmein", options: { limit: 5 } }, 100),
    "/src/a.ts **** 5",
  );
});
