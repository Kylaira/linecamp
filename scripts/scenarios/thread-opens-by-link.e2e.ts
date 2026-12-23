import { expect } from "e2e";

import { test, WEB } from "./lc.ts";

test(
  "A seeded thread opens by its link and shows its history",
  WEB,
  async ({ lc, app, screen }) => {
    const project = await lc.project("demo");
    const thread = await lc.thread({
      project,
      title: "Earlier work",
      messages: ["first", "second"],
    });
    await lc.open(thread);

    await expect(screen.getByText("second fixture turn complete", { exact: false })).toBeVisible();
    await app.screenshot("thread");
  },
);
