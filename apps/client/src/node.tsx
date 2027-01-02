/** Whether the page has a connection to hostd, and what to say when it has none. */
import type { Theme } from "@hn/tokens";
import { Text } from "@hn/ui-catalog";
import { useEffect, useState } from "react";
import { View } from "react-native";
import type { Bridge, NodeState, Notice as Told } from "./bridge";

interface Hearer {
  hear(notice: Told): void;
  close(): void;
}

/** Undefined until it is known. `hearers` hear everything too, because the bridge has only one listener. */
export function useNodeState(
  bridge: Bridge | undefined,
  hearers: readonly Hearer[],
): NodeState | undefined {
  const [state, setState] = useState<NodeState>();
  useEffect(() => {
    bridge?.listen((notice) => {
      if (notice.kind === "node") setState(notice.state);
      for (const hearer of hearers) hearer.hear(notice);
    });
    return () => {
      for (const hearer of hearers) hearer.close();
    };
  }, [bridge, hearers]);
  return state;
}

/** What is wrong, and the next step. The names of the entries are those of the tray (apps/desktop, menu.rs). */
export const TROUBLE: Record<Exclude<NodeState, "running">, readonly [string, string]> = {
  not_running: [
    "Your node is not running",
    "Choose Start in the menu of the tray icon. This page goes on by itself.",
  ],
  starting: ["Your node is starting or stopping", "This page goes on by itself."],
  too_old: [
    "Your node has to start again",
    "The app is newer than the node that still runs, as after an update. In the menu of the tray icon, choose Stop and then Start. A task that is working now would be cut off.",
  ],
  too_new: [
    "This app is older than your node",
    "Quit the app in the menu of the tray icon, and open it again.",
  ],
  wrong_key: [
    "This is not your node",
    "Another program answers in its place, so the app sends it nothing. In the menu of the tray icon, choose Stop and then Start.",
  ],
  unsafe_directory: [
    "The folder of your node is not safe",
    "Another user of this computer can change it, so the app does not connect. Only you may have the right to write there.",
  ],
  no_answer: ["Your node does not answer", "The app tries again by itself."],
  bad_answer: [
    "Your node gave an answer that the app does not understand",
    "The app tries again by itself. If this stays, choose Stop and then Start in the menu of the tray icon.",
  ],
};

/** What is wrong, and under it the next step. */
export function Notice({ title, next, theme }: { title: string; next: string; theme: Theme }) {
  const { color, space, size, radius } = theme;
  return (
    <View
      style={{
        gap: space.xs,
        padding: space.m,
        borderRadius: radius.s,
        borderColor: color.line.divider,
        borderWidth: size.line,
        backgroundColor: color.surface.well,
      }}
    >
      <Text text={title} variant="label" />
      <Text text={next} />
    </View>
  );
}

export function Trouble({ state, theme }: { state: NodeState | undefined; theme: Theme }) {
  const [title, next] = state && state !== "running" ? TROUBLE[state] : [];
  // Always there, because a screen reader hears only changes of an area that it knows.
  return (
    <View role="status">
      {title && next ? <Notice title={title} next={next} theme={theme} /> : null}
    </View>
  );
}
