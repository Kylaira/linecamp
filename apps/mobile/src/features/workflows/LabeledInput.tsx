import { View } from "react-native";

import { AppText as Text, AppTextInput, type AppTextInputProps } from "../../components/ui/AppText";

/** A text field with its name above it. */
export function LabeledInput({
  label,
  hint,
  ...props
}: Omit<AppTextInputProps, "accessibilityLabel"> & {
  readonly label: string;
  readonly hint?: string;
}) {
  return (
    <View className="gap-2">
      <Text textRole="footnote" className="px-2 font-lc-medium text-foreground-muted">
        {label}
      </Text>
      <AppTextInput {...props} accessibilityLabel={label} />
      {hint ? (
        <Text textRole="footnote" className="px-4 text-foreground-muted">
          {hint}
        </Text>
      ) : null}
    </View>
  );
}
