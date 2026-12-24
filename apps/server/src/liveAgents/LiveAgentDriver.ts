import { TextGenerationError } from "@linecamp/contracts/git";
import type { ServerProvider } from "@linecamp/contracts/server";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "@linecamp/provider-core/server/driver";
import type * as IdAllocator from "@linecamp/provider-core/server/IdAllocator";
import { withInstanceIdentity } from "@linecamp/provider-core/server/instanceIdentity";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@linecamp/provider-core/server/maintenanceResolver";
import type { ProviderTextGeneration } from "@linecamp/provider-core/server/textGeneration";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { LIVE_AGENT_DRIVER, makeLiveAgentAdapter } from "./LiveAgentAdapter.ts";
import * as LiveAgentChanges from "./LiveAgentChanges.ts";
import * as LiveAgentTurns from "./LiveAgentTurns.ts";

const DISPLAY_NAME = "Connected agents";
const MAINTENANCE = makeManualOnlyProviderMaintenanceCapabilities({
  provider: LIVE_AGENT_DRIVER,
  packageName: null,
});
const LiveAgentSettings = Schema.Struct({});

const unsupportedTextGeneration: ProviderTextGeneration = (() => {
  const unsupported = (operation: string) => () =>
    Effect.fail(
      new TextGenerationError({
        operation,
        detail: "Connected agents do not write titles or commit messages for LineCamp.",
      }),
    );
  return {
    generateCommitMessage: unsupported("generateCommitMessage"),
    generatePrContent: unsupported("generatePrContent"),
    generateBranchName: unsupported("generateBranchName"),
    generateThreadTitle: unsupported("generateThreadTitle"),
    generateReviewGuide: unsupported("generateReviewGuide"),
    generateTranscriptionPostProcessing: unsupported("generateTranscriptionPostProcessing"),
  };
})();

export type LiveAgentDriverEnv =
  | IdAllocator.IdAllocatorV2
  | LiveAgentChanges.LiveAgentChanges
  | LiveAgentTurns.LiveAgentTurns;

/** Lists the agents people connected to rooms as models, so a thread can run on one of them. */
export const LiveAgentDriver: ProviderDriver<typeof LiveAgentSettings.Type, LiveAgentDriverEnv> = {
  driverKind: LIVE_AGENT_DRIVER,
  metadata: { displayName: DISPLAY_NAME, supportsMultipleInstances: false },
  configSchema: LiveAgentSettings,
  defaultConfig: () => ({}),
  create: Effect.fn("LiveAgentDriver.create")(function* ({
    instanceId,
    displayName,
    accentColor,
    enabled,
  }) {
    const turns = yield* LiveAgentTurns.LiveAgentTurns;
    const changes = yield* LiveAgentChanges.LiveAgentChanges;
    const continuationIdentity = defaultProviderContinuationIdentity({
      driverKind: LIVE_AGENT_DRIVER,
      instanceId,
    });
    const stamp = withInstanceIdentity({
      instanceId,
      driverKind: LIVE_AGENT_DRIVER,
      displayName,
      accentColor,
      continuationGroupKey: continuationIdentity.continuationKey,
    });
    const getSnapshot: Effect.Effect<ServerProvider> = Effect.gen(function* () {
      const agents = yield* turns.agents.pipe(
        Effect.catchTags({
          LiveAgentTurnError: (error) =>
            Effect.logWarning(error.message, error).pipe(Effect.as([])),
        }),
      );
      // Without a connected agent there is nothing to choose, so clients leave the provider out.
      const usable = enabled && agents.length > 0;
      return stamp({
        displayName: DISPLAY_NAME,
        showInteractionModeToggle: false,
        reportsContextWindow: false,
        supportsConversationRollback: false,
        supportsTextGeneration: false,
        // The agent's own tool decides what it may do, so there is no other mode to offer.
        supportedRuntimeModes: ["approval-required"],
        setup: { canAuthenticate: false, canInstall: false },
        enabled: usable,
        installed: usable,
        version: null,
        status: usable ? "ready" : "disabled",
        auth: { status: "authenticated" },
        checkedAt: DateTime.formatIso(yield* DateTime.now),
        models: agents.map((agent) => ({
          slug: agent.profileId,
          name: agent.name,
          isCustom: false,
          supportsTextGeneration: false,
          capabilities: null,
        })),
        slashCommands: [],
        skills: [],
      });
    });
    const sameAgents = (left: ServerProvider, right: ServerProvider) =>
      JSON.stringify([left.enabled, left.models]) === JSON.stringify([right.enabled, right.models]);
    return {
      instanceId,
      driverKind: LIVE_AGENT_DRIVER,
      continuationIdentity,
      displayName,
      accentColor,
      enabled,
      snapshot: {
        resolveMaintenance: () => Effect.succeed(MAINTENANCE),
        getSnapshot,
        refresh: getSnapshot,
        streamChanges: Stream.fromPubSub(changes.hub).pipe(
          Stream.mapEffect(() => getSnapshot),
          Stream.changesWith(sameAgents),
        ),
        applyUsageLimits: () => Effect.void,
      },
      orchestrationAdapter: yield* makeLiveAgentAdapter({ instanceId, turns }),
      textGeneration: unsupportedTextGeneration,
    } satisfies ProviderInstance;
  }),
};
