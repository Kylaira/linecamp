import { expect } from "e2e";

import { test, WEB } from "./lc.ts";

test(
  "A moved draft loads the workspace default of a project it has never opened",
  WEB,
  async ({ lc, app, browser, screen }) => {
    await lc.project("checkout-project", {
      "linecamp.json": JSON.stringify({ defaultThreadEnvMode: "local" }),
    });
    await lc.open();
    const picker = browser.locator("[data-draft-project-trigger]");
    const workspace = browser.locator('[data-composer-shortcut="composer.workspace"]');
    await picker.filter({ hasText: "checkout-project" }).waitFor();
    await screen.getByRole("textbox").fill("Plan the implementation");

    await lc.project("worktree-project", {
      "linecamp.json": JSON.stringify({ defaultThreadEnvMode: "worktree" }),
    });
    await picker.tap();
    await screen.getByRole("option", "worktree-project", { exact: true }).tap();
    await picker.filter({ hasText: "worktree-project" }).waitFor();
    await app.screenshot("workspace-after-moving-draft");
    await expect(workspace).toContainText("New worktree");
  },
);
