import { expect, it } from "@effect/vitest";
import {
  AgentAssignmentReceipt,
  type AgentAssignmentRequest,
} from "@linecamp/contracts/agentAssignment";
import { AuthSessionId } from "@linecamp/contracts/baseSchemas";
import type { RoomHistory, RoomMessage } from "@linecamp/contracts/room";
import * as Schema from "effect/Schema";
import { AssignmentController } from "./assignmentController.ts";
import { RoomController, type RoomPort } from "./roomController.ts";

const room = { id: "room", title: "Room", archivedAt: null, createdAt: "2026-01-01" };
const roomPort: RoomPort = {
  list: async () => ({ rooms: [room], next: null }),
  get: async () => ({ room, memberIds: [] }),
  history: async () => ({ messages: [], next: 0, hasMore: false }),
  profiles: async () => [],
  create: async () => room,
  post: async (input) => ({
    ...input,
    sequence: 1,
    authorPrincipalId: "owner",
    createdAt: "2026-01-01",
  }),
  archive: async () => room,
  member: async () => ({ room, memberIds: [] }),
};
const authority = { sessionId: AuthSessionId.make("owner-session"), bindingRevision: "1" };
const receipt = Schema.decodeSync(AgentAssignmentReceipt)({
  id: "stable",
  profile: {
    id: "builder",
    revision: 1,
    name: "Builder",
    purpose: "Build",
    environmentId: "host",
    modelSelection: { instanceId: "fixture", model: "fixture" },
    runtimeModeCeiling: "full-access",
    concurrency: 1,
    archivedAt: null,
    createdAt: "now",
    updatedAt: "now",
  },
  roomId: null,
  task: {
    projectId: "project",
    outcome: "Build",
    acceptanceCriteria: ["Check passes"],
    model: { instanceId: "fixture", model: "fixture" },
    runtimeMode: "full-access",
    verifier: { command: "fixture", args: [], timeoutMs: 1000, artifactPaths: ["result"] },
  },
  workflowRunId: "run",
  acceptedAt: "now",
});
const request: AgentAssignmentRequest = {
  id: "discarded",
  profileId: "builder",
  task: receipt.task,
};
it("keeps uncertain acceptance identity through checking/remount and clears it on actual owner loss", async () => {
  const owner = new RoomController(roomPort, () => "room-id");
  owner.authorize(authority);
  const ids: string[] = [];
  let ordinal = 0;
  let fails = true;
  const controller = new AssignmentController(
    {
      list: async () => ({ assignments: [receipt], statuses: { run: "running" }, next: null }),
      accept: async (input) => {
        ids.push(input.id);
        if (fails) throw new Error("response lost");
        return { ...receipt, id: input.id };
      },
    },
    () => `id-${++ordinal}`,
    owner,
  );
  const stop = controller.subscribe(() => {});
  expect((await controller.submit(request))._tag).toBe("Failure");
  await controller.refresh();
  owner.open(room.id);
  owner.setText("Ordinary message");
  await owner.post();
  owner.setTitle("Another room");
  await owner.create();
  expect(controller.getSnapshot().assignments).toEqual([receipt]);
  expect(controller.getSnapshot().statuses).toEqual({ run: "running" });
  stop();
  owner.checking();
  owner.authorize(authority);
  fails = false;
  expect((await controller.submit({ ...request, id: "fresh-mount" }))._tag).toBe("Success");
  expect(ids).toEqual(["id-1", "id-1"]);
  fails = true;
  await controller.submit(request);
  owner.clear();
  owner.authorize({ ...authority, bindingRevision: "2" });
  fails = false;
  await controller.submit(request);
  expect(ids.slice(-2)).toEqual(["id-2", "id-3"]);
  controller.dispose();
  owner.clear();
  expect(controller.getSnapshot().access).toBe("denied");
});
it("fences late history and acceptance responses after owner revocation", async () => {
  const owner = new RoomController(roomPort, () => "room-id");
  owner.authorize(authority);
  const read = Promise.withResolvers<{
    assignments: (typeof receipt)[];
    statuses: {};
    next: null;
  }>();
  const write = Promise.withResolvers<typeof receipt>();
  const controller = new AssignmentController(
    { list: () => read.promise, accept: () => write.promise },
    () => "stable",
    owner,
  );
  const loading = controller.refresh();
  const accepting = controller.submit(request);
  owner.clear();
  read.resolve({ assignments: [receipt], statuses: {}, next: null });
  write.resolve(receipt);
  await loading;
  expect((await accepting)._tag).toBe("Failure");
  expect(controller.getSnapshot()).toMatchObject({
    access: "denied",
    assignments: [],
    statuses: {},
    profiles: [],
  });
  controller.dispose();
});

