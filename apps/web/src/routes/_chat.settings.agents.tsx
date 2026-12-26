import { createFileRoute } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { AgentsPanel } from "../components/workflows/AgentsPanel";
import {
  SettingsLoadingNotice,
  SettingsPageContainer,
} from "../components/settings/settingsLayout";
import { useEnvironments } from "../state/environments";
import { useSettingsScope } from "../components/settings/SettingsScopeContext";

function SettingsAgentsRoute() {
  const gt = useGT();
  const { environment, configPending } = useSettingsScope();
  const { environments } = useEnvironments();
  return (
    <SettingsPageContainer>
      {environment ? (
        <div className="space-y-4">
          <div className="space-y-1">
            <h2 className="text-lg font-semibold text-foreground" dir="auto">
              {environment.label}
            </h2>
            <p className="text-sm text-muted-foreground">
              {environments.length > 1 ? (
                <T>
                  Everything on this page is for the server <Var>{environment.label}</Var>. To set
                  up another one, pick it in the line at the top.
                </T>
              ) : (
                <T>
                  Everything on this page is for the server <Var>{environment.label}</Var>.
                </T>
              )}
            </p>
          </div>
          <AgentsPanel key={environment.environmentId} environmentId={environment.environmentId} />
        </div>
      ) : configPending ? (
        <SettingsLoadingNotice />
      ) : (
        <p className="text-sm text-muted-foreground">{gt`Select a connected environment.`}</p>
      )}
    </SettingsPageContainer>
  );
}

export const Route = createFileRoute("/_chat/settings/agents")({ component: SettingsAgentsRoute });
