import type { AppSymbolName } from "../../components/ui/AppSymbol";
import { ListRow } from "../../components/ui/ListRow";
import { Menu } from "../../components/ui/Menu";

/** A list row that opens a menu to pick one value. Goes inside a `ListSection`. */
export function ProfileChoice({
  icon,
  label,
  fallback,
  items,
  value,
  onSelect,
  disabled,
}: {
  readonly icon?: AppSymbolName;
  readonly label: string;
  readonly fallback?: string;
  readonly items: ReadonlyArray<{ readonly id: string; readonly title: string }>;
  readonly value: string;
  readonly onSelect: (value: string) => void;
  readonly disabled: boolean;
}) {
  return (
    <Menu
      title={label}
      actions={items.map((item) => ({
        ...item,
        state: item.id === value ? "on" : "off",
        attributes: { disabled },
      }))}
      onPressAction={({ nativeEvent }) => {
        if (!disabled) onSelect(nativeEvent.event);
      }}
    >
      <ListRow
        icon={icon}
        label={label}
        detail={items.find((item) => item.id === value)?.title ?? fallback}
        disabled={disabled}
        onPress={() => {}}
      />
    </Menu>
  );
}
