import type { liveAgentAddress } from "@linecamp/client-runtime/live-agents";
import { projectDocUrl } from "@linecamp/contracts/homepage";
import { useGT } from "gt-react";

const REMOTE_ACCESS_GUIDE_URL = projectDocUrl("user/remote-access.md");

/** What someone has to know about the address in the lines that connect an agent. */
export function AgentAddressNotes({
  address,
}: {
  readonly address: Pick<ReturnType<typeof liveAgentAddress>, "thisComputerOnly" | "unencrypted">;
}) {
  const gt = useGT();
  if (address.unencrypted)
    return (
      <p role="note" className="text-warning-foreground">
        {gt`This address is not encrypted. Someone on the same network could change what these lines install on the agent's computer. Unless you trust everyone on that network, open LineCamp through Tailscale or an SSH tunnel and get the lines again.`}{" "}
        <a
          href={REMOTE_ACCESS_GUIDE_URL}
          target="_blank"
          rel="noreferrer"
          className="underline underline-offset-2"
        >
          {gt`How to set that up`}
        </a>
      </p>
    );
  if (address.thisComputerOnly)
    return (
      <p className="text-muted-foreground">
        {gt`This address only works on the computer LineCamp runs on. For an agent on another computer, open LineCamp through an address that computer can reach.`}
      </p>
    );
  return null;
}
