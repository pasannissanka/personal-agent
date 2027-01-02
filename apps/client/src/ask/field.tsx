/** A field for text that the user types. */
import type { Theme } from "@hn/tokens";
import { useEffect, useRef, useState } from "react";
import { TextInput, type TextInputInstance } from "react-native";

/** Only typing and pasting fill it. Dropped text can come from an answer of a model, and is not typed (C-19). */
function useNoDrop() {
  const ref = useRef<TextInputInstance>(null);
  useEffect(() => {
    // On the web the ref is the element itself.
    const element = ref.current as unknown as Partial<EventTarget> | null;
    const refuse = (event: Event) => event.preventDefault();
    const names = ["dragover", "drop"];
    for (const name of names) element?.addEventListener?.(name, refuse);
    return () => {
      for (const name of names) element?.removeEventListener?.(name, refuse);
    };
  }, []);
  return ref;
}

/** How a field looks, here and in the window for the setup. */
export function fieldStyle(theme: Theme, isFocused: boolean, isReadOnly: boolean) {
  const { color, space, radius, size, type } = theme;
  const { size: fontSize, line } = type.style.body;
  return {
    padding: space.s,
    borderRadius: radius.s,
    borderWidth: size.line,
    borderColor: color.line.control,
    backgroundColor: color.surface.card,
    color: isReadOnly ? color.text.secondary : color.text.primary,
    fontFamily: type.family.text,
    fontSize,
    lineHeight: line,
    ...(isFocused
      ? {
          outlineColor: color.line.focus,
          outlineStyle: "solid" as const,
          outlineWidth: size.mark,
          outlineOffset: -size.line,
        }
      : {}),
  } as const;
}

/** Enter sends, and Shift with Enter starts a new line. */
export function Field(props: {
  theme: Theme;
  label: string;
  value: string;
  lines: number;
  isReadOnly?: boolean;
  onChange: (text: string) => void;
  onSend: () => void;
}) {
  const { theme, label, value, lines, isReadOnly = false, onChange, onSend } = props;
  const { color } = theme;
  const [isFocused, setFocused] = useState(false);
  const ref = useNoDrop();
  return (
    <TextInput
      ref={ref}
      aria-label={label}
      placeholder={label}
      placeholderTextColor={color.text.secondary}
      value={value}
      multiline
      numberOfLines={lines}
      readOnly={isReadOnly}
      // No browser fills it, or sends what is in it to a service that checks the spelling.
      autoComplete="off"
      autoCorrect={false}
      spellCheck={false}
      onChangeText={onChange}
      onKeyPress={(event) => {
        const { key, shiftKey, isComposing, keyCode, repeat } =
          event.nativeEvent as unknown as KeyboardEvent;
        // While an input method is open, Enter picks one of its words. 229 is how WebKit says so.
        if (key !== "Enter" || shiftKey || isComposing || keyCode === 229) return;
        event.preventDefault();
        if (!repeat) onSend();
      }}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={fieldStyle(theme, isFocused, isReadOnly)}
    />
  );
}
