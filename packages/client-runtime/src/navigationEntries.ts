import { msg } from "gt-i18n";

export const OPTIONAL_NAVIGATION_ENTRIES = ["agentMap", "pullRequests", "issues", "usage"] as const;

export const NAVIGATION_ENTRY_LABELS = {
  agentMap: msg("Agent map"),
  pullRequests: msg("Pull requests"),
  issues: msg({ context: "sidebar link to the list of issues" })`Issues`,
  usage: msg("Usage"),
};
