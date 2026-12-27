import { useAtomValue } from "@effect/atom-react";
import {
  collectLimitAccounts,
  collectLimitPools,
  displayLimitWindows,
  usageLimitDisplayPercent,
} from "@linecamp/shared/usageLimits";
import { formatDuration } from "@linecamp/shared/usageLimitsCopy";
import { Link } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { providerClients } from "../settings/providerDriverMeta";
import { environmentPresentations } from "../../state/presentation";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { barColor } from "../usage/UsageLimits";

/** Each provider's limit windows, read once when the map opens; the Usage page has the detail. */
export function AgentMapLimits() {
  const gt = useGT();
  const m = useMessages();
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const [now] = useState(() => Date.now());
  const pools = collectLimitPools(collectLimitAccounts(presentations), now);
  if (pools.length === 0) return null;
  return (
    <Link
      to="/usage"
      aria-label={gt`Open usage`}
      className="flex flex-wrap gap-x-8 gap-y-2 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      {pools.map((pool) => {
        const label = providerClients.get(pool.driver)?.label ?? String(pool.driver);
        return (
          <div key={pool.driver} className="flex flex-col gap-1.5">
            <div className="flex items-center gap-1.5 text-xs font-medium">
              <ProviderInstanceIcon
                driverKind={pool.driver}
                displayName={label}
                size="compact"
                badgeContent="none"
              />
              {label}
            </div>
            <div className="flex gap-4">
              {displayLimitWindows(pool).map((window) => {
                const reset = window.resets.find((entry) => entry.at > now);
                return (
                  <div key={window.id} className="flex w-36 flex-col gap-1 text-xs">
                    <div className="flex justify-between gap-2 text-muted-foreground">
                      <span className="truncate">{window.label}</span>
                      <span className="shrink-0 font-medium text-foreground tabular-nums">
                        {showUsed
                          ? gt`${{ used: usageLimitDisplayPercent(window.remainingPercent, true) }}% used`
                          : gt`${{ remaining: window.remainingPercent }}% left`}
                      </span>
                    </div>
                    <div className="h-1 overflow-hidden rounded-full bg-muted">
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${window.usedPercent}%`,
                          backgroundColor: barColor(pool.driver),
                        }}
                      />
                    </div>
                    <span className="text-muted-foreground tabular-nums">
                      {reset
                        ? gt`resets in ${{ duration: formatDuration(reset.at - now, m) }}`
                        : "\u00a0"}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </Link>
  );
}
