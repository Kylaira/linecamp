import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { Link, useLocation } from "@tanstack/react-router";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import { HashIcon, MessagesSquareIcon, PlusIcon } from "lucide-react";
import { msg, useMessages } from "gt-react";
import { useContext, useSyncExternalStore } from "react";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { randomUUID } from "../../lib/utils";
import { Button } from "../ui/button";
import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubItem,
  SidebarMenuSubButton,
  useSidebarMobile,
} from "../ui/sidebar";

export function SidebarRoomsLink() {
  const m = useMessages();
  const location = useLocation();
  const { environments } = useEnvironments();
  const primary = usePrimaryEnvironmentId();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const supported = environments.filter(
    (environment) => environment.serverConfig?.environment.capabilities.rooms === true,
  );
  const activeEnv = typeof location.search.env === "string" ? location.search.env : null;
  const target =
    supported.find((environment) => environment.environmentId === activeEnv) ??
    supported.find((environment) => environment.environmentId === primary) ??
    supported[0];
  const close = () => {
    if (isMobile) setOpenMobile(false);
  };
  return (
    <SidebarGroup>
      <SidebarMenu>
        <SidebarMenuItem>
          <div className="flex items-center gap-1">
            <div className="min-w-0 flex-1">
              <SidebarMenuButton
                isActive={location.pathname === "/rooms" && !location.search.room}
                render={<Link to="/rooms" search={target ? { env: target.environmentId } : {}} />}
                onClick={close}
              >
                <MessagesSquareIcon />
                <span>{m(msg("Rooms"))}</span>
              </SidebarMenuButton>
            </div>
            {target ? (
              <CreateRoomLink
                environmentId={target.environmentId}
                roomId={
                  location.pathname === "/rooms" &&
                  activeEnv === target.environmentId &&
                  typeof location.search.room === "string"
                    ? location.search.room
                    : undefined
                }
                onClick={close}
              />
            ) : null}
          </div>
          <div className="max-h-56 overflow-y-auto">
            {supported.map((environment) => (
              <EnvironmentRooms
                key={environment.environmentId}
                environmentId={environment.environmentId}
                label={supported.length > 1 ? environment.label : null}
                onNavigate={close}
              />
            ))}
          </div>
        </SidebarMenuItem>
      </SidebarMenu>
    </SidebarGroup>
  );
}
function CreateRoomLink({
  environmentId,
  roomId,
  onClick,
}: {
  readonly environmentId: EnvironmentId;
  readonly roomId: string | undefined;
  readonly onClick: () => void;
}) {
  const m = useMessages();
  const permitted = useAtomValue(serverEnvironment.roomsCreate.permissionAtom(environmentId));
  return (
    <Button
      size="icon-sm"
      variant="ghost"
      disabled={!permitted}
      aria-label={m(msg("Create room"))}
      render={
        <Link
          to="/rooms"
          search={{ env: environmentId, ...(roomId ? { room: roomId } : {}), create: true }}
        />
      }
      onClick={onClick}
    >
      <PlusIcon />
    </Button>
  );
}
function EnvironmentRooms({
  environmentId,
  label,
  onNavigate,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string | null;
  readonly onNavigate: () => void;
}) {
  const m = useMessages();
  const registry = useContext(RegistryContext);
  const controller = serverEnvironment.roomController(registry, environmentId, randomUUID);
  const { rooms, detail, selected, access, after, busy } = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
  );
  const location = useLocation();
  const listedRooms = rooms._tag === "Success" ? rooms.value.rooms : [];
  const visibleRooms =
    detail._tag === "Success" &&
    detail.value.room.id === selected &&
    !listedRooms.some((room) => room.id === selected)
      ? [detail.value.room, ...listedRooms]
      : listedRooms;
  return (
    <SidebarMenuSub>
      {label ? (
        <SidebarMenuSubItem>
          <SidebarMenuSubButton
            render={<Link to="/rooms" search={{ env: environmentId }} />}
            onClick={onNavigate}
          >
            {label}
          </SidebarMenuSubButton>
        </SidebarMenuSubItem>
      ) : null}
      {access === "allowed" && rooms._tag === "Success" ? (
        <>
          {visibleRooms.map((room) => (
            <SidebarMenuSubItem key={room.id}>
              <SidebarMenuSubButton
                isActive={
                  location.pathname === "/rooms" &&
                  location.search.env === environmentId &&
                  location.search.room === room.id
                }
                render={<Link to="/rooms" search={{ env: environmentId, room: room.id }} />}
                onClick={onNavigate}
              >
                <HashIcon />
                <span>
                  {room.title}
                  {room.archivedAt ? ` · ${m(msg("Archived"))}` : ""}
                </span>
              </SidebarMenuSubButton>
            </SidebarMenuSubItem>
          ))}
          {visibleRooms.length === 0 ? (
            <SidebarMenuSubItem>
              <span className="block px-2 py-1 text-xs text-muted-foreground">
                {m(msg("No rooms yet."))}
              </span>
            </SidebarMenuSubItem>
          ) : null}
          {after ? (
            <SidebarMenuSubItem>
              <SidebarMenuSubButton
                render={<button type="button" disabled={busy} />}
                onClick={() => controller.page(null)}
              >
                {m(msg("First page"))}
              </SidebarMenuSubButton>
            </SidebarMenuSubItem>
          ) : null}
          {rooms.value.next ? (
            <SidebarMenuSubItem>
              <SidebarMenuSubButton
                render={<button type="button" disabled={busy} />}
                onClick={() => controller.page(rooms.value.next)}
              >
                {m(msg("Next rooms"))}
              </SidebarMenuSubButton>
            </SidebarMenuSubItem>
          ) : null}
        </>
      ) : (
        <SidebarMenuSubItem>
          <SidebarMenuSubButton
            render={<Link to="/rooms" search={{ env: environmentId }} />}
            onClick={onNavigate}
          >
            {access === "checking"
              ? m(msg("Checking workspace access…"))
              : access === "denied"
                ? m(msg("Workspace access"))
                : rooms._tag === "Failure"
                  ? m(msg("Rooms unavailable. Refresh to retry."))
                  : m(msg("Loading rooms…"))}
          </SidebarMenuSubButton>
        </SidebarMenuSubItem>
      )}
    </SidebarMenuSub>
  );
}
