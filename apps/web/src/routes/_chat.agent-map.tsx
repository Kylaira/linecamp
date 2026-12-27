import { createFileRoute } from "@tanstack/react-router";

import { AgentMapPage } from "../components/agentMap/AgentMapPage";

export const Route = createFileRoute("/_chat/agent-map")({
  component: AgentMapPage,
});
