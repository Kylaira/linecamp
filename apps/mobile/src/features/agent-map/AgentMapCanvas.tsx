import {
  layoutAgentMap,
  type AgentMapNode,
  type AgentMapTone,
} from "@linecamp/client-runtime/state/agent-map";
import type { EnvironmentThreadShell } from "@linecamp/client-runtime/state/shell";
import { useIsFocused } from "@react-navigation/native";
import { useState } from "react";
import { ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { useResolveClassNames } from "uniwind";

import { useNowMinuteMs } from "../../lib/clock";
import { useProjects, useServerConfigs } from "../../state/entities";
import { useScaledTextRole } from "../settings/appearance/useScaledTextRole";
import {
  AGENT_MAP_BOX_ACTION_PADDING,
  AGENT_MAP_BOX_PADDING,
  AGENT_MAP_BOX_STATUS_GAP,
  AGENT_MAP_BOX_TITLE_GAP,
  AgentMapBox,
} from "./AgentMapBox";

const COLUMN_GAP = 44;
const COLUMN_MIN_WIDTH = 220;
const COLUMN_MAX_WIDTH = 300;
/**
 * Room for two generations side by side, so the map runs left to right. A Pro Max on its side
 * keeps the thread list beside the page, which leaves the map about 550 points.
 */
const COLUMNS_MIN_WIDTH = COLUMN_MIN_WIDTH * 2 + COLUMN_GAP;
/** The title bar, the counts and the page's padding above the map. */
const HEIGHT_ABOVE_MAP = 150;
const ROW_GAP = 8;

// Later tones draw over earlier ones where an outline's children share their parent's rail.
const EDGE_ORDER: ReadonlyArray<AgentMapTone> = [
  "idle",
  "review",
  "working",
  "failed",
  "attention",
];

const colorOf = (
  style: ReturnType<typeof useResolveClassNames>,
  key: "color" | "backgroundColor",
) => String((StyleSheet.flatten(style) as Record<string, unknown>)[key] ?? "transparent");

function useEdgeColors(): Record<AgentMapTone, string> {
  return {
    working: colorOf(useResolveClassNames("text-adaptive-sky-600-400"), "color"),
    attention: colorOf(useResolveClassNames("text-adaptive-indigo-600-300"), "color"),
    review: colorOf(useResolveClassNames("text-adaptive-emerald-700-300"), "color"),
    failed: colorOf(useResolveClassNames("text-danger-foreground"), "color"),
    idle: colorOf(useResolveClassNames("bg-border"), "backgroundColor"),
  };
}

const projectKey = (environmentId: string, projectId: string) => `${environmentId}:${projectId}`;

export function AgentMapCanvas(props: {
  readonly roots: ReadonlyArray<AgentMapNode<EnvironmentThreadShell>>;
}) {
  const [width, setWidth] = useState(0);
  const { fontScale, height: windowHeight } = useWindowDimensions();
  const title = useScaledTextRole("footnote");
  const meta = useScaledTextRole("label");
  const action = useScaledTextRole("caption");
  const serverConfigs = useServerConfigs();
  const projects = useProjects();
  const nowMs = useNowMinuteMs(useIsFocused());
  const edgeColors = useEdgeColors();

  const nodeHeight = Math.ceil(
    AGENT_MAP_BOX_PADDING * 2 +
      AGENT_MAP_BOX_TITLE_GAP +
      AGENT_MAP_BOX_STATUS_GAP +
      (title.lineHeight + meta.lineHeight + action.lineHeight) * fontScale +
      AGENT_MAP_BOX_ACTION_PADDING +
      2,
  );
  const columns = width >= COLUMNS_MIN_WIDTH;
  // Whole columns fill the width, so a family's first generations show without scrolling.
  const columnCount = Math.floor((width + COLUMN_GAP) / (COLUMN_MIN_WIDTH + COLUMN_GAP));
  const layout = layoutAgentMap(props.roots, {
    mode: columns ? "columns" : "outline",
    width,
    nodeWidth: columns
      ? Math.min(
          COLUMN_MAX_WIDTH,
          Math.floor((width - (columnCount - 1) * COLUMN_GAP) / columnCount),
        )
      : 0,
    nodeHeight,
    columnGap: COLUMN_GAP,
    rowGap: ROW_GAP,
    familyGap: 14,
    indent: 22,
    wrapWidth: width,
    // A phone on its side shows about three rows; a parent stays among the helpers in view.
    centerOnChildren: Math.min(
      5,
      Math.floor((windowHeight - HEIGHT_ABOVE_MAP) / (nodeHeight + ROW_GAP)),
    ),
  });
  const edges = [...layout.edges].sort(
    (left, right) => EDGE_ORDER.indexOf(left.tone) - EDGE_ORDER.indexOf(right.tone),
  );

  const projectTitles = new Map(
    projects.map((project) => [projectKey(project.environmentId, project.id), project.title]),
  );
  const shownProjects = new Map<string, string | null>();
  const place = (node: AgentMapNode<EnvironmentThreadShell>, parentProject: string | null) => {
    const own = projectKey(node.thread.environmentId, node.thread.projectId);
    shownProjects.set(node.key, own === parentProject ? null : (projectTitles.get(own) ?? null));
    for (const child of node.children) place(child, own);
  };
  for (const root of props.roots) place(root, null);

  const map = (
    <View style={{ width: layout.width, height: layout.height }}>
      <Svg
        width={layout.width}
        height={layout.height}
        style={StyleSheet.absoluteFill}
        pointerEvents="none"
      >
        {edges.map((edge) => (
          // Keyed by tone: react-native-svg keeps a dash pattern once the prop is removed.
          <Path
            key={`${edge.key}:${edge.tone}`}
            d={edge.path}
            fill="none"
            stroke={edgeColors[edge.tone]}
            strokeWidth={1.5}
            strokeLinecap="round"
            strokeDasharray={edge.tone === "attention" ? "4 4" : undefined}
          />
        ))}
      </Svg>
      {layout.boxes.map((box) => {
        const { thread } = box.node;
        const instanceId = thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId;
        return (
          <AgentMapBox
            key={box.node.key}
            box={box}
            provider={serverConfigs
              .get(thread.environmentId)
              ?.providers.find((provider) => provider.instanceId === instanceId)}
            projectTitle={shownProjects.get(box.node.key) ?? null}
            nowMs={nowMs}
          />
        );
      })}
    </View>
  );

  return (
    <View onLayout={(event) => setWidth(Math.round(event.nativeEvent.layout.width))}>
      {width === 0 ? null : layout.width > width ? (
        <ScrollView horizontal nestedScrollEnabled directionalLockEnabled>
          {map}
        </ScrollView>
      ) : (
        map
      )}
    </View>
  );
}
