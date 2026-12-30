import {
  RemoteEnvironmentAuthFetchError,
  RemoteEnvironmentAuthUndeclaredStatusError,
} from "./rpc/http.ts";
import { AuthSessionState, EnvironmentAuthorizationError } from "@linecamp/contracts/auth";
import { CoordinatorTransportError } from "@linecamp/contracts/coordinatorAuthorization";
import {
  CoordinatorSetupError,
  type CoordinatorSetupStatus,
} from "@linecamp/contracts/coordinatorSetup";
import {
  EnvironmentHttpForbiddenError,
  EnvironmentScopeRequiredError,
} from "@linecamp/contracts/environmentConnectHttp";
import {
  EnvironmentAuthInvalidError,
  EnvironmentOperationForbiddenError,
} from "@linecamp/contracts/environmentHttp";
import type { WorkspaceOwnerAccess } from "@linecamp/contracts/workspaceOwner";
import * as Schema from "effect/Schema";
const isSetupError = Schema.is(CoordinatorSetupError);
const isTransportError = Schema.is(CoordinatorTransportError);
const isScopeError = Schema.is(EnvironmentAuthorizationError);
const isHttpDenied = Schema.is(
  Schema.Union([
    EnvironmentAuthInvalidError,
    EnvironmentHttpForbiddenError,
    EnvironmentScopeRequiredError,
    EnvironmentOperationForbiddenError,
  ]),
);
const isAuthSession = Schema.is(AuthSessionState);
const isFetchError = Schema.is(RemoteEnvironmentAuthFetchError);
const isStatusError = Schema.is(RemoteEnvironmentAuthUndeclaredStatusError);
const authorityDenied = (error: unknown) =>
  isHttpDenied(error) ||
  (isStatusError(error) && (error.status === 401 || error.status === 403)) ||
  (isFetchError(error) && isAuthSession(error.cause) && !error.cause.authenticated) ||
  isScopeError(error) ||
  (isSetupError(error) && error.reason === "authority_required") ||
  (isTransportError(error) && error.reason === "access_denied");
import { msg } from "gt-i18n";
export const coordinatorSetupCopy = {
  title: msg("Private coordinator"),
  setup: msg("Review owner devices before enabling private mode."),
  pending: msg("Activation is pending. Restart the host to inspect recorded work."),
  blocked: msg("Recorded work blocks activation. Reverse setup and restart to recover it."),
  restarting: msg("Restart requested. Waiting for the host…"),
  restart_required: msg("Restart required. Use the host's normal restart command."),
  enabled: msg("Private coordinator enabled."),
  waiting: msg("Waiting for owner access…"),
  error: msg("Status unavailable. Retry to reconcile before making another change."),
  restrictions: msg(
    "Private mode holds scheduled work unless an owner allows it, and refuses webhooks and PR-watch wakeups. Accepted tasks retain repair, children and recovery.",
  ),
  schedules: msg("Run scheduled work in private mode"),
  schedulesDetail: msg(
    "Scheduled tasks and workflows on a timer start by themselves, with nobody watching. Webhooks stay refused.",
  ),
  relay: msg(
    "A linked relay blocks activation because its held work cannot be inspected. Setup does not unlink or wake it.",
  ),
  activate: msg("Enable and restart"),
  reverse: msg("Reverse and restart"),
  retry: msg("Refresh status"),
};
export interface CoordinatorSetupPort {
  status(): Promise<CoordinatorSetupStatus>;
  activate(expectedRevision: number): Promise<CoordinatorSetupStatus>;
  reverse(expectedRevision: number): Promise<CoordinatorSetupStatus>;
}
export class CoordinatorSetupController {
  private value = {
    access: "checking" as "checking" | "allowed" | "denied",
    status: null as CoordinatorSetupStatus | null,
    busy: false,
    error: false,
  };
  private authority: WorkspaceOwnerAccess = null;
  private generation = 0;
  private read = 0;
  private listeners = new Set<() => void>();
  private readonly port: CoordinatorSetupPort;
  private readonly recovery: boolean;
  constructor(port: CoordinatorSetupPort, recovery = false) {
    this.recovery = recovery;
    this.port = port;
  }
  readonly getSnapshot = () => this.value;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private patch(value: Partial<typeof this.value>) {
    this.value = { ...this.value, ...value };
    for (const listener of this.listeners) listener();
  }
  clear() {
    this.generation++;
    this.read++;
    this.authority = null;
    this.patch({ access: "denied", status: null, busy: false, error: false });
  }
  checking() {
    this.generation++;
    this.read++;
    this.patch({ access: "checking", status: null, busy: false });
  }
  authorize(authority: WorkspaceOwnerAccess) {
    if (!authority || (authority.role !== undefined && authority.role !== "owner")) {
      this.clear();
      return;
    }
    if (
      this.authority &&
      (this.authority.sessionId !== authority.sessionId ||
        this.authority.bindingRevision !== authority.bindingRevision)
    )
      this.clear();
    this.authority = authority;
    this.patch({ access: "allowed" });
    void this.refresh();
  }
  async refresh() {
    if (!this.recovery && this.value.access !== "allowed") return;
    if (this.recovery) this.checking();
    const generation = this.generation;
    const read = ++this.read;
    try {
      const status = await this.port.status();
      if (generation === this.generation && read === this.read)
        this.patch({ status, error: false, access: "allowed" });
    } catch (error) {
      if (generation === this.generation && read === this.read) {
        if (authorityDenied(error)) this.clear();
        else this.patch({ error: true });
      }
    }
  }
  async change(reverse: boolean) {
    const current = this.value.status;
    if (!current || this.value.access !== "allowed" || this.value.busy || this.value.error) return;
    if (
      (!reverse && this.recovery) ||
      (reverse ? current.enforcement === "off" : current.state !== "setup")
    )
      return;
    const generation = this.generation;
    this.read++;
    this.patch({ busy: true });
    try {
      const status = await (reverse
        ? this.port.reverse(current.revision)
        : this.port.activate(current.revision));
      if (generation === this.generation) this.patch({ status });
    } catch (error) {
      if (generation === this.generation) {
        if (authorityDenied(error)) this.clear();
        else this.patch({ error: true });
      }
    } finally {
      if (generation === this.generation) {
        this.patch({ busy: false });
        await this.refresh();
      }
    }
  }
}
