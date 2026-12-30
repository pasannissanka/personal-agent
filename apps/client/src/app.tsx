/** The frame of the app: the four places, and the one that is open. */
import { type Theme, themes } from "@hn/tokens";
import { Text, Themed } from "@hn/ui-catalog";
import { useState } from "react";
import {
  Text as NativeText,
  Pressable,
  ScrollView,
  useColorScheme,
  useWindowDimensions,
  View,
} from "react-native";
import type { Bridge } from "./bridge";
import { Trouble, useNodeState } from "./node";

/** In the order of the navigation. Each says what it will hold until its own card fills it. */
export const PLACES = [
  { name: "Today", empty: "Your plan for the day will be here." },
  {
    name: "Ask",
    empty: "You will ask your agents here. Until then, use “hn ask” in a terminal.",
  },
  {
    name: "Approvals",
    empty:
      "What waits for your yes or no will be here. Until then, use “hn approvals” in a terminal.",
  },
  {
    name: "Settings",
    empty:
      "The state of your node will be here. Until then, use “hn status” in a terminal, or the menu in the tray. Closing this window leaves the app there. If your desktop shows no icon in the tray, start Home Node again to come back to this window.",
  },
] as const;
type Place = (typeof PLACES)[number];

/** Below this width the places stand under the content instead of beside it. */
const WIDE = 640;
const SIDE = 208;
/** A line of text that is still easy to read. */
const READABLE = 640;

export function App({ bridge }: { bridge?: Bridge | undefined }) {
  const node = useNodeState(bridge);
  const name = useColorScheme() === "dark" ? "dark" : "light";
  const theme = themes[name];
  const isWide = useWindowDimensions().width >= WIDE;
  const [open, setOpen] = useState<Place>(PLACES[0]);
  const { color, space, size } = theme;
  return (
    <Themed name={name}>
      <View
        style={{
          flex: 1,
          flexDirection: isWide ? "row" : "column-reverse",
          backgroundColor: color.surface.page,
        }}
      >
        <View
          style={{
            backgroundColor: color.surface.card,
            borderColor: color.line.divider,
            ...(isWide
              ? { width: SIDE, borderRightWidth: size.line, padding: space.m, gap: space.l }
              : { borderTopWidth: size.line, padding: space.s, gap: space.xs }),
          }}
        >
          {isWide ? <Text text="Home Node" variant="label" /> : null}
          <View
            role="navigation"
            aria-label="Places"
            style={{ flexDirection: isWide ? "column" : "row", gap: space.xs }}
          >
            {PLACES.map((place) => (
              <Tab
                key={place.name}
                theme={theme}
                label={place.name}
                isOpen={place === open}
                isWide={isWide}
                onPress={() => setOpen(place)}
              />
            ))}
          </View>
          <View style={isWide ? { marginTop: "auto" } : { alignItems: "center" }}>
            <Text text="Unsigned test build" variant="caption" />
          </View>
        </View>
        <ScrollView
          key={open.name}
          role="main"
          aria-label={open.name}
          style={{ flex: 1 }}
          contentContainerStyle={{ padding: isWide ? space.xl : space.m }}
        >
          <View style={{ gap: space.m, maxWidth: READABLE }}>
            <Text text={open.name} variant="title" />
            <Trouble state={node} theme={theme} />
            <Text text={open.empty} />
          </View>
        </ScrollView>
      </View>
    </Themed>
  );
}

function Tab(props: {
  theme: Theme;
  label: string;
  isOpen: boolean;
  isWide: boolean;
  onPress: () => void;
}) {
  const { theme, label, isOpen, isWide, onPress } = props;
  const { color, space, radius, size, type } = theme;
  const [isFocused, setFocused] = useState(false);
  const { size: fontSize, line, weight } = type.style.label;
  return (
    <Pressable
      role="button"
      aria-current={isOpen ? "page" : undefined}
      onPress={onPress}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={{
        minHeight: size.touch,
        justifyContent: "center",
        borderRadius: radius.s,
        backgroundColor: isOpen ? color.surface.well : color.surface.card,
        // Not only the colour says which place is open.
        borderColor: isOpen ? color.fill.accent : color.surface.card,
        ...(isWide
          ? { borderLeftWidth: size.mark, paddingHorizontal: space.m }
          : { flex: 1, alignItems: "center", borderTopWidth: size.mark }),
        ...(isFocused
          ? {
              outlineColor: color.line.focus,
              outlineStyle: "solid",
              outlineWidth: size.mark,
              outlineOffset: -size.mark,
            }
          : {}),
      }}
    >
      <NativeText
        style={{
          fontFamily: type.family.text,
          fontSize,
          lineHeight: line,
          fontWeight: weight,
          color: isOpen ? color.text.accent : color.text.primary,
        }}
      >
        {label}
      </NativeText>
    </Pressable>
  );
}
