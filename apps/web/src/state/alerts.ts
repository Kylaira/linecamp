import { WS_METHODS } from "@linecamp/contracts/rpc";
import { createEnvironmentRpcCommand } from "@linecamp/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../connection/runtime";

export const alertsStatus = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "alerts:status",
  tag: WS_METHODS.alertsStatus,
});
export const alertsSubscribe = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "alerts:subscribe",
  tag: WS_METHODS.alertsSubscribe,
});
export const alertsUnsubscribe = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "alerts:unsubscribe",
  tag: WS_METHODS.alertsUnsubscribe,
});
export const alertsTest = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "alerts:test",
  tag: WS_METHODS.alertsTest,
});
