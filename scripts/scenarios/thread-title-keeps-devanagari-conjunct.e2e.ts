import { expect } from "e2e";

import { test, WEB } from "./lc.ts";

test(
  "An automatic thread title keeps a Devanagari conjunct intact",
  WEB,
  async ({ lc, app, screen }) => {
    await lc.project("demo");
    await lc.open();

    const prefix = "Please review the changes we made in the module";
    const composer = screen.getByRole("textbox");
    await composer.fill(`${prefix} क्षमा before publishing the release notes`);
    await composer.press("Enter");

    const title = screen.getByRole("heading", new RegExp(`^${prefix}`));
    await title.waitFor();
    await app.screenshot("first-message-title");
    expect(await title.textContent()).toBe(`${prefix}...`);
  },
);
