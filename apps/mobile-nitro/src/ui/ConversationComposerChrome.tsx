import type React from "react";
import { Platform } from "nitro-ui-core";
import { LiquidGlassView } from "nitro-ui-glass";
import { View } from "nitro-ui-renderer";
import { useTheme } from "./theme";
import { Pressable } from "./Pressable";
import { Icon } from "./Icon";
import { ActivityIndicator } from "./ActivityIndicator";
const BUTTON = 44;
export function RoundButton(props: {
  readonly icon: string;
  readonly title: string;
  readonly onPress: () => void;
  readonly filled: boolean;
  readonly large?: boolean;
  readonly enabled?: boolean;
  /** A spinner in place of the icon; presses do nothing. */
  readonly busy?: boolean;
  readonly tone?: "danger";
  /** A native menu over the button, opened by a long press. */
  readonly menu?: React.ReactNode;
}) {
  const theme = useTheme();
  const busy = props.busy === true;
  const enabled = (props.enabled ?? true) && !busy;
  const danger = props.tone === "danger";
  const sendSize = props.large ? 42 : 30;
  const sendIconSize = props.large ? 19 : 15;
  const iconSize = props.large ? 20 : 18;
  return (
    <Pressable
      // The menu over the button brings its own title.
      accessibilityTitle={props.menu ? undefined : props.title}
      onPress={() => {
        if (enabled) props.onPress();
      }}
      layout={{
        width: props.filled && props.large ? 52 : BUTTON,
        height: BUTTON,
        justifyContent: "center",
        alignItems: "center",
      }}
    >
      {props.filled ? (
        <View
          layout={{
            width: sendSize,
            height: sendSize,
            justifyContent: "center",
            alignItems: "center",
          }}
          style={{
            background:
              !enabled && !busy
                ? theme.composerSendDisabled
                : danger
                  ? theme.dangerBackground
                  : theme.primary,
            cornerRadius: sendSize / 2,
          }}
        >
          {busy ? (
            <ActivityIndicator layout={{ width: sendIconSize, height: sendIconSize }} />
          ) : (
            <Icon
              name={props.icon}
              size={sendIconSize}
              color={!enabled ? theme.tertiary : danger ? theme.danger : theme.primaryForeground}
            />
          )}
        </View>
      ) : busy ? (
        <ActivityIndicator layout={{ width: iconSize, height: iconSize }} />
      ) : (
        <Icon
          name={props.icon}
          size={iconSize}
          color={enabled ? theme.foreground : theme.tertiary}
        />
      )}
      {props.menu}
    </Pressable>
  );
}

/** Send, with apps/mobile's long-press menu of follow-up modes while a turn runs. */
/** apps/mobile's surface: untinted glass on iOS; elevated card surface + border on Android. */
export function ComposerSurface(props: {
  readonly radius: number;
  readonly children: React.ReactNode;
}) {
  const theme = useTheme();
  return (
    <View
      style={{
        cornerRadius: props.radius,
        ...(Platform.OS === "android"
          ? {
              background: theme.composerSurface,
              borderWidth: 1,
              borderColor: theme.composerBorder,
            }
          : {
              boxShadow: [{ offsetX: 0, offsetY: 6, blurRadius: 28, color: theme.composerShadow }],
            }),
      }}
    >
      <View style={{ cornerRadius: props.radius }} layout={{ overflow: "hidden" }}>
        {/* Rounded itself so UIKit draws the glass rim along the pill; a square glass
            clipped by its parent loses the rim and reads as a flat fill. */}
        {Platform.OS === "android" ? null : (
          <LiquidGlassView
            interactive={false}
            isUserInteractionEnabled={false}
            style={{ cornerRadius: props.radius }}
            layout={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
          />
        )}
        {props.children}
      </View>
    </View>
  );
}
