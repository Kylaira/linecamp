import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import { msg, useMessages } from "gt-react";
import { useContext, useId, useSyncExternalStore } from "react";
import { serverEnvironment } from "../../state/server";
import { randomUUID } from "../../lib/utils";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
  DialogFooter,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";

export function CreateRoomDialog({
  environmentId,
  onClose,
  onCreated,
}: {
  readonly environmentId: EnvironmentId;
  readonly onClose: () => void;
  readonly onCreated: (roomId: string) => void;
}) {
  const m = useMessages();
  const titleId = useId();
  const registry = useContext(RegistryContext);
  const controller = serverEnvironment.roomController(registry, environmentId, randomUUID);
  const { title, busy, error, profiles, access, createMemberIds, createPending } =
    useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const permitted = useAtomValue(serverEnvironment.roomsCreate.permissionAtom(environmentId));
  const canChangeMember = useAtomValue(
    serverEnvironment.roomsSetMember.permissionAtom(environmentId),
  );
  const disabled = busy || access !== "allowed" || !permitted;
  const submit = async () => {
    if (disabled || !title.trim() || (createMemberIds.length > 0 && !canChangeMember)) return;
    const authority = controller.getSnapshot().authorityGeneration;
    await controller.create();
    const result = controller.getSnapshot();
    if (
      result.authorityGeneration === authority &&
      result.access === "allowed" &&
      !result.error &&
      result.selected &&
      !result.title
    )
      onCreated(result.selected);
  };
  const cancel = () => {
    if (busy) return;
    controller.cancelCreate();
    onClose();
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) cancel();
      }}
    >
      <DialogPopup showCloseButton={!busy}>
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>{m(msg("Create room"))}</DialogTitle>
            <DialogDescription>
              {m(msg("Choose a name and the agents to join your room."))}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            {access !== "allowed" ? (
              <p>
                {access === "checking"
                  ? m(msg("Checking workspace access…"))
                  : m(
                      msg(
                        "This device needs workspace access. Ask an owner to grant Controller or Viewer access.",
                      ),
                    )}
              </p>
            ) : (
              <>
                <div className="space-y-2">
                  <Label htmlFor={titleId}>{m(msg("Room title"))}</Label>
                  <Input
                    id={titleId}
                    value={title}
                    maxLength={200}
                    disabled={disabled || createPending}
                    onChange={(event) => controller.setTitle(event.target.value)}
                  />
                </div>
                <fieldset
                  disabled={disabled || !canChangeMember || createPending}
                  className="space-y-2"
                >
                  <legend className="mb-2 text-sm font-medium">{m(msg("Agents"))}</legend>
                  {profiles._tag === "Success" ? (
                    <div className="max-h-64 space-y-1 overflow-y-auto">
                      {profiles.value
                        .filter((profile) => profile.archivedAt === null)
                        .map((profile) => (
                          <label
                            key={profile.id}
                            className="flex cursor-pointer items-center gap-3 rounded-lg border border-border px-3 py-3 text-sm has-[:checked]:bg-accent"
                          >
                            <Checkbox
                              checked={createMemberIds.includes(profile.id)}
                              disabled={disabled || !canChangeMember || createPending}
                              onCheckedChange={() => controller.toggleCreateMember(profile.id)}
                            />
                            <span className="min-w-0 truncate">{profile.name}</span>
                          </label>
                        ))}
                      {profiles.value.every((profile) => profile.archivedAt !== null) ? (
                        <p className="text-sm text-muted-foreground">
                          {m(msg("No agents yet. Add agents after creating the room."))}
                        </p>
                      ) : null}
                    </div>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      {profiles._tag === "Failure"
                        ? m(msg("Agents unavailable. Refresh to retry."))
                        : m(msg("Loading…"))}
                    </p>
                  )}
                </fieldset>
              </>
            )}
            {error ? (
              <p role="alert" className="text-sm text-destructive">
                {m(msg("Room request failed. Refresh and retry."))}
              </p>
            ) : null}
            {createPending && !busy ? (
              <p className="text-sm text-muted-foreground">
                {m(msg("The room is saved. Retry to finish adding its agents."))}
              </p>
            ) : null}
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={busy} onClick={cancel}>
              {m(msg("Cancel"))}
            </Button>
            {error || profiles._tag === "Failure" || access !== "allowed" ? (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  serverEnvironment.refreshRoomAccess(registry, environmentId);
                  void controller.refresh();
                }}
              >
                {m(msg("Refresh"))}
              </Button>
            ) : null}
            <Button
              type="submit"
              disabled={
                disabled || !title.trim() || (createMemberIds.length > 0 && !canChangeMember)
              }
            >
              {createPending ? m(msg("Retry")) : m(msg("Create room"))}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
