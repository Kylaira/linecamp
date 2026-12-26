import * as Schema from "effect/Schema";

// Apart from workspaceOwner.ts, which imports auth.ts, so that auth.ts can use it too.
export const WorkspaceRole = Schema.Literals(["owner", "controller", "viewer"]);
export type WorkspaceRole = typeof WorkspaceRole.Type;
