import type { liveAgentAddress } from "@linecamp/client-runtime/live-agents";
import { useGT } from "gt-react-native";

import { AppText as Text } from "../../components/ui/AppText";

/** What someone has to know about the address in the lines that connect an agent. */
export function AgentAddressNotes({
  address,
}: {
  readonly address: Pick<ReturnType<typeof liveAgentAddress>, "thisComputerOnly" | "unencrypted">;
}) {
  const gt = useGT();
  if (address.unencrypted)
    return (
      <Text textRole="footnote" className="text-warning-foreground">
        {gt`This address is not encrypted. Someone on the same network could change what these lines install on the agent's computer. Unless you trust everyone on that network, open LineCamp through Tailscale or an SSH tunnel and get the lines again.`}
      </Text>
    );
  if (address.thisComputerOnly)
    return (
      <Text textRole="footnote" className="text-foreground-muted">
        {gt`This address only works on the computer LineCamp runs on. For an agent on another computer, open LineCamp through an address that computer can reach.`}
      </Text>
    );
  return null;
}
