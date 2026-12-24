/** What people write in a room, and whether it should open a thread. Written for LineCamp 0.4.0. */
export const roomTaskCases: ReadonlyArray<{
  readonly id: string;
  readonly text: string;
  readonly task: boolean;
  readonly project?: string;
}> = [
  { id: "fix", text: "the login page is broken on safari, can you fix it", task: true },
  {
    id: "dictated",
    text: "okay so um I want you to add a dark mode to the settings page",
    task: true,
  },
  {
    id: "research",
    text: "Look into which payment provider suits us and write it up.",
    task: true,
  },
  {
    id: "named",
    text: "Update the billing docs in Acme Website for the new prices",
    task: true,
    project: "Acme Website",
  },
  { id: "forced", text: "Why do our tests take so long? Make this a thread.", task: true },
  { id: "polite", text: "Could you please clean up the old feature flags?", task: true },
  {
    id: "several",
    text: "bump the dependencies, run the tests and tell me what broke",
    task: true,
  },
  { id: "greeting", text: "Hey, are you there?", task: false },
  { id: "fact", text: "What's the difference between a mutex and a semaphore?", task: false },
  {
    id: "opinion",
    text: "Should we use Postgres or SQLite for a small internal tool?",
    task: false,
  },
  { id: "thanks", text: "great work, thanks!", task: false },
  { id: "status", text: "what are you working on right now?", task: false },
  { id: "about-fixing", text: "How do people usually fix a memory leak in Node?", task: false },
  { id: "correction", text: "No, I meant the other one. Never mind.", task: false },
];
