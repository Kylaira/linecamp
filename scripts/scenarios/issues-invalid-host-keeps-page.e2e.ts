import { expect } from "e2e";

import { test, WEB } from "./lc.ts";

test("An invalid host filter keeps the Issues page open", WEB, async ({ lc, app, browser }) => {
  await lc.project("demo");
  await lc.open("/issues?host=true");

  await app.screenshot("issues-invalid-host");
  await expect(browser.locator("h1")).toHaveText("Issues");
});
