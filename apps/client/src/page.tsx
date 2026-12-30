/** What a place shows, in lines that are easy to read. It scrolls when it is longer than the window. */
import type { Theme } from "@hn/tokens";
import type { ReactNode, Ref } from "react";
import { ScrollView, type ScrollViewInstance, View } from "react-native";

/** A line of text that is still easy to read. */
export const READABLE = 640;

export function Page(props: {
  theme: Theme;
  isWide: boolean;
  children: ReactNode;
  ref?: Ref<ScrollViewInstance>;
}) {
  const { theme, isWide, children, ref } = props;
  const { space } = theme;
  return (
    <ScrollView
      {...(ref && { ref })}
      style={{ flex: 1 }}
      contentContainerStyle={{ padding: isWide ? space.xl : space.m }}
    >
      <View style={{ gap: space.m, maxWidth: READABLE }}>{children}</View>
    </ScrollView>
  );
}
