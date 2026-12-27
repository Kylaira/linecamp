import { CommandId, MessageId, ProjectId, ThreadId } from "@linecamp/contracts/baseSchemas";
import { LIVE_AGENT_INSTANCE_ID } from "@linecamp/contracts/liveAgent";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as SqlClient from "effect/sql/SqlClient";

import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as LiveAgentChanges from "./LiveAgentChanges.ts";
import * as LiveAgentTurns from "./LiveAgentTurns.ts";

/** An agent that works this long on a message is doing a task, whether or not it said so. */
const TASK_AFTER = Duration.seconds(60);
const CHECK_EVERY = Duration.seconds(15);
/** Older messages are not worth a thread that starts with yesterday's work. */
const START_WITHIN = Duration.hours(24);
const MAX_ATTEMPTS = 5;
const MAX_TITLE_LENGTH = 60;

/** Names a task after the message that asked for it. */
export function taskTitleFromMessage(text: string, agentName: string): string {
  const words = text
    .replaceAll(`@${agentName}`, " ")
    .split("\n")
    .map((line) =>
      line
        .replaceAll(/\s+/g, " ")
        .replace(/^[\s,:;.!?-]+/, "")
        .trim(),
    )
    .find((line) => line !== "");
  if (words === undefined) return "Room task";
  if (words.length <= MAX_TITLE_LENGTH) return words;
  const cut = words.slice(0, MAX_TITLE_LENGTH + 1);
  const end = cut.lastIndexOf(" ");
  return `${cut.slice(0, end > MAX_TITLE_LENGTH / 2 ? end : MAX_TITLE_LENGTH)}…`;
}

/** Opens a thread for each task a connected agent takes on in a room. */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
    const turns = yield* LiveAgentTurns.LiveAgentTurns;
    const changes = yield* LiveAgentChanges.LiveAgentChanges;
    const attempts = new Map<string, { readonly count: number; readonly retryAt: number }>();
    const ago = (duration: Duration.Duration) =>
      DateTime.now.pipe(
        Effect.map((now) => DateTime.formatIso(DateTime.subtractDuration(now, duration))),
      );

    const nameSlowWork = Effect.gen(function* () {
      const slow = yield* sql<{ id: string; text: string; agentName: string }>`
        SELECT d.id, m.text, d.profile_name AS "agentName" FROM live_agent_deliveries d
        JOIN room_messages m ON m.id = d.message_id
        WHERE d.status = 'delivered' AND d.thread_id IS NULL AND d.updated_at < ${yield* ago(TASK_AFTER)}`;
      for (const { id, text, agentName } of slow)
        yield* turns.asTask(id, taskTitleFromMessage(text, agentName));
      if (slow.length) yield* changes.notify;
    });

    const openThreads = Effect.gen(function* () {
      const tasks = yield* sql<{
        id: string;
        profileId: string;
        title: string;
        threadId: string;
        text: string;
        fromAgent: number;
        projectId: string | null;
      }>`SELECT d.id, d.profile_id AS "profileId", d.task_title AS title, d.thread_id AS "threadId", m.text,
          m.agent_reply IS NOT NULL AS "fromAgent",
          (SELECT p.project_id FROM projection_projects p WHERE p.project_id = r.task_project_id
            AND p.deleted_at IS NULL AND p.archived_at IS NULL) AS "projectId"
        FROM live_agent_deliveries d JOIN room_messages m ON m.id = d.message_id JOIN rooms r ON r.id = d.room_id
        WHERE d.thread_id IS NOT NULL AND d.run_id IS NULL AND d.status IN ('delivered','replied','failed')
          AND d.created_at > ${yield* ago(START_WITHIN)}
        ORDER BY d.created_at`;
      for (const task of tasks) {
        const now = yield* Clock.currentTimeMillis;
        const { count, retryAt } = attempts.get(task.id) ?? { count: 0, retryAt: 0 };
        if (count >= MAX_ATTEMPTS || now < retryAt) continue;
        attempts.set(task.id, {
          count: count + 1,
          retryAt: now + Duration.toMillis(CHECK_EVERY),
        });
        yield* Effect.gen(function* () {
          const projectId =
            task.projectId === null
              ? (yield* folders.ensureScratchProject).projectId
              : ProjectId.make(task.projectId);
          yield* launches.launch({
            commandId: CommandId.make(task.threadId),
            threadId: ThreadId.make(task.threadId),
            projectId,
            title: task.title,
            titleRenamed: true,
            modelSelection: { instanceId: LIVE_AGENT_INSTANCE_ID, model: task.profileId },
            runtimeMode: "approval-required",
            interactionMode: "default",
            workspaceStrategy: { type: "root" },
            initialMessage: {
              messageId: MessageId.make(task.threadId),
              text: task.text,
              attachments: [],
            },
            createdBy: task.fromAgent ? "system" : "user",
            creationSource: task.fromAgent ? "server" : "web",
          });
          // The thread's turn takes the message from here, which can be a moment later.
          attempts.set(task.id, { count: MAX_ATTEMPTS, retryAt: 0 });
        }).pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Could not open a thread for a connected agent's task", {
              threadId: task.threadId,
              cause,
            }),
          ),
        );
      }
    });

    const subscription = yield* PubSub.subscribe(changes.hub);
    yield* nameSlowWork.pipe(
      Effect.andThen(openThreads),
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not read connected agents' tasks", cause),
      ),
      Effect.andThen(PubSub.takeAll(subscription).pipe(Effect.timeoutOption(CHECK_EVERY))),
      Effect.forever,
      Effect.forkScoped,
    );
  }),
).pipe(Layer.provide(LiveAgentTurns.layer), Layer.provide(LiveAgentChanges.layer));
