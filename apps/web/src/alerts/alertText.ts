import type { AlertKind } from "@linecamp/contracts/alerts";
import { msg } from "gt-react";

import type { MessageResolver } from "../i18n/messages";

/**
 * The sentences of an alert, in the page's language. The service worker shows an alert while no
 * page is open, so the page saves them where the worker can read them. `{a}` is the agent and
 * `{r}` the room: the worker fills them in.
 */
export function alertText(m: MessageResolver): Record<AlertKind | "agent" | "other", string> {
  const a = "{a}";
  const r = "{r}";
  return {
    finished: m(msg`${{ a }} finished`),
    failed: m(msg`${{ a }} failed`),
    approval: m(msg`${{ a }} needs your approval`),
    input: m(msg`${{ a }} is waiting for your answer`),
    "room-answer": m(msg`${{ a }} answered in ${{ r }}`),
    "room-task": m(msg`${{ a }} finished a task in ${{ r }}`),
    "room-failed": m(msg`${{ a }} failed in ${{ r }}`),
    test: m(msg("Alerts work on this device")),
    agent: m(msg("An agent")),
    other: m(msg("LineCamp needs you")),
  };
}
