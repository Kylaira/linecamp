import { useAtomValue } from "@effect/atom-react";
import type { RoomController } from "@linecamp/client-runtime/room-controller";
import { roomTaskStatusLabel } from "@linecamp/client-runtime/rooms";
import { type EnvironmentId, type ProjectId, ThreadId } from "@linecamp/contracts/baseSchemas";
import type { Room, RoomTask } from "@linecamp/contracts/room";
import { Link } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import {
  ChevronRightIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotIcon,
  CircleSlashIcon,
  CircleXIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../../lib/utils";
import { useProjects } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { useLiveAgent } from "./LiveAgentLine";

/** Opens an agent's thread, also when it runs on a linked machine. */
export function RoomThreadLink({
  environmentId,
  linkedEnvironmentId,
  threadId,
  className,
  children,
}: {
  readonly environmentId: EnvironmentId;
  readonly linkedEnvironmentId?: string | null | undefined;
  readonly threadId: string;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return linkedEnvironmentId ? (
    <Link
      to="/linked/$viaEnvironmentId/$linkedEnvironmentId/$linkedThreadId"
      params={{
        viaEnvironmentId: environmentId,
        linkedEnvironmentId,
        linkedThreadId: ThreadId.make(threadId),
      }}
      className={className}
    >
      {children}
    </Link>
  ) : (
    <Link
      to="/$environmentId/$threadId"
      params={{ environmentId, threadId: ThreadId.make(threadId) }}
      className={className}
    >
      {children}
    </Link>
  );
}

const STATUS_ICONS = {
  queued: { Icon: CircleDashedIcon, className: "text-muted-foreground" },
  working: { Icon: CircleDotIcon, className: "text-primary" },
  done: { Icon: CircleCheckIcon, className: "text-success" },
  failed: { Icon: CircleXIcon, className: "text-destructive" },
  cancelled: { Icon: CircleSlashIcon, className: "text-muted-foreground" },
} as const;

/** Work an agent took on from a message, with the way to its thread. */
export function RoomTaskCard({
  environmentId,
  agentName,
  liveProfileId,
  task,
}: {
  readonly environmentId: EnvironmentId;
  readonly agentName: string;
  readonly liveProfileId?: string;
  readonly task: RoomTask;
}) {
  const gt = useGT();
  const m = useMessages();
  const unfinished = task.status === "queued" || task.status === "working";
  const offline = useLiveAgent(environmentId, liveProfileId)?.status === "offline" && unfinished;
  const { Icon, className } = offline ? STATUS_ICONS.queued : STATUS_ICONS[task.status];
  const status = offline ? gt`Offline` : roomTaskStatusLabel(task.status, m);
  const box = "flex w-full min-w-0 items-center gap-3 rounded-lg border bg-card px-3 py-2 text-sm";
  const content = (
    <>
      <Icon className={cn("size-4 shrink-0", className)} aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium text-foreground">{task.title}</span>
        <span className="block truncate text-xs text-muted-foreground">
          {agentName} · {status}
        </span>
      </span>
    </>
  );
  if (task.threadId === null) return <div className={box}>{content}</div>;
  return (
    <RoomThreadLink
      environmentId={environmentId}
      linkedEnvironmentId={task.environmentId}
      threadId={task.threadId}
      className={cn(
        box,
        "hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
      )}
    >
      {content}
      <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
        {gt`Open thread`}
        <ChevronRightIcon className="size-3.5" aria-hidden />
      </span>
    </RoomThreadLink>
  );
}

const NO_PROJECT = "none";

export function RoomTaskProject({
  controller,
  environmentId,
  room,
}: {
  readonly controller: RoomController;
  readonly environmentId: EnvironmentId;
  readonly room: Room;
}) {
  const gt = useGT();
  const supported =
    useAtomValue(serverEnvironment.configValueAtom(environmentId))?.environment.capabilities
      .roomTasks === true;
  const permitted = useAtomValue(
    serverEnvironment.roomsSetTaskProject.permissionAtom(environmentId),
  );
  const projects = useProjects().filter(
    (project) =>
      project.environmentId === environmentId &&
      project.archivedAt == null &&
      project.isScratch !== true,
  );
  if (!supported) return null;
  const selected = projects.find((project) => project.id === room.taskProjectId);
  return (
    <div className="space-y-1.5">
      <label className="flex max-w-sm flex-col gap-1.5">
        {gt`Open task threads in`}
        <Select
          value={selected?.id ?? NO_PROJECT}
          disabled={!permitted || room.archivedAt !== null}
          onValueChange={(value) =>
            void controller.setTaskProject(value === NO_PROJECT ? null : (value as ProjectId))
          }
        >
          <SelectTrigger>
            <SelectValue>{selected?.title ?? gt`No project`}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value={NO_PROJECT} label={gt`No project`}>
              {gt`No project`}
            </SelectItem>
            {projects.map((project) => (
              <SelectItem key={project.id} value={project.id} label={project.title}>
                {project.title}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </label>
      <p className="text-muted-foreground">
        {gt`Give an agent work and it opens a thread here. An agent you connected keeps working in its own folder.`}
      </p>
    </div>
  );
}
