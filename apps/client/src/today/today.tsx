/**
 * Today: draws the surface that hostd serves, and has no layout of its own. All text of a record is plain text (C-29).
 * A surface that fails its check is not drawn at all (C-15).
 */

import { SurfaceView } from "@hn/spec-renderer";
import { type Region, resolveSurface } from "@hn/spec-runtime";
import type { Theme } from "@hn/tokens";
import { Button, Text } from "@hn/ui-catalog";
import { validateSurface } from "@hn/validate";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { View } from "react-native";
import { clock } from "../ask/words";
import type { NodeState } from "../bridge";
import { Notice, Trouble } from "../node";
import { Page, READABLE } from "../page";
import type { Day, SurfaceAnswer } from "./day";

/** The query of the core pack that gives the plan. The surface chooses the name of its result. */
const PLAN = "plan-today";

/** In the way of writing of the rest of the app. */
const regionNow = (): Region => ({
  locale: "en-GB",
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
});

function read({ body, results }: SurfaceAnswer) {
  const surface = resolveSurface(body, {
    check: validateSurface,
    region: regionNow(),
    results: Object.fromEntries(
      Object.entries(results).map(([name, { data, data_class: dataClass }]) => [
        name,
        { data, dataClass },
      ]),
    ),
  });
  if (!surface.ok) return { surface, hasNoPlan: false };
  const checked = validateSurface(body);
  const queries = checked.ok ? Object.entries(checked.value.queries) : [];
  const plan = queries.find(([, { query }]) => query === PLAN)?.[0];
  const rows = plan !== undefined && (results[plan]?.data as { rows?: unknown } | null)?.rows;
  return { surface, hasNoPlan: Array.isArray(rows) && rows.length === 0 };
}

export function Today(props: {
  day: Day;
  node: NodeState | undefined;
  theme: Theme;
  name: "light" | "dark";
  isWide: boolean;
  onAsk: () => void;
}) {
  const { day, node, theme, name, isWide, onAsk } = props;
  const { space } = theme;
  const { seen, isOld, says } = useSyncExternalStore(day.subscribe, day.snapshot);
  useEffect(() => day.show(), [day]);
  const drawn = useMemo(() => seen && read(seen.answer), [seen]);
  const { surface, hasNoPlan } = drawn ?? {};
  return (
    <View style={{ flex: 1 }}>
      <Page theme={theme} isWide={isWide}>
        {surface?.ok ? (
          // No surface has a command yet, and this screen would run none.
          <SurfaceView surface={surface} theme={name} region={regionNow()} onCommand={() => {}} />
        ) : (
          <Text text="Today" variant="title" />
        )}
        {surface && !surface.ok ? (
          <Notice
            title="Today cannot be shown"
            next="Your node gave a page that this app cannot read. Quit the app in the menu of the tray icon, and open it again."
            theme={theme}
          />
        ) : null}
      </Page>
      {/* Under the page, so that it is always seen. */}
      <View style={{ paddingHorizontal: isWide ? space.xl : space.m }}>
        <View style={{ maxWidth: READABLE, gap: space.s, paddingBottom: space.m }}>
          {hasNoPlan && !isOld ? (
            <>
              <Notice
                title="Nothing is planned yet"
                next="Tell Ask about your shifts and appointments. Then ask it for a plan. Nothing changes before you say yes in Approvals."
                theme={theme}
              />
              <Button label="Open Ask" onPress={onAsk} />
            </>
          ) : null}
          <View aria-live="polite" style={{ gap: space.s }}>
            {seen && isOld ? (
              <Text text={`This is from ${clock(seen.at)}.`} variant="label" />
            ) : null}
            {says ? <Notice title={says[0]} next={says[1]} theme={theme} /> : null}
          </View>
          <Trouble state={node} theme={theme} />
        </View>
      </View>
    </View>
  );
}
