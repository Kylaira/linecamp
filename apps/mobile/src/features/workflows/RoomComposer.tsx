import { useAtomValue } from "@effect/atom-react";
import { roomReplyPreview } from "@linecamp/client-runtime/rooms";
import type { EnvironmentId } from "@linecamp/contracts/baseSchemas";
import { msg, useMessages } from "gt-react-native";
import type { RefObject } from "react";
import { Pressable, ScrollView, TextInput, View, type TextInputInstance } from "react-native";

import {
  COMPOSER_BOTTOM_GUTTER,
  ComposerSurface,
  useComposerBottomInset,
  useComposerChrome,
} from "../../components/ComposerSurface";
import { ComposerActionButton } from "../../components/ComposerToolbar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Chip } from "../../components/ui/Chip";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { serverEnvironment } from "../../state/server";
import { useRooms } from "./useRooms";

export function RoomComposer({
  environmentId,
  input,
}: {
  readonly environmentId: EnvironmentId;
  readonly input: RefObject<TextInputInstance | null>;
}) {
  const m = useMessages();
  const chrome = useComposerChrome();
  const bottomInset = useComposerBottomInset();
  const { controller, view } = useRooms(environmentId);
  const { text, parentId, busy, detail, history } = view;
  const permitted = useAtomValue(serverEnvironment.roomsPost.permissionAtom(environmentId));
  const writable = permitted && detail._tag === "Success" && detail.value.room.archivedAt === null;
  const candidates = writable ? controller.mentionCandidates() : [];
  const members = writable ? controller.mentionShortcuts() : [];
  const suggestion = writable ? controller.offeredSuggestion() : null;
  const syncInput = () => {
    const { caret } = controller.getSnapshot();
    input.current?.focus();
    requestAnimationFrame(() =>
      input.current?.setNativeProps({ selection: { start: caret, end: caret } }),
    );
  };
  return (
    <View
      className="gap-2 px-[12px]"
      style={{ paddingTop: 6, paddingBottom: bottomInset + COMPOSER_BOTTOM_GUTTER }}
    >
      {candidates.length > 0 ? (
        <GlassSurface
          glassEffectStyle="clear"
          tintColorClassName="accent-glass-surface"
          style={{ borderRadius: 16, overflow: "hidden" }}
        >
          <ScrollView style={{ maxHeight: 200 }} keyboardShouldPersistTaps="handled">
            {candidates.map((profile) => (
              <Pressable
                key={profile.id}
                accessibilityRole="button"
                accessibilityLabel={profile.name}
                className="min-h-11 flex-row items-center gap-2.5 px-3.5 active:bg-subtle"
                onPress={() => {
                  controller.selectMention(profile.id);
                  syncInput();
                }}
              >
                <SymbolView
                  name="person.crop.circle"
                  size={18}
                  tintColorClassName="accent-icon-muted"
                  type="monochrome"
                />
                <Text className="text-base text-foreground" numberOfLines={1}>
                  {profile.name}
                </Text>
              </Pressable>
            ))}
          </ScrollView>
        </GlassSurface>
      ) : suggestion !== null ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          style={{ flexGrow: 0 }}
        >
          <Chip
            label={suggestion}
            accessibilityLabel={`${m(msg("Use suggested prompt"))}: ${suggestion}`}
            onPress={() => {
              controller.acceptSuggestion();
              syncInput();
            }}
          />
        </ScrollView>
      ) : members.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          style={{ flexGrow: 0 }}
          contentContainerClassName="gap-2"
        >
          {members.map((profile) => (
            <Chip
              key={profile.id}
              glass
              label={`@${profile.name}`}
              disabled={busy}
              onPress={() => {
                controller.insertMention(profile.id);
                syncInput();
              }}
            />
          ))}
        </ScrollView>
      ) : null}
      <ComposerSurface
        animateLayout={false}
        style={{
          borderRadius: chrome.borderRadius,
          borderCurve: "circular",
          overflow: "hidden",
          paddingVertical: chrome.paddingVertical,
        }}
      >
        {parentId ? (
          <View className="flex-row items-center gap-2 pl-4 pr-1.5 pt-1">
            <Text className="min-w-0 flex-1 text-xs text-foreground-muted" numberOfLines={2}>
              {m(msg("Replying to"))}:{" "}
              {history._tag === "Success"
                ? roomReplyPreview(history.value.messages, parentId)
                : parentId}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={m(msg("Cancel reply"))}
              className="size-9 items-center justify-center active:opacity-60"
              disabled={busy}
              onPress={() => controller.setParent(null)}
            >
              <SymbolView
                name="xmark"
                size={13}
                tintColorClassName="accent-icon-muted"
                type="monochrome"
              />
            </Pressable>
          </View>
        ) : null}
        <View className="flex-row items-end">
          <TextInput
            ref={input}
            multiline
            accessibilityLabel={m(msg("Message"))}
            placeholder={suggestion ?? m(msg("Message"))}
            placeholderTextColorClassName="accent-placeholder"
            selectionColorClassName="accent-focus/32"
            cursorColorClassName="accent-focus"
            value={text}
            maxLength={16000}
            editable={!busy && writable}
            onChangeText={(value) => controller.setText(value)}
            onSelectionChange={(event) => controller.setCaret(event.nativeEvent.selection.start)}
            className="max-h-36 min-h-[44px] flex-1 pb-[11px] pl-4 pr-1 pt-[11px] font-sans text-base text-foreground"
          />
          <ComposerActionButton
            accessibilityLabel={m(msg("Post message"))}
            icon="arrow.up"
            variant="primary"
            size={chrome.controlSize}
            disabled={busy || !writable || view.access !== "allowed" || !text.trim()}
            onPress={() => void controller.post()}
          />
        </View>
      </ComposerSurface>
    </View>
  );
}
