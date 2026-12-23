declare const __LINECAMP_DISTRIBUTION__: string;
declare const __LINECAMP_SOURCE_REVISION__: string;
export const sourceRevision =
  typeof __LINECAMP_SOURCE_REVISION__ === "undefined" ? "" : __LINECAMP_SOURCE_REVISION__;

export function distributionProfile(selector: string) {
  if (selector === "hosted")
    return Object.freeze({
      id: "hosted",
      command: "linecamp",
      home: ".linecamp",
      port: 3773,
      unit: "linecamp.service",
      localOnly: false,
    });
  if (selector === "linecamp")
    return Object.freeze({
      id: "linecamp",
      command: "linecamp",
      home: ".linecamp",
      port: 13773,
      unit: "linecamp.service",
      localOnly: true,
    });
  throw new Error(`Unknown distribution: ${selector}`);
}

// "linecamp" is what we ship. "hosted" adds the cloud sign-in and relay parts.
// Defined in both the SEA bootstrap and embedded CLI; runtime environment cannot switch it.
export const distribution = distributionProfile(
  typeof __LINECAMP_DISTRIBUTION__ === "undefined" ? "linecamp" : __LINECAMP_DISTRIBUTION__,
);

/** What the user types to run this CLI. */
export const CLI_NAME = distribution.command;

/** How to reach this server from another device, for command help. */
export const REMOTE_ACCESS_HINT = distribution.localOnly
  ? `Add \`--lan\` to reach it from your other devices.`
  : `To use it from your other devices, run \`${CLI_NAME} up\`.`;
