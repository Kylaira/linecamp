import { MenuOverlay } from "../../ui/MenuButton";
import { useTheme } from "../../ui/theme";
import { Text, View } from "nitro-ui-renderer";
export function ProfileChoice({
  label,
  fallback,
  items,
  value,
  onSelect,
  disabled,
}: {
  readonly label: string;
  readonly fallback?: string;
  readonly items: ReadonlyArray<{ readonly id: string; readonly title: string }>;
  readonly value: string;
  readonly onSelect: (value: string) => void;
  readonly disabled: boolean;
}) {
  const theme = useTheme();
  return (
    <View layout={{ gap: 4 }}>
      <Text fontSize={14} color={theme.secondary}>
        {label}
      </Text>
      <View
        layout={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 12 }}
        style={{ background: theme.inputBackground }}
      >
        <Text fontSize={14} color={theme.foreground}>
          {items.find((item) => item.id === value)?.title ?? fallback ?? label}
        </Text>
        {disabled ? null : (
          <MenuOverlay
            accessibilityTitle={label}
            items={items.map((item) => ({ ...item, group: "task-choice", on: item.id === value }))}
            onSelect={onSelect}
          />
        )}
      </View>
    </View>
  );
}
