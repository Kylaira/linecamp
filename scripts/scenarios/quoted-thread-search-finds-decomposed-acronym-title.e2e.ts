import { expect } from "e2e";

import { test, WEB } from "./lc.ts";

test(
  "Quoted thread search finds an acronym before an accented title word",
  WEB,
  async ({ lc, app, screen }) => {
    const project = await lc.project("demo");
    const composed = "Open APIÉditeur";
    const decomposed = "Open APIE\u0301diteur";
    const shouted = "Open APIE\u0301DITEUR";
    await lc.thread({ project, title: shouted, messages: ["Start"] });
    await lc.thread({ project, title: decomposed, messages: ["Start"] });
    const thread = await lc.thread({ project, title: composed, messages: ["Start"] });
    await lc.open(thread);

    await screen.getByRole("combobox", "Search threads").fill('"open api"');
    const results = screen.getByRole("listbox", "Thread search results");
    await results.getByText(composed, { exact: true }).waitFor();
    await app.screenshot("quoted-acronym-title-results");
    await expect(results.getByText(decomposed, { exact: true })).toBeVisible();
    await expect(results.getByText(shouted, { exact: true })).toBeHidden();
  },
);
