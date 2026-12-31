import type { AgentMapTone } from "@linecamp/client-runtime/state/agent-map";

export const AGENT_MAP_TONE_STYLES: Record<
  AgentMapTone,
  { readonly box: string; readonly text: string; readonly edge: string }
> = {
  working: {
    box: "border-sky-500/45 bg-sky-500/6",
    text: "text-sky-600 dark:text-sky-300/90",
    edge: "stroke-sky-500/55",
  },
  attention: {
    box: "border-amber-500/60 bg-amber-500/8",
    text: "text-amber-600 dark:text-amber-300/90",
    edge: "stroke-amber-500/80",
  },
  review: {
    box: "border-emerald-500/50 bg-emerald-500/7",
    text: "text-emerald-600 dark:text-emerald-300/90",
    edge: "stroke-emerald-500/65",
  },
  failed: {
    box: "border-red-500/55 bg-red-500/7",
    text: "text-red-600 dark:text-red-300/90",
    edge: "stroke-red-500/65",
  },
  idle: {
    box: "border-border bg-card",
    text: "text-muted-foreground",
    edge: "stroke-muted-foreground/35",
  },
};
