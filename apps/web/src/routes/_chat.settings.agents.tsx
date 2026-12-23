import { createFileRoute } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { AgentsPanel } from "../components/workflows/AgentsPanel";
import {
  SettingsLoadingNotice,
  SettingsPageContainer,
} from "../components/settings/settingsLayout";
import { useSettingsScope } from "../components/settings/SettingsScopeContext";

function SettingsAgentsRoute() {
  const gt = useGT();
  const { environment, configPending } = useSettingsScope();
  return (
    <SettingsPageContainer>
      {environment ? (
        <AgentsPanel key={environment.environmentId} environmentId={environment.environmentId} />
      ) : configPending ? (
        <SettingsLoadingNotice />
      ) : (
        <p className="text-sm text-muted-foreground">{gt`Select a connected environment.`}</p>
      )}
    </SettingsPageContainer>
  );
}

export const Route = createFileRoute("/_chat/settings/agents")({ component: SettingsAgentsRoute });
