import * as Context from "effect/Context";
import type * as McpInvocationContext from "./McpInvocationContext.ts";
import type * as McpSessionRegistry from "./McpSessionRegistry.ts";

/** Transport admission, independent of caller-controlled invocation metadata. */
export class McpRequestAuthorization extends Context.Service<
  McpRequestAuthorization,
  McpSessionRegistry.McpAdmissionLifetime & {
    readonly providerIdentity?: McpInvocationContext.McpThreadInvocationScope;
  }
>()("linecamp/mcp/McpRequestAuthorization") {}
