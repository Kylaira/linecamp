import type { AgentProfile } from "@linecamp/contracts/agentProfile";
import { type EnvironmentId, type ProjectId, ThreadId } from "@linecamp/contracts/baseSchemas";
import type {
  LiveAgentCode,
  LiveAgentCreate,
  LiveAgentInvite,
} from "@linecamp/contracts/liveAgent";
import type { OrchestrationV2PromptSuggestion } from "@linecamp/contracts/orchestrationV2";
import type {
  Room,
  RoomCreate,
  RoomDetail,
  RoomHistory,
  RoomList,
  RoomMessage,
  RoomPost,
} from "@linecamp/contracts/room";
import type { WorkspaceOwnerAccess } from "@linecamp/contracts/workspaceOwner";
import {
  roomRequest,
  roomCreateInput,
  roomPostInput,
  editRoomMentions,
  roomMentionTrigger,
  roomRecipients,
  roomComposerKeyAllowed,
  type RoomMention,
  type RoomComposerKey,
} from "./rooms.ts";
type Answer<A> =
  | { readonly _tag: "Success"; readonly value: A }
  | { readonly _tag: "Failure" }
  | { readonly _tag: "Initial" };
export interface RoomPort {
  watchMentionSupport?(listener: (enabled: boolean) => void): () => void;
  watchSuggestion?(
    threadId: ThreadId,
    listener: (value: OrchestrationV2PromptSuggestion) => void,
  ): () => void;
  watchUpdates?(listener: () => void): () => void;
  list(after: string | null): Promise<RoomList>;
  get(id: string): Promise<RoomDetail>;
  history(roomId: string, after: number, latest?: boolean): Promise<RoomHistory>;
  profiles(): Promise<readonly AgentProfile[]>;
  create(input: RoomCreate): Promise<Room>;
  post(input: RoomPost): Promise<RoomMessage>;
  archive(roomId: string, archived: boolean): Promise<Room>;
  member(roomId: string, profileId: string, present: boolean): Promise<RoomDetail>;
  taskProject?(roomId: string, projectId: ProjectId | null): Promise<Room>;
  agentHandoffs?(roomId: string, limit: number): Promise<unknown>;
  resumeHandoff?(roomId: string, messageId: string): Promise<unknown>;
  stopHandoffs?(roomId: string, messageId: string): Promise<unknown>;
  createLive?(input: LiveAgentCreate): Promise<LiveAgentCode>;
  renewLiveCode?(profileId: string): Promise<LiveAgentCode>;
  inviteLive?(roomId: string): Promise<LiveAgentInvite>;
  endLiveInvite?(inviteId: string): Promise<unknown>;
  disconnectLive?(profileId: string): Promise<void>;
}
export interface RoomView {
  readonly agentSetup: "closed" | "choose" | "create" | "connect" | "live" | "invite";
  /** Shown once, for the person who asked for it. */
  readonly liveCode: LiveAgentCode | null;
  readonly invite: LiveAgentInvite | null;
  readonly agentSetupGeneration: number;
  readonly agentHost: EnvironmentId | null;
  readonly savedAgent: AgentProfile | null;
  readonly access: "checking" | "allowed" | "denied";
  /** Allowed, or allowed until a moment ago and being asked again. For display only. */
  readonly shown: boolean;
  readonly title: string;
  readonly createMemberIds: readonly string[];
  readonly createPending: boolean;
  readonly mentionsEnabled: boolean;
  readonly selected: string | null;
  readonly after: string | null;
  readonly text: string;
  readonly parentId: string | null;
  readonly mentions: readonly RoomMention[];
  readonly caret: number;
  readonly mentionIndex: number;
  readonly mentionMenuClosed: boolean;
  readonly suggestion: OrchestrationV2PromptSuggestion;
  readonly messageAfter: number;
  readonly busy: boolean;
  readonly error: boolean;
  readonly generation: number;
  readonly authorityGeneration: number;
  readonly rooms: Answer<RoomList>;
  readonly detail: Answer<RoomDetail>;
  readonly history: Answer<RoomHistory>;
  readonly profiles: Answer<readonly AgentProfile[]>;
}
const empty = (): RoomView => ({
  agentSetup: "closed",
  agentSetupGeneration: 0,
  agentHost: null,
  savedAgent: null,
  liveCode: null,
  invite: null,
  access: "checking",
  shown: false,
  title: "",
  createMemberIds: [],
  createPending: false,
  mentionsEnabled: false,
  selected: null,
  after: null,
  text: "",
  parentId: null,
  mentions: [],
  caret: 0,
  mentionIndex: 0,
  mentionMenuClosed: false,
  suggestion: null,
  messageAfter: 0,
  busy: false,
  error: false,
  generation: 0,
  authorityGeneration: 0,
  rooms: { _tag: "Initial" },
  detail: { _tag: "Initial" },
  history: { _tag: "Initial" },
  profiles: { _tag: "Initial" },
});
// The same time a reconnecting device keeps its threads (`ACCESS_RECHECK_GRACE_MS`).
const SHOWN_WHILE_CHECKING_MS = 10_000;
/** One memory-only owner boundary. Views may detach without discarding uncertain writes. */
export class RoomController {
  private value = empty();
  private authority: WorkspaceOwnerAccess = null;
  private epoch = 0;
  private load = 0;
  private latestHistory = true;
  private createAttempt: ReturnType<typeof roomRequest> | null = null;
  private createdRoom: Room | null = null;
  private postAttempt: ReturnType<typeof roomRequest> | null = null;
  private liveAttempt: ReturnType<typeof roomRequest> | null = null;
  private listeners = new Set<() => void>();
  private stopSuggestion: (() => void) | undefined;
  private suggestionSource: string | null = null;
  private suggestionEpoch = 0;
  private dismissedSuggestions = new Set<string>();
  private stopMentionSupport: (() => void) | undefined;
  private supportsMentions = false;
  private stopUpdates: (() => void) | undefined;
  private hideTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly port: RoomPort;
  private readonly newId: () => string;
  constructor(port: RoomPort, newId: () => string) {
    this.port = port;
    this.newId = newId;
  }
  readonly getSnapshot = () => this.value;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) {
      this.stopMentionSupport = this.port.watchMentionSupport?.((enabled) =>
        this.setMentionSupport(enabled),
      );
      this.syncSuggestion();
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.suggestionEpoch++;
        this.stopMentionSupport?.();
        this.stopMentionSupport = undefined;
        this.stopUpdates?.();
        this.stopUpdates = undefined;
        this.stopSuggestion?.();
        this.stopSuggestion = undefined;
        this.suggestionSource = null;
      }
    };
  };
  private patch(value: Partial<RoomView>) {
    this.value = { ...this.value, ...value };
    this.syncSuggestion();
    for (const listener of this.listeners) listener();
  }
  clear() {
    clearTimeout(this.hideTimer);
    this.suggestionEpoch++;
    this.epoch++;
    this.load++;
    this.latestHistory = true;
    this.authority = null;
    this.stopUpdates?.();
    this.stopUpdates = undefined;
    this.stopSuggestion?.();
    this.stopSuggestion = undefined;
    this.suggestionSource = null;
    this.dismissedSuggestions.clear();
    this.createAttempt = null;
    this.createdRoom = null;
    this.postAttempt = null;
    this.liveAttempt = null;
    this.value = {
      ...empty(),
      mentionsEnabled: this.supportsMentions,
      access: "denied",
      generation: this.value.generation + 1,
      authorityGeneration: this.value.authorityGeneration + 1,
    };
    for (const listener of this.listeners) listener();
  }
  /** `refused` hides what is shown at once, and keeps the drafts for when it is let in again. */
  checking(refused = false) {
    if (refused) {
      clearTimeout(this.hideTimer);
      this.load++;
      this.patch({ access: "checking", shown: false });
      return;
    }
    if (this.value.access === "allowed") {
      // What was on its way fails with the connection. Its answer must not replace what is shown.
      this.load++;
      this.hideUnlessAnswered();
    }
    this.patch({ access: "checking" });
  }
  private hideUnlessAnswered() {
    clearTimeout(this.hideTimer);
    // oxlint-disable-next-line effecttsgo/global-date -- this controller is plain, not an Effect
    const startedAt = Date.now();
    // oxlint-disable-next-line effecttsgo/global-timers -- this controller is plain, not an Effect
    this.hideTimer = setTimeout(() => {
      // A suspended app's timer fires late, before it could ask anyone. It gets its time again.
      // oxlint-disable-next-line effecttsgo/global-date -- this controller is plain, not an Effect
      if (Date.now() - startedAt > SHOWN_WHILE_CHECKING_MS * 1.5) this.hideUnlessAnswered();
      else this.patch({ shown: false });
    }, SHOWN_WHILE_CHECKING_MS);
  }
  authorize(authority: WorkspaceOwnerAccess) {
    if (!authority) {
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
    clearTimeout(this.hideTimer);
    this.patch({ access: "allowed", shown: true });
    void this.refresh();
  }
  setMentionSupport(enabled: boolean) {
    this.supportsMentions = enabled;
    this.patch({ mentionsEnabled: enabled, ...(!enabled ? { mentions: [] } : {}) });
  }
  setTitle(title: string) {
    if (!this.value.busy && !this.value.createPending) this.patch({ title: title.slice(0, 200) });
  }
  toggleCreateMember(id: string) {
    const { busy, createPending, profiles, createMemberIds } = this.value;
    if (
      busy ||
      createPending ||
      profiles._tag !== "Success" ||
      !profiles.value.some((p) => p.id === id && p.archivedAt === null)
    )
      return;
    this.patch({
      createMemberIds: createMemberIds.includes(id)
        ? createMemberIds.filter((member) => member !== id)
        : [...createMemberIds, id],
    });
  }
  cancelCreate() {
    if (this.value.busy) return;
    this.createdRoom = null;
    this.createAttempt = null;
    this.patch({ title: "", createMemberIds: [], createPending: false, error: false });
    void this.refresh();
  }
  setText(text: string) {
    if (this.value.busy) return;
    text = text.slice(0, 16000);
    this.patch({
      text,
      mentions: editRoomMentions(this.value.text, text, this.value.mentions),
      caret: text.length,
      mentionIndex: 0,
      mentionMenuClosed: false,
    });
  }
  setCaret(caret: number) {
    if (caret === this.value.caret) return;
    this.patch({
      caret: Math.max(0, Math.min(caret, this.value.text.length)),
      mentionIndex: 0,
      mentionMenuClosed: false,
    });
  }
  mentionCandidates() {
    const { text, caret, mentions, mentionMenuClosed, detail, profiles, access, busy } = this.value;
    if (
      !this.value.mentionsEnabled ||
      access !== "allowed" ||
      busy ||
      mentionMenuClosed ||
      detail._tag !== "Success" ||
      detail.value.room.archivedAt !== null ||
      profiles._tag !== "Success"
    )
      return [];
    const trigger = roomMentionTrigger(text, caret, mentions);
    return trigger === null
      ? []
      : profiles.value
          .filter(
            (profile) =>
              profile.archivedAt === null &&
              detail.value.memberIds.includes(profile.id) &&
              profile.name.toLocaleLowerCase().startsWith(trigger.query),
          )
          .slice(0, 8);
  }
  mentionShortcuts() {
    const { detail, profiles, mentionsEnabled, access } = this.value;
    if (
      !mentionsEnabled ||
      access !== "allowed" ||
      detail._tag !== "Success" ||
      profiles._tag !== "Success"
    )
      return [];
    return profiles.value.filter(
      (profile) => profile.archivedAt === null && detail.value.memberIds.includes(profile.id),
    );
  }
  insertMention(profileId: string) {
    if (
      this.value.busy ||
      this.value.detail._tag !== "Success" ||
      this.value.detail.value.room.archivedAt !== null
    )
      return;
    const profile = this.mentionShortcuts().find((candidate) => candidate.id === profileId);
    if (!profile) return;
    const existing = this.value.mentions.find((mention) => mention.profileId === profileId);
    if (existing) {
      const text = this.value.text;
      const suffix = text.length < 16000 && !/\s$/.test(text) ? " " : "";
      this.patch({
        text: text + suffix,
        caret: text.length + suffix.length,
        mentionMenuClosed: true,
      });
      return;
    }
    const prefix = this.value.text + (this.value.text && !/\s$/.test(this.value.text) ? " " : "");
    const token = `@${profile.name}`;
    const text = prefix + token + " ";
    if (text.length > 16000) return;
    this.patch({
      text,
      mentions: [
        ...this.value.mentions,
        { profileId, name: profile.name, start: prefix.length, end: prefix.length + token.length },
      ],
      caret: text.length,
      mentionMenuClosed: true,
    });
  }
  selectMention(profileId: string) {
    const profile = this.mentionCandidates().find((candidate) => candidate.id === profileId);
    const trigger = roomMentionTrigger(this.value.text, this.value.caret, this.value.mentions);
    if (!profile || !trigger) return;
    const token = `@${profile.name}`;
    const text =
      this.value.text.slice(0, trigger.start) + token + " " + this.value.text.slice(trigger.end);
    if (text.length > 16000) return;
    const mentions = editRoomMentions(this.value.text, text, this.value.mentions);
    this.patch({
      text,
      mentions: [
        ...mentions,
        { profileId, name: profile.name, start: trigger.start, end: trigger.start + token.length },
      ],
      caret: trigger.start + token.length + 1,
      mentionMenuClosed: true,
    });
  }
  private latestSuggestionReply() {
    const { history, detail, access } = this.value;
    if (
      !this.value.mentionsEnabled ||
      access !== "allowed" ||
      detail._tag !== "Success" ||
      detail.value.room.archivedAt !== null ||
      history._tag !== "Success" ||
      history.value.hasMore
    )
      return null;
    const reply = history.value.messages.at(-1)?.agentReply;
    return reply?.status === "completed" &&
      !reply.environmentId &&
      reply.threadId &&
      reply.runId &&
      detail.value.memberIds.includes(reply.profileId)
      ? reply
      : null;
  }
  private syncSuggestion() {
    const watching =
      this.listeners.size > 0 &&
      this.value.mentionsEnabled &&
      this.value.access === "allowed" &&
      this.value.selected !== null;
    if (watching && !this.stopUpdates)
      this.stopUpdates = this.port.watchUpdates?.(() => {
        void this.refresh();
      });
    else if (!watching && this.stopUpdates) {
      this.stopUpdates();
      this.stopUpdates = undefined;
    }
    const reply = this.latestSuggestionReply();
    const key =
      this.listeners.size && reply
        ? `${this.value.selected}:${reply.threadId}:${reply.runId}`
        : null;
    if (key === this.suggestionSource) return;
    const epoch = ++this.suggestionEpoch;
    this.stopSuggestion?.();
    this.stopSuggestion = undefined;
    this.suggestionSource = key;
    this.value = { ...this.value, suggestion: null };
    if (key && reply?.threadId)
      this.stopSuggestion = this.port.watchSuggestion?.(
        ThreadId.make(reply.threadId),
        (suggestion) => {
          if (epoch !== this.suggestionEpoch || key !== this.suggestionSource) return;
          this.patch({ suggestion: suggestion?.runId === reply.runId ? suggestion : null });
        },
      );
  }
  offeredSuggestion() {
    const { suggestion, text, parentId, busy } = this.value;
    const reply = this.latestSuggestionReply();
    if (
      !reply ||
      busy ||
      parentId ||
      text.length !== 0 ||
      !suggestion ||
      !suggestion.text.trim() ||
      this.dismissedSuggestions.has(suggestion.runId)
    )
      return null;
    const token = `@${reply.profileName}`;
    const value = suggestion.text.startsWith(token + " ")
      ? suggestion.text
      : `${token} ${suggestion.text}`;
    return value.length <= 16000 ? value : null;
  }
  acceptSuggestion() {
    const suggestion = this.offeredSuggestion();
    if (suggestion === null) return false;
    const reply = this.latestSuggestionReply();
    if (!reply) return false;
    const token = `@${reply.profileName}`;
    const text = suggestion.startsWith(token + " ") ? suggestion : `${token} ${suggestion}`;
    this.patch({
      text,
      mentions: [
        { profileId: reply.profileId, name: reply.profileName, start: 0, end: token.length },
      ],
      caret: text.length,
    });
    return true;
  }
  composerKey(event: RoomComposerKey) {
    if (!roomComposerKeyAllowed(event)) return false;
    const candidates = this.mentionCandidates();
    if (event.key === "Escape") {
      if (candidates.length) {
        this.patch({ mentionMenuClosed: true });
        return true;
      }
      if (this.offeredSuggestion() && this.value.suggestion) {
        this.dismissedSuggestions.add(this.value.suggestion.runId);
        this.patch({});
        return true;
      }
    }
    if (candidates.length) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        this.patch({
          mentionIndex:
            (this.value.mentionIndex + (event.key === "ArrowDown" ? 1 : candidates.length - 1)) %
            candidates.length,
        });
        return true;
      }
      if (event.key === "Tab" || event.key === "Enter") {
        this.selectMention(candidates[this.value.mentionIndex % candidates.length]!.id);
        return true;
      }
    }
    return event.key === "Tab" ? this.acceptSuggestion() : false;
  }
  setParent(parentId: string | null) {
    if (!this.value.busy) this.patch({ parentId });
  }
  open(selected: string | null) {
    if (this.value.busy) return;
    this.latestHistory = true;
    this.postAttempt = null;
    this.patch({
      selected,
      agentSetupGeneration: this.value.agentSetupGeneration + 1,
      agentSetup: "closed",
      agentHost: null,
      savedAgent: null,
      liveCode: null,
      mentions: [],
      caret: 0,
      text: "",
      parentId: null,
      messageAfter: 0,
      detail: { _tag: "Initial" },
      history: { _tag: "Initial" },
    });
    void this.refresh();
  }
  page(after: string | null) {
    this.patch({ after });
    void this.refresh();
  }
  messages(messageAfter: number) {
    this.latestHistory = false;
    this.patch({ messageAfter });
    void this.refresh();
  }
  async refresh() {
    if (this.value.access !== "allowed") return;
    const epoch = this.epoch,
      load = ++this.load,
      { selected, after, messageAfter } = this.value,
      latest = this.latestHistory;
    const settle = async <A>(f: () => Promise<A>): Promise<Answer<A>> => {
      try {
        return { _tag: "Success", value: await f() };
      } catch {
        return { _tag: "Failure" };
      }
    };
    const [rooms, profiles, detail, history] = await Promise.all([
      settle(() => this.port.list(after)),
      settle(() => this.port.profiles()),
      selected
        ? settle(() => this.port.get(selected))
        : Promise.resolve({ _tag: "Initial" } as const),
      selected
        ? settle(() => this.port.history(selected, messageAfter, latest))
        : Promise.resolve({ _tag: "Initial" } as const),
    ]);
    if (epoch !== this.epoch || load !== this.load) return;
    this.patch({
      rooms,
      profiles,
      detail,
      history,
      ...(latest && history._tag === "Success"
        ? { messageAfter: Math.max(0, (history.value.messages[0]?.sequence ?? 1) - 1) }
        : {}),
    });
  }
  private async mutate<A>(action: () => Promise<A>, accept: (value: A) => void) {
    if (this.value.busy || this.value.access !== "allowed") return;
    const epoch = this.epoch;
    this.patch({ busy: true, error: false });
    try {
      const result = await action();
      if (epoch !== this.epoch) return;
      accept(result);
      void this.refresh();
    } catch {
      if (epoch === this.epoch) this.patch({ error: true });
    } finally {
      if (epoch === this.epoch) this.patch({ busy: false });
    }
  }
  create() {
    const title = this.value.title;
    const members = [...this.value.createMemberIds];
    const epoch = this.epoch;
    this.createAttempt = roomRequest(this.createAttempt, [title.trim()], this.newId);
    const id = this.createAttempt.id;
    return this.mutate(
      async () => {
        const room = this.createdRoom ?? (await this.port.create(roomCreateInput(id, title)));
        if (epoch !== this.epoch) throw new Error("Room access changed");
        this.createdRoom = room;
        this.patch({ createPending: true });
        for (const member of members) {
          if (epoch !== this.epoch) throw new Error("Room access changed");
          await this.port.member(room.id, member, true);
        }
        return room;
      },
      (room) => {
        this.latestHistory = true;
        this.createdRoom = null;
        this.createAttempt = null;
        this.postAttempt = null;
        this.patch({
          title: "",
          createMemberIds: [],
          createPending: false,
          selected: room.id,
          detail: { _tag: "Initial" },
          history: { _tag: "Initial" },
          text: "",
          mentions: [],
          caret: 0,
          parentId: null,
          messageAfter: 0,
          generation: this.value.generation + 1,
        });
      },
    );
  }
  post() {
    const { selected, text, parentId, mentions } = this.value;
    const mentionProfileIds = this.value.mentionsEnabled
      ? roomRecipients(text, mentions, this.mentionShortcuts())
      : [];
    if (!selected) return Promise.resolve();
    this.postAttempt = roomRequest(
      this.postAttempt,
      [selected, text.trim(), parentId, mentionProfileIds],
      this.newId,
    );
    const id = this.postAttempt.id;
    return this.mutate(
      () => this.port.post(roomPostInput(id, selected, text, parentId, mentionProfileIds)),
      (message) => {
        this.postAttempt = null;
        this.latestHistory = true;
        const previousHistory =
          this.value.history._tag === "Success" ? this.value.history.value : undefined;
        const previous = previousHistory?.messages ?? [];
        const combined = [...previous.filter((item) => item.id !== message.id), message];
        const messages = combined.slice(-50);
        const hasPrevious =
          (previousHistory?.hasPrevious ?? this.value.messageAfter > 0) || combined.length > 50;
        this.patch({
          text: "",
          mentions: [],
          caret: 0,
          parentId: null,
          history: {
            _tag: "Success",
            value: { messages, next: message.sequence, hasMore: false, hasPrevious },
          },
          messageAfter: Math.max(0, (messages[0]?.sequence ?? 1) - 1),
          generation: this.value.generation + 1,
        });
      },
    );
  }
  archive() {
    const { detail, selected } = this.value;
    if (!selected || detail._tag !== "Success") return Promise.resolve();
    return this.mutate(
      () => this.port.archive(selected, detail.value.room.archivedAt === null),
      (room) => this.patch({ detail: { _tag: "Success", value: { ...detail.value, room } } }),
    );
  }
  /** Picks the project that threads for this room's tasks open in. */
  setTaskProject(projectId: ProjectId | null) {
    const { detail, selected } = this.value;
    const taskProject = this.port.taskProject;
    if (!selected || !taskProject || detail._tag !== "Success") return Promise.resolve();
    return this.mutate(
      () => taskProject(selected, projectId),
      (room) => this.patch({ detail: { _tag: "Success", value: { ...detail.value, room } } }),
    );
  }
  /** How many times in a row agents may ask each other in this room. 0 turns it off. */
  setAgentHandoffs(limit: number) {
    return this.inSelectedRoom((roomId) => this.port.agentHandoffs?.(roomId, limit));
  }
  /** Lets agents go on after they reached the limit. */
  resumeHandoff(messageId: string) {
    return this.inSelectedRoom((roomId) => this.port.resumeHandoff?.(roomId, messageId));
  }
  /** Ends all work that agents asked of each other for the same message from a person. */
  stopHandoffs(messageId: string) {
    return this.inSelectedRoom((roomId) => this.port.stopHandoffs?.(roomId, messageId));
  }
  private inSelectedRoom(action: (roomId: string) => Promise<unknown> | undefined) {
    const { selected } = this.value;
    if (!selected) return Promise.resolve();
    return this.mutate(
      async () => action(selected),
      () => {},
    );
  }
  setupAgent(agentSetup: RoomView["agentSetup"], agentHost: EnvironmentId | null = null) {
    if (this.value.busy || this.value.access !== "allowed") return;
    this.patch({
      agentSetup,
      agentHost,
      agentSetupGeneration: this.value.agentSetupGeneration + 1,
      savedAgent: null,
      liveCode: null,
      invite: null,
      error: false,
    });
  }
  /** Gets an invite that brings agents to this room by themselves. */
  inviteAgents() {
    const { selected } = this.value;
    const inviteLive = this.port.inviteLive;
    if (!selected || !inviteLive) return Promise.resolve();
    return this.mutate(
      () => inviteLive(selected),
      (invite) => this.patch({ agentSetup: "invite", savedAgent: null, liveCode: null, invite }),
    );
  }
  /** Makes the invite on screen useless to anyone who still has it. */
  endInvite() {
    const { invite } = this.value;
    const endLiveInvite = this.port.endLiveInvite;
    if (!invite || !endLiveInvite) return Promise.resolve();
    return this.mutate(
      () => endLiveInvite(invite.id),
      () => this.patch({ agentSetup: "closed", invite: null }),
    );
  }
  /** Adds an agent that is already running to this room and shows the code that connects it. */
  connectLive(name: string) {
    const { selected } = this.value;
    const createLive = this.port.createLive;
    if (!selected || !createLive || !name.trim()) return Promise.resolve();
    this.liveAttempt = roomRequest(this.liveAttempt, [selected, name.trim()], this.newId);
    const { id } = this.liveAttempt;
    return this.mutate(
      async () => {
        const liveCode = await createLive({ id, name: name.trim() });
        return { liveCode, detail: await this.port.member(selected, id, true) };
      },
      ({ liveCode, detail }) => {
        this.liveAttempt = null;
        this.patch({ liveCode, detail: { _tag: "Success", value: detail } });
      },
    );
  }
  renewLiveCode(profileId: string) {
    const renew = this.port.renewLiveCode;
    if (!renew) return Promise.resolve();
    return this.mutate(
      () => renew(profileId),
      (liveCode) => this.patch({ agentSetup: "live", savedAgent: null, liveCode }),
    );
  }
  disconnectLive(profileId: string) {
    const disconnect = this.port.disconnectLive;
    if (!disconnect) return Promise.resolve();
    return this.mutate(
      () => disconnect(profileId),
      () => {
        if (this.value.liveCode?.profileId === profileId) this.setupAgent("closed");
      },
    );
  }
  availableAgents() {
    const { profiles, detail } = this.value;
    if (profiles._tag !== "Success" || detail._tag !== "Success") return [];
    return profiles.value.filter(
      (profile) => profile.archivedAt === null && !detail.value.memberIds.includes(profile.id),
    );
  }
  connectedAgentHost(
    host: EnvironmentId,
    roomId: string,
    authorityGeneration: number,
    setupGeneration: number,
  ) {
    if (
      roomId !== this.value.selected ||
      authorityGeneration !== this.value.authorityGeneration ||
      setupGeneration !== this.value.agentSetupGeneration
    )
      return;
    this.setupAgent("create", host);
  }
  async addAgent(
    profile: AgentProfile,
    roomId: string,
    authorityGeneration: number,
    setupGeneration: number,
  ) {
    if (
      roomId !== this.value.selected ||
      authorityGeneration !== this.value.authorityGeneration ||
      setupGeneration !== this.value.agentSetupGeneration ||
      this.value.access !== "allowed"
    )
      return;
    this.patch({ savedAgent: profile });
    if (this.value.busy || !this.canChangeMember(profile)) return;
    await this.mutate(
      () => this.port.member(roomId, profile.id, true),
      (detail) =>
        this.patch({
          detail: { _tag: "Success", value: detail },
          agentSetup: "closed",
          agentSetupGeneration: this.value.agentSetupGeneration + 1,
          savedAgent: null,
        }),
    );
  }
  canChangeMember(profile: AgentProfile) {
    const detail = this.value.detail;
    return (
      detail._tag === "Success" &&
      !this.value.busy &&
      (detail.value.memberIds.includes(profile.id) ||
        (detail.value.room.archivedAt === null && profile.archivedAt === null))
    );
  }
  member(profile: AgentProfile) {
    const { detail, selected } = this.value;
    if (!selected || detail._tag !== "Success" || !this.canChangeMember(profile))
      return Promise.resolve();
    return this.mutate(
      () => this.port.member(selected, profile.id, !detail.value.memberIds.includes(profile.id)),
      (detail) => this.patch({ detail: { _tag: "Success", value: detail } }),
    );
  }
}
