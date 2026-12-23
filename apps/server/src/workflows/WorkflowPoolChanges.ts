import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
export class WorkflowPoolChanges extends Context.Service<
  WorkflowPoolChanges,
  PubSub.PubSub<void>
>()("linecamp/workflows/WorkflowPoolChanges") {}
export const layer = Layer.effect(WorkflowPoolChanges, PubSub.unbounded<void>());
