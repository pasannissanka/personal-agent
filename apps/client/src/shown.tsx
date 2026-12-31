/** Text that others wrote, for the user to judge: whole, and with a code in the place of what cannot be seen. */
import { visible } from "@hn/spec-runtime";
import type { Theme } from "@hn/tokens";
import { Text } from "@hn/ui-catalog";
import type { ReactNode } from "react";
import { Text as NativeText, View } from "react-native";

export function Labelled({ name, children }: { name: string; children: ReactNode }) {
  return (
    <View>
      <Text text={name} variant="caption" />
      {children}
    </View>
  );
}

/** Each value is a block of its own, so that text from right to left cannot change places with words of ours. */
export const Fact = ({ name, children }: { name: string; children: string }) => (
  <Labelled name={name}>
    <Text text={visible(children)} />
  </Labelled>
);

/** JSON, or the words of an agent, as they are. Letters from right to left keep their own order inside a line. */
export function Exact({ text, theme }: { text: string; theme: Theme }) {
  const { type, color, space, radius } = theme;
  return (
    <NativeText
      style={{
        // WebView2 does not know the first one, and would take a serif font.
        fontFamily: `${type.family.mono}, monospace`,
        fontSize: type.style.label.size,
        lineHeight: type.style.label.line,
        color: color.text.primary,
        backgroundColor: color.surface.well,
        borderRadius: radius.s,
        padding: space.s,
        writingDirection: "ltr",
      }}
    >
      {visible(text)}
    </NativeText>
  );
}
