/** The frame of the app: the four places, and the one that is open. */
import { type Theme, themes } from "@hn/tokens";
import { Badge, Text, Themed } from "@hn/ui-catalog";
import { type ReactNode, useState, useSyncExternalStore } from "react";
import {
  Text as NativeText,
  Pressable,
  useColorScheme,
  useWindowDimensions,
  View,
} from "react-native";
import { Approvals } from "./approvals/approvals";
import { Desk, waiting } from "./approvals/desk";
import { Ask } from "./ask/ask";
import { Past } from "./ask/past";
import { Talk } from "./ask/talk";
import type { Bridge } from "./bridge";
import { Trouble, useNodeState } from "./node";
import { Page } from "./page";
import { Facts } from "./settings/facts";
import { Settings } from "./settings/settings";
import { Day } from "./today/day";
import { Today } from "./today/today";

/** In the order of the navigation. Each says where it is when no app is around the page, as in a browser. */
export const PLACES = [
  { name: "Today", empty: "Your plan for the day is in the window of the Home Node app." },
  { name: "Ask", empty: "Ask opens in the window of the Home Node app." },
  {
    name: "Approvals",
    empty: "What waits for your yes or no is in the window of the Home Node app.",
  },
  {
    name: "Settings",
    empty: "The state of your node is in the window of the Home Node app.",
  },
] as const;
type Place = (typeof PLACES)[number];

const [TODAY, ASK, APPROVALS, SETTINGS] = PLACES;

/** What the page knows from its node. Nothing in a browser. */
function openScreens(bridge: Bridge) {
  const talk = new Talk(bridge);
  const desk = new Desk(bridge, (started) => talk.goOn(started));
  const past = new Past(bridge, (conversation) => talk.forget(conversation));
  const day = new Day(bridge);
  const facts = new Facts(bridge);
  return { talk, past, desk, day, facts, all: [talk, past, desk, day, facts] };
}
const NONE: [] = [];

/** Below this width the places stand under the content instead of beside it. */
const WIDE = 640;
const SIDE = 208;

export function App({ bridge }: { bridge?: Bridge | undefined }) {
  const [screens] = useState(() => bridge && openScreens(bridge));
  const node = useNodeState(bridge, screens?.all ?? NONE);
  const name = useColorScheme() === "dark" ? "dark" : "light";
  const theme = themes[name];
  const isWide = useWindowDimensions().width >= WIDE;
  const [open, setOpen] = useState<Place>(TODAY);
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
                count={place === APPROVALS && screens ? <Waiting desk={screens.desk} /> : null}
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
        <View key={open.name} role="main" aria-label={open.name} style={{ flex: 1 }}>
          {open === TODAY && screens ? (
            <Today
              day={screens.day}
              node={node}
              theme={theme}
              name={name}
              isWide={isWide}
              onAsk={() => setOpen(ASK)}
            />
          ) : open === ASK && screens ? (
            <Ask
              talk={screens.talk}
              past={screens.past}
              node={node}
              theme={theme}
              isWide={isWide}
              onApprovals={() => setOpen(APPROVALS)}
            />
          ) : open === APPROVALS && screens ? (
            <Approvals
              desk={screens.desk}
              node={node}
              theme={theme}
              isWide={isWide}
              onAsk={() => setOpen(ASK)}
            />
          ) : open === SETTINGS && screens && bridge ? (
            <Settings
              onSetup={bridge.openSetup}
              facts={screens.facts}
              node={node}
              theme={theme}
              isWide={isWide}
            />
          ) : (
            <Page isWide={isWide} theme={theme}>
              <Text text={open.name} variant="title" />
              <Trouble state={node} theme={theme} />
              <Text text={open.empty} />
            </Page>
          )}
        </View>
      </View>
    </Themed>
  );
}

/** How many calls wait, beside the name of their screen. */
function Waiting({ desk }: { desk: Desk }) {
  const count = waiting(useSyncExternalStore(desk.subscribe, desk.snapshot));
  if (count === 0) return null;
  return (
    <View aria-label={count === 1 ? "1 waits" : `${count} wait`} role="img">
      <Badge text={String(count)} tone="warning" />
    </View>
  );
}

function Tab(props: {
  theme: Theme;
  label: string;
  count: ReactNode;
  isOpen: boolean;
  isWide: boolean;
  onPress: () => void;
}) {
  const { theme, label, count, isOpen, isWide, onPress } = props;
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
        flexDirection: "row",
        alignItems: "center",
        gap: space.s,
        borderRadius: radius.s,
        backgroundColor: isOpen ? color.surface.well : color.surface.card,
        // Not only the colour says which place is open.
        borderColor: isOpen ? color.fill.accent : color.surface.card,
        ...(isWide
          ? {
              borderLeftWidth: size.mark,
              paddingHorizontal: space.m,
              justifyContent: "space-between",
            }
          : { flex: 1, justifyContent: "center", borderTopWidth: size.mark }),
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
      {count}
    </Pressable>
  );
}
