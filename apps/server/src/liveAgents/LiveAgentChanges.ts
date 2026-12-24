import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";

/** Wakes waiting agents and open rooms after a live agent or one of its messages changes. */
export class LiveAgentChanges extends Context.Service<
  LiveAgentChanges,
  {
    readonly hub: PubSub.PubSub<void>;
    readonly notify: Effect.Effect<void>;
    readonly revision: Effect.Effect<number>;
  }
>()("linecamp/liveAgents/LiveAgentChanges") {}

export const layer = Layer.effect(
  LiveAgentChanges,
  Effect.gen(function* () {
    const hub = yield* PubSub.unbounded<void>();
    let revision = 0;
    return {
      hub,
      revision: Effect.sync(() => revision),
      notify: Effect.suspend(() => {
        revision += 1;
        return PubSub.publish(hub, undefined);
      }).pipe(Effect.asVoid),
    };
  }),
);
