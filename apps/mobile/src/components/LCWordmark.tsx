import type { ColorValue } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedPath = withUniwind(Path);

export function LCWordmark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  const aspectRatio = 96 / 56;
  return (
    <Svg
      accessibilityLabel="LC"
      height={props.height}
      width={props.height * aspectRatio}
      viewBox="16 37 96 56"
    >
      <ThemedPath
        d="M16 37H28V81H63C58.6 76.9 56 71.3 56 65C56 49.5 68.5 37 84 37H112V49H84C75.2 49 68 56.2 68 65S75.2 81 84 81H112V93H16Z"
        color={props.color}
        colorClassName={props.colorClassName}
        fill="currentColor"
      />
    </Svg>
  );
}