it("retries room member setup without creating a second room or discarding the selected agents", async () => {
  let creates = 0;
  let fails = true;
  const joined: string[] = [];
  const controller = new RoomController(
    {
      ...roomPort,
      profiles: async () => [receipt.profile],
      create: async () => {
        creates++;
        return room;
      },
      member: async (roomId, profileId, present) => {
        expect(roomId).toBe(room.id);
        expect(present).toBe(true);
        if (fails) throw new Error("Member setup unavailable");
        joined.push(profileId);
        return { room, memberIds: joined };
      },
    },
    () => "created-room",
  );
  controller.authorize(authority);
  await controller.refresh();
  controller.setTitle("Review");
  controller.toggleCreateMember(receipt.profile.id);
  await controller.create();
  expect(controller.getSnapshot()).toMatchObject({
    error: true,
    createPending: true,
    selected: null,
    title: "Review",
    createMemberIds: [receipt.profile.id],
  });
  controller.setTitle("Changed");
  controller.toggleCreateMember(receipt.profile.id);
  fails = false;
  await controller.create();
  expect(creates).toBe(1);
  expect(joined).toEqual([receipt.profile.id]);
  expect(controller.getSnapshot()).toMatchObject({
    error: false,
    createPending: false,
    selected: room.id,
    createMemberIds: [],
  });
});

it("opens recent room history, keeps context after posting, and still pages older messages", async () => {
  const messages: RoomMessage[] = Array.from({ length: 60 }, (_, index) => ({
    id: `message-${index + 1}`,
    roomId: room.id,
    sequence: index + 1,
    authorPrincipalId: "owner",
    text: `Message ${index + 1}`,
    parentId: null,
    createdAt: "2026-01-01",
  }));
  const pending = Promise.withResolvers<RoomHistory>();
  let holdHistory = false;
  const controller = new RoomController(
    {
      ...roomPort,
      history: async (_roomId, after, latest) => {
        if (holdHistory) return pending.promise;
        const page = latest
          ? messages.slice(-50)
          : messages.filter((message) => message.sequence > after).slice(0, 50);
        return {
          messages: page,
          next: page.at(-1)?.sequence ?? after,
          hasMore: !latest && page.at(-1)?.sequence !== messages.at(-1)?.sequence,
        };
      },
      post: async (input) => {
        const message = {
          ...input,
          sequence: 61,
          authorPrincipalId: "owner",
          createdAt: "2026-01-01",
        };
        messages.push(message);
        holdHistory = true;
        return message;
      },
    },
    () => "posted",
  );
  controller.authorize(authority);
  controller.open(room.id);
  await controller.refresh();
  expect(controller.getSnapshot()).toMatchObject({
    messageAfter: 10,
    history: { _tag: "Success", value: { messages: messages.slice(-50), hasMore: false } },
  });
  controller.setText("Next message");
  await controller.post();
  expect(controller.getSnapshot()).toMatchObject({
    messageAfter: 11,
    history: { _tag: "Success", value: { messages: messages.slice(-50), hasMore: false } },
  });
  pending.resolve({ messages: messages.slice(-50), next: 61, hasMore: false });
  await controller.refresh();
  holdHistory = false;
  controller.messages(0);
  await controller.refresh();
  expect(controller.getSnapshot()).toMatchObject({
    messageAfter: 0,
    history: { _tag: "Success", value: { messages: messages.slice(0, 50), hasMore: true } },
  });
  controller.open(room.id);
  await controller.refresh();
  expect(controller.getSnapshot()).toMatchObject({
    messageAfter: 11,
    history: { _tag: "Success", value: { messages: messages.slice(-50), hasMore: false } },
  });
});
