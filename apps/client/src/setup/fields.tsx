/** The fields of the window for the setup: a line of text, a key that nobody sees, and a box to tick. */
import type { Theme } from "@hn/tokens";
import { Text } from "@hn/ui-catalog";
import { type Ref, useImperativeHandle, useRef, useState } from "react";
import { Pressable, TextInput, type TextInputInstance, View } from "react-native";
import { fieldStyle } from "../ask/field";

const PLAIN = { autoComplete: "off", autoCorrect: false, spellCheck: false } as const;

export function Line(props: {
  theme: Theme;
  label: string;
  hint?: string | undefined;
  wrong?: string | undefined;
  value: string;
  onChange: (text: string) => void;
}) {
  const { theme, label, hint, wrong, value, onChange } = props;
  const [isFocused, setFocused] = useState(false);
  return (
    <View style={{ gap: theme.space.xs }}>
      <Text text={label} variant="label" />
      <TextInput
        {...PLAIN}
        aria-label={label}
        aria-invalid={wrong !== undefined}
        value={value}
        onChangeText={onChange}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={fieldStyle(theme, isFocused, false)}
      />
      {wrong ? <Text text={wrong} tone="danger" /> : null}
      {hint && !wrong ? <Text text={hint} variant="caption" /> : null}
    </View>
  );
}

export interface KeyHandle {
  /** What was typed. The field is empty after it, whatever comes next. */
  take(): string;
}

/** The text stays in the field itself: not in React, not in a store, and in no event that this page looks at (C-21). */
export function KeyField({
  theme,
  label,
  ref,
}: {
  theme: Theme;
  label: string;
  ref: Ref<KeyHandle>;
}) {
  const input = useRef<TextInputInstance>(null);
  const [isFocused, setFocused] = useState(false);
  useImperativeHandle(ref, () => ({
    take() {
      // On the web the ref is the element itself.
      const element = input.current as unknown as HTMLInputElement;
      const typed = element.value.trim();
      element.value = "";
      return typed;
    },
  }));
  return (
    <View style={{ gap: theme.space.xs }}>
      <Text text={label} variant="label" />
      <TextInput
        {...PLAIN}
        ref={input}
        secureTextEntry
        aria-label={label}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={fieldStyle(theme, isFocused, false)}
      />
    </View>
  );
}

export function Tick(props: {
  theme: Theme;
  label: string;
  isOn: boolean;
  onChange: (isOn: boolean) => void;
}) {
  const { theme, label, isOn, onChange } = props;
  const { color, space, size, radius } = theme;
  const [isFocused, setFocused] = useState(false);
  return (
    <Pressable
      role="checkbox"
      aria-checked={isOn}
      aria-label={label}
      onPress={() => onChange(!isOn)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={{
        minHeight: size.touch,
        flexDirection: "row",
        alignItems: "center",
        gap: space.s,
        borderRadius: radius.s,
        ...(isFocused
          ? { outlineColor: color.line.focus, outlineStyle: "solid", outlineWidth: size.mark }
          : {}),
      }}
    >
      <View
        style={{
          width: space.l,
          height: space.l,
          alignItems: "center",
          justifyContent: "center",
          borderRadius: radius.s,
          borderWidth: size.line,
          borderColor: color.line.control,
          backgroundColor: color.surface.card,
        }}
      >
        {isOn ? <Text text="✓" variant="label" /> : null}
      </View>
      <View style={{ flexShrink: 1 }}>
        <Text text={label} variant="label" />
      </View>
    </Pressable>
  );
}
