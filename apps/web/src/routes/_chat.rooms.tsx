import { createFileRoute, Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { SidebarInset } from "../components/ui/sidebar";
import { Button } from "../components/ui/button";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { RoomsPanel } from "../components/workflows/RoomsPanel";
import { CreateRoomDialog } from "../components/workflows/CreateRoomDialog";
import { useEnvironments, usePrimaryEnvironmentId } from "../state/environments";
import { isElectron } from "../env";

function RoomsPage() {
  const gt = useGT();
  const { environments, isReady } = useEnvironments();
  const primary = usePrimaryEnvironmentId();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const environment = search.env
    ? environments.find((item) => item.environmentId === search.env)
    : (environments.find(
        (item) =>
          item.environmentId === primary && item.serverConfig?.environment.capabilities.rooms,
      ) ?? environments.find((item) => item.serverConfig?.environment.capabilities.rooms));
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden">
      {!search.room || environment?.serverConfig?.environment.capabilities.rooms !== true ? (
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <h1 className="text-sm font-medium">{gt`Rooms`}</h1>
          {environment && environments.length > 1 ? (
            <span className="truncate text-xs text-muted-foreground">{environment.label}</span>
          ) : null}
        </WorkspacePageHeader>
      ) : null}
      <div className="flex min-h-0 flex-1 flex-col">
        {!isReady ? (
          <p className="p-6">{gt`Loading…`}</p>
        ) : !environment ? (
          <div className="space-y-3 p-6">
            <p>{gt`Select a connected environment.`}</p>
            {environments.map((item) => (
              <Button
                key={item.environmentId}
                variant="outline"
                render={<Link to="/rooms" search={{ env: item.environmentId }} />}
              >
                {item.label}
              </Button>
            ))}
          </div>
        ) : environment.serverConfig?.environment.capabilities.rooms !== true ? (
          <p className="p-6">{gt`Rooms unavailable. Refresh to retry.`}</p>
        ) : (
          <>
            <RoomsPanel
              key={environment.environmentId}
              environmentId={environment.environmentId}
              roomId={search.room ?? null}
              creationOpen={search.create === true}
              offerOwnerSetup
              onCreate={() =>
                void navigate({
                  search: { ...search, env: environment.environmentId, create: true },
                })
              }
              onClose={() => void navigate({ search: { env: environment.environmentId } })}
            />
            {search.create ? (
              <CreateRoomDialog
                key={environment.environmentId}
                environmentId={environment.environmentId}
                onClose={() =>
                  void navigate({
                    search: {
                      env: environment.environmentId,
                      ...(search.room ? { room: search.room } : {}),
                    },
                  })
                }
                onCreated={(room) =>
                  void navigate({ search: { env: environment.environmentId, room } })
                }
              />
            ) : null}
          </>
        )}
      </div>
    </SidebarInset>
  );
}
export const Route = createFileRoute("/_chat/rooms")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { env?: string; room?: string; create?: boolean } => ({
    ...(typeof search.env === "string" && search.env ? { env: search.env } : {}),
    ...(typeof search.room === "string" && search.room ? { room: search.room } : {}),
    ...(search.create === true || search.create === "true" ? { create: true } : {}),
  }),
  component: RoomsPage,
});
