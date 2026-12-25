import type { AlertSupport } from "@linecamp/client-runtime/alertSupport";
import { projectDocUrl } from "@linecamp/contracts/homepage";
import { T, useGT } from "gt-react";
import { type ReactNode, useEffect, useState } from "react";

import {
  type AlertOutcome,
  type AlertProblem,
  readAlertSupport,
  sendTestAlert,
  syncAlerts,
  turnOffAlerts,
  turnOnAlerts,
} from "../../alerts/deviceAlerts";
import { useEnvironmentConnected, usePrimaryEnvironmentId } from "../../state/environments";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const ALERTS_GUIDE_URL = projectDocUrl("user/alerts.md");

function GuideLink({ children }: { readonly children: ReactNode }) {
  return (
    <a
      href={ALERTS_GUIDE_URL}
      target="_blank"
      rel="noreferrer"
      className="underline underline-offset-2 hover:text-foreground"
    >
      {children}
    </a>
  );
}

/** Why this browser cannot get alerts, and what to do about it. */
function Unavailable({ support }: { readonly support: Exclude<AlertSupport, "ready"> }) {
  switch (support) {
    case "insecure":
      return (
        <T>
          Not available on this address. Browsers allow alerts only over https, and this page was
          opened over plain http. Open LineCamp through its https address, then turn alerts on
          there. <GuideLink>How to get an https address</GuideLink>
        </T>
      );
    case "needs-home-screen":
      return (
        <T>
          Not available in a browser tab. On an iPhone or iPad, add LineCamp to your Home Screen
          (Share, then Add to Home Screen), open it from there, and turn alerts on.{" "}
          <GuideLink>Steps for iPhone</GuideLink>
        </T>
      );
    case "unsupported":
      return (
        <T>
          Not available in this browser: it has no push notifications.{" "}
          <GuideLink>Browsers that work</GuideLink>
        </T>
      );
  }
}

export function AlertSettings() {
  const setting = useSearchableSetting();
  const gt = useGT();
  const environmentId = usePrimaryEnvironmentId();
  const connected = useEnvironmentConnected(environmentId);
  const [support] = useState(readAlertSupport);
  const [outcome, setOutcome] = useState<AlertOutcome | null>(null);
  const [busy, setBusy] = useState(false);
  const [testResult, setTestResult] = useState<AlertProblem | "sent" | null>(null);
  // The server takes one test every ten seconds from a device.
  const [resting, setResting] = useState(false);

  // oxlint-disable-next-line linecamp/no-unreasoned-state-sync -- reads the browser's push subscription and the server's copy, which live outside React
  useEffect(() => {
    // Asked before the connection is up, the server cannot answer, and nothing would ask again.
    if (support !== "ready" || environmentId === null || !connected) return;
    let current = true;
    void syncAlerts(environmentId).then((result) => {
      if (current) setOutcome(result);
    });
    return () => {
      current = false;
    };
  }, [support, environmentId, connected]);

  const problemText = (problem: AlertProblem) => {
    switch (problem) {
      case "blocked":
        return gt`Notifications are blocked for this site. Allow them in your browser or system settings, then turn alerts on again.`;
      case "browser":
        return gt`This browser could not subscribe to its push service. Check that notifications are allowed for the browser itself, then try again.`;
      case "push-service":
        return gt`This browser uses a push service LineCamp does not send to. Chrome, Edge, Firefox and Safari work.`;
      case "not-allowed":
        return gt`This device's role does not allow alerts. Ask the owner of this server.`;
      case "delivery":
        return gt`The browser's push service did not take the test alert. Try again in a minute.`;
      case "server":
        return gt`The server did not answer. Check the connection and try again.`;
    }
  };

  if (support !== "ready") {
    return (
      <SettingsRow
        {...setting("device-alerts")}
        devicePreference
        description={<Unavailable support={support} />}
      />
    );
  }

  const on = outcome?.on === true;
  const note =
    outcome?.problem !== undefined
      ? problemText(outcome.problem)
      : testResult === "sent"
        ? gt`Test alert sent. It should appear within a few seconds.`
        : testResult !== null
          ? problemText(testResult)
          : null;
  return (
    <SettingsRow
      {...setting("device-alerts")}
      devicePreference
      description={
        <>
          <T>
            Tells this device when an agent finishes, fails or needs you, and when one answers in a
            room, even while LineCamp is closed. The alert comes straight from your server.{" "}
            <GuideLink>How alerts work</GuideLink>
          </T>
          {note === null ? null : (
            <span className="mt-1 block text-foreground" role="status">
              {note}
            </span>
          )}
        </>
      }
      control={
        <div className="flex items-center gap-2">
          {on ? (
            <Button
              size="sm"
              variant="outline"
              disabled={busy || resting || environmentId === null}
              onClick={async () => {
                if (environmentId === null) return;
                setBusy(true);
                setTestResult(null);
                const problem = await sendTestAlert(environmentId);
                setTestResult(problem ?? "sent");
                setResting(true);
                window.setTimeout(() => setResting(false), 10_000);
                // A browser that is gone has just been forgotten by the server.
                if (problem !== null) setOutcome(await syncAlerts(environmentId));
                setBusy(false);
              }}
            >
              <T>Send a test alert</T>
            </Button>
          ) : null}
          <Switch
            checked={on}
            disabled={busy || outcome === null || environmentId === null}
            onCheckedChange={async (checked) => {
              if (environmentId === null) return;
              setBusy(true);
              setTestResult(null);
              // Asking for permission has to be the first thing a click does.
              setOutcome(
                await (checked ? turnOnAlerts(environmentId) : turnOffAlerts(environmentId)),
              );
              setBusy(false);
            }}
            aria-label={gt`Alerts on this device`}
          />
        </div>
      }
    />
  );
}
