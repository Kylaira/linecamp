import type {
  AgentAssignmentList,
  AgentAssignmentReceipt,
  AgentAssignmentRequest,
} from "@linecamp/contracts/agentAssignment";
import type { AgentProfile } from "@linecamp/contracts/agentProfile";
import type { RoomController } from "./roomController.ts";
export interface AssignmentPort {
  list(roomId: string | undefined, after: string | null): Promise<AgentAssignmentList>;
  accept(input: AgentAssignmentRequest): Promise<AgentAssignmentReceipt>;
}
export class AssignmentController {
  private value = {
    access: "checking" as "checking" | "allowed" | "denied",
    generation: 0,
    profiles: [] as readonly AgentProfile[],
    assignments: [] as readonly AgentAssignmentReceipt[],
    next: null as string | null,
    error: false,
    busy: false,
    statuses: {} as Readonly<Record<string, string>>,
  };
  private listeners = new Set<() => void>();
  private attempts = new Map<string, string>();
  private disposeOwner: () => void;
  private epoch = 0;
  private load = 0;
  private roomId: string | undefined;
  private after: string | null = null;
  private readonly port: AssignmentPort;
  private readonly newId: () => string;
  constructor(port: AssignmentPort, newId: () => string, owner: RoomController, roomId?: string) {
    this.port = port;
    this.newId = newId;
    this.roomId = roomId;
    const sync = () => {
      const state = owner.getSnapshot();
      const previousAccess = this.value.access;
      if (state.authorityGeneration !== this.value.generation || state.access === "denied") {
        this.epoch++;
        this.load++;
        this.attempts.clear();
        this.patch({
          assignments: [],
          profiles: [],
          statuses: {},
          next: null,
          error: false,
          busy: false,
          generation: state.authorityGeneration,
          access: state.access,
        });
      } else
        this.patch({
          access: state.access,
          profiles:
            state.access === "allowed" && state.profiles._tag === "Success"
              ? // A live agent's own session cannot be started for a task.
                state.profiles.value.filter((profile) => !profile.live)
              : [],
        });
      if (state.access === "allowed" && previousAccess !== "allowed") void this.refresh();
    };
    this.disposeOwner = owner.subscribe(sync);
    sync();
  }
  dispose() {
    this.disposeOwner();
    this.epoch++;
    this.load++;
    this.attempts.clear();
    this.patch({ access: "denied", profiles: [], assignments: [], statuses: {} });
    this.listeners.clear();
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
  async refresh(roomId = this.roomId, after = this.after) {
    this.roomId = roomId;
    this.after = after;
    if (this.value.access !== "allowed") return;
    const epoch = this.epoch;
    const load = ++this.load;
    try {
      const result = await this.port.list(roomId, after);
      if (epoch === this.epoch && load === this.load && this.value.access === "allowed")
        this.patch({ ...result, error: false });
    } catch {
      if (epoch === this.epoch && load === this.load) this.patch({ error: true });
    }
  }
  async submit(request: AgentAssignmentRequest) {
    try {
      return { _tag: "Success" as const, value: await this.accept(request) };
    } catch {
      return { _tag: "Failure" as const };
    }
  }
  async accept(request: AgentAssignmentRequest) {
    if (this.value.access !== "allowed" || this.value.busy)
      throw new Error("Owner access required");
    const { id: _id, ...payload } = request;
    const key = JSON.stringify(payload);
    const id = this.attempts.get(key) ?? this.newId();
    this.attempts.set(key, id);
    const epoch = this.epoch;
    this.patch({ busy: true, error: false });
    try {
      const receipt = await this.port.accept({ ...payload, id });
      if (epoch !== this.epoch || this.value.access !== "allowed")
        throw new Error("Owner access changed");
      this.attempts.delete(key);
      await this.refresh();
      return receipt;
    } finally {
      if (epoch === this.epoch) this.patch({ busy: false });
    }
  }
}
