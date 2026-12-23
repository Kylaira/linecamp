import { Menu } from "../../components/ui/Menu";
import { View, Pressable } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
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
  return (
    <View className="gap-1">
      <Text>{label}</Text>
      <Menu
        actions={items.map((item) => ({
          ...item,
          state: item.id === value ? "on" : "off",
          attributes: { disabled },
        }))}
        onPressAction={({ nativeEvent }) => {
          if (!disabled) onSelect(nativeEvent.event);
        }}
      >
        <Pressable
          disabled={disabled}
          accessibilityRole="button"
          accessibilityLabel={label}
          className="min-h-11 justify-center rounded border border-border-subtle px-3"
        >
          <Text>{items.find((item) => item.id === value)?.title ?? fallback ?? label}</Text>
        </Pressable>
      </Menu>
    </View>
  );
}
