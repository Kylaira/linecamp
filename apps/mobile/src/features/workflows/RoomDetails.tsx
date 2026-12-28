import { useAtomValue } from "@effect/atom-react";
import { liveAgentPlace, liveAgentStatusLabel } from "@linecamp/client-runtime/live-agents";
import type { AgentProfile } from "@linecamp/contracts/agentProfile";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import type { Room } from "@linecamp/contracts/room";
import type { MenuAction } from "@react-native-menu/menu";
import { msg, useGT, useMessages } from "gt-react-native";
import type { ReactNode } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { Menu } from "../../components/ui/Menu";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { cn } from "../../lib/cn";
import { useProjects } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { AgentAssignmentsPanel } from "./AgentAssignmentsPanel";
import { ProfileChoice } from "./ProfileChoice";
import { RoomAgentSetup } from "./RoomAgentSetup";
import { RoomHandoffLimit } from "./RoomHandoffs";
import { useAgentThread } from "./useAgentThread";
import { useLiveAgent, useRooms } from "./useRooms";

export function RoomDetails({
  environmentId,
  roomId,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly roomId: string;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { controller, view } = useRooms(environmentId);
  const { agentSetup, busy, error, detail, liveCode, profiles } = view;
  const permitted = useAtomValue(serverEnvironment.roomsPost.permissionAtom(environmentId));
  const canChangeMember = useAtomValue(
    serverEnvironment.roomsSetMember.permissionAtom(environmentId),
  );
  if (detail._tag !== "Success") return null;
  const { room, memberIds } = detail.value;
  const failure = error ? (
    <ErrorBanner message={m(msg("Room request failed. Refresh and retry."))} />
  ) : null;
  const members =
    profiles._tag === "Success"
      ? profiles.value.filter((profile) => memberIds.includes(profile.id))
      : [];
  const connecting =
    agentSetup === "live" && liveCode
      ? members.find((profile) => profile.id === liveCode.profileId)
      : undefined;
  if (agentSetup !== "closed" && room.archivedAt === null)
    return (
      <DetailsPage
        title={
          connecting
            ? gt`Connect ${{ name: connecting.name }}`
            : agentSetup === "invite"
              ? gt`Invite an agent`
              : m(msg("Add agent"))
        }
        onBack={() =>
          controller.setupAgent(agentSetup === "choose" || connecting ? "closed" : "choose")
        }
      >
        {failure}
        <RoomAgentSetup environmentId={environmentId} roomId={roomId} />
      </DetailsPage>
    );
  return (
    <DetailsPage title={m(msg("Room details"))} onBack={onClose}>
      {failure}
      {profiles._tag === "Failure" ? (
        <ErrorBanner message={m(msg("Agents unavailable. Refresh to retry."))} />
      ) : null}
      <ListSection title={m(msg("Members"))}>
        {members.map((profile) => (
          <MemberRow key={profile.id} environmentId={environmentId} profile={profile} />
        ))}
        {room.archivedAt === null ? (
          <ListActionRow
            icon="plus"
            label={m(msg("Add agent"))}
            disabled={!canChangeMember || busy}
            onPress={() => controller.setupAgent("choose")}
          />
        ) : null}
      </ListSection>
      <TaskProject environmentId={environmentId} room={room} />
      <RoomHandoffLimit
        controller={controller}
        environmentId={environmentId}
        room={room}
        busy={busy}
      />
      <AgentAssignmentsPanel
        environmentId={environmentId}
        roomId={roomId}
        memberIds={memberIds}
        archived={room.archivedAt !== null}
      />
      <ListSection>
        <ListActionRow
          icon="archivebox"
          label={room.archivedAt ? m(msg("Reopen room")) : m(msg("Archive room"))}
          tone={room.archivedAt ? "default" : "danger"}
          disabled={busy || !permitted}
          onPress={() => void controller.archive()}
        />
      </ListSection>
    </DetailsPage>
  );
}

function DetailsPage({
  title,
  onBack,
  children,
}: {
  readonly title: string;
  readonly onBack: () => void;
  readonly children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  return (
    <>
      <AppBar title={title} guardBack onBack={onBack} />
      <ScreenContent surface="screen" avoidsKeyboard>
        <ScreenScrollView
          className="flex-1"
          automaticallyAdjustKeyboardInsets
          contentInsetAdjustmentBehavior="automatic"
          keyboardShouldPersistTaps="handled"
          contentContainerClassName="gap-6 px-5 pt-4"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
        >
          {children}
        </ScreenScrollView>
      </ScreenContent>
    </>
  );
}

function MemberRow({
  environmentId,
  profile,
}: {
  readonly environmentId: EnvironmentId;
  readonly profile: AgentProfile;
}) {
  const gt = useGT();
  const m = useMessages();
  const { controller, view } = useRooms(environmentId);
  const agent = useLiveAgent(environmentId, profile.live ? profile.id : undefined);
  const canChangeMember = useAtomValue(
    serverEnvironment.roomsSetMember.permissionAtom(environmentId),
  );
  const canConnect = useAtomValue(
    serverEnvironment.agentProfilesCreate.permissionAtom(environmentId),
  );
  const openThread = useAgentThread(environmentId, profile);
  const actions: MenuAction[] = [
    ...(openThread
      ? [{ id: "thread", title: gt`New thread`, image: "square.and.pencil" } satisfies MenuAction]
      : []),
    ...(agent && canConnect && agent.status !== "online"
      ? [{ id: "connect", title: gt`Connect`, image: "link" } satisfies MenuAction]
      : []),
    ...(agent && canConnect && (agent.status === "online" || agent.status === "offline")
      ? [{ id: "disconnect", title: gt`Disconnect`, image: "xmark" } satisfies MenuAction]
      : []),
    {
      id: "remove",
      title: m(msg("Remove member")),
      image: "trash",
      attributes: {
        destructive: true,
        disabled: !canChangeMember || !controller.canChangeMember(profile),
      },
    },
  ];
  const online = agent?.status === "online";
  return (
    <Menu
      title={profile.name}
      actions={actions}
      onPressAction={({ nativeEvent }) => {
        if (nativeEvent.event === "thread") void openThread?.();
        if (nativeEvent.event === "connect") void controller.renewLiveCode(profile.id);
        if (nativeEvent.event === "disconnect") void controller.disconnectLive(profile.id);
        if (nativeEvent.event === "remove") void controller.member(profile);
      }}
    >
      <ListRow
        leading={
          <View
            className={cn(
              "size-2.5 rounded-full",
              !profile.live || online ? "bg-adaptive-emerald-600-400" : "bg-foreground/25",
            )}
          />
        }
        label={profile.name}
        description={
          agent
            ? [liveAgentStatusLabel(agent.status, m), liveAgentPlace(agent)]
                .filter(Boolean)
                .join(" · ")
            : profile.purpose || profile.modelSelection.model
        }
        disabled={view.busy}
        onPress={() => {}}
      />
    </Menu>
  );
}

const NO_PROJECT = "none";

function TaskProject({
  environmentId,
  room,
}: {
  readonly environmentId: EnvironmentId;
  readonly room: Room;
}) {
  const gt = useGT();
  const { controller, view } = useRooms(environmentId);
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
    <ListSection
      footer={gt`Give an agent work and it opens a thread here. An agent you connected keeps working in its own folder.`}
    >
      <ProfileChoice
        icon="folder"
        label={gt`Open task threads in`}
        items={[
          { id: NO_PROJECT, title: gt`No project` },
          ...projects.map((project) => ({ id: project.id, title: project.title })),
        ]}
        value={selected?.id ?? NO_PROJECT}
        disabled={view.busy || !permitted || room.archivedAt !== null}
        onSelect={(id) =>
          void controller.setTaskProject(projects.find((project) => project.id === id)?.id ?? null)
        }
      />
    </ListSection>
  );
}
