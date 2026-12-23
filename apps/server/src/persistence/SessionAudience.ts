import * as Schema from "effect/Schema";

// Issuance provenance, never client metadata or a claim that a person is present.
export const SessionAudience = Schema.Literals(["client", "agent", "mcp", "peer", "unknown"]);
export type SessionAudience = typeof SessionAudience.Type;
