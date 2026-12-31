/**
 * Approvals: what an agent wants to do, why, and the user's yes or no. All of it is shown as text, whole, and with a
 * code in the place of characters that cannot be seen (C-13, C-29).
 */
import { proposalOf, type ReadProposal, readProposal, STALE, visible } from "@hn/spec-runtime";
import type { Theme } from "@hn/tokens";
import { Badge, Button, Card, Text } from "@hn/ui-catalog";
import { type ReactNode, useEffect, useSyncExternalStore } from "react";
import { Text as NativeText, View } from "react-native";
import { agentName, clock } from "../ask/words";
import type { NodeState } from "../bridge";
import { Notice, Trouble } from "../node";
import { Page, READABLE } from "../page";
import type { Desk, Entry } from "./desk";
import { RISKS, wants } from "./words";

export function Approvals(props: {
  desk: Desk;
  node: NodeState | undefined;
  theme: Theme;
  isWide: boolean;
  onAsk: () => void;
}) {
  const { desk, node, theme, isWide, onAsk } = props;
  const { space } = theme;
  const { isRead, entries } = useSyncExternalStore(desk.subscribe, desk.snapshot);
  useEffect(() => desk.show(), [desk]);
  const canDecide = node === "running" && entries.every(({ state }) => state !== "deciding");
  return (
    <View style={{ flex: 1 }}>
      <Page theme={theme} isWide={isWide}>
        <Text text="Approvals" variant="title" />
        {isRead && entries.length === 0 && node === "running" ? (
          <Text text="Nothing waits for your yes or no. When an agent wants to do something that needs it, it is here." />
        ) : null}
        <View style={{ gap: space.l }}>
          {entries.map((entry) => (
            <Call
              key={entry.approval.id}
              entry={entry}
              desk={desk}
              canDecide={canDecide}
              theme={theme}
              onAsk={onAsk}
            />
          ))}
        </View>
      </Page>
      {/* Under the list, so that it moves nothing there. */}
      <View style={{ paddingHorizontal: isWide ? space.xl : space.m }}>
        <View style={{ maxWidth: READABLE }}>
          <Trouble state={node} theme={theme} />
        </View>
      </View>
    </View>
  );
}

function Call(props: {
  entry: Entry;
  desk: Desk;
  canDecide: boolean;
  theme: Theme;
  onAsk: () => void;
}) {
  const { entry, desk, canDecide, theme, onAsk } = props;
  const { approval, state, decision, says } = entry;
  const { id, agent, tool, args, risk, reason } = approval;
  const { color, space, size, radius } = theme;
  const isHigh = risk === "irreversible";
  const proposal = proposalOf(tool, args);
  const off = canDecide ? undefined : "disabled";
  return (
    <View
      style={
        isHigh && {
          borderColor: color.fill.danger,
          borderWidth: size.mark,
          borderRadius: radius.m,
          padding: space.xs,
        }
      }
    >
      <Card
        title={visible(`${agentName(agent)} ${wants(tool)}`)}
        tone={isHigh ? "danger" : "warning"}
      >
        {isHigh ? <Badge text="Cannot be undone" tone="danger" /> : null}
        <Fact name="Agent">{agent}</Fact>
        <Fact name="Tool">{tool}</Fact>
        <Fact name="Risk">{RISKS[risk]}</Fact>
        {reason === undefined ? null : <Fact name="Why it asks">{reason}</Fact>}
        {proposal ? (
          <Changes proposal={readProposal(proposal, clock)} theme={theme} />
        ) : (
          <Labelled name="All that it sends to the tool">
            <Exact text={JSON.stringify(args, null, 2)} theme={theme} />
          </Labelled>
        )}
        {/* The buttons and what comes in their place are about as high. */}
        <View style={{ minHeight: 2 * size.touch, gap: space.s }}>
          {state === "waits" || state === "deciding" ? (
            <View style={{ flexDirection: "row", gap: space.l }}>
              <Button label="Yes" state={off} onPress={() => void desk.decide(id, "approved")} />
              <Button label="No" state={off} onPress={() => void desk.decide(id, "rejected")} />
            </View>
          ) : null}
          <View aria-live="polite">
            {says ? <Notice title={says[0]} next={says[1]} theme={theme} /> : null}
          </View>
          {state === "kept" && decision ? (
            <Button label="Try again" state={off} onPress={() => void desk.decide(id, decision)} />
          ) : null}
          {state === "over" && decision ? (
            <Button label="Open Ask" emphasis="quiet" onPress={onAsk} />
          ) : null}
        </View>
      </Card>
    </View>
  );
}

function Labelled({ name, children }: { name: string; children: ReactNode }) {
  return (
    <View>
      <Text text={name} variant="caption" />
      {children}
    </View>
  );
}

/** Each value is a block of its own, so that text from right to left cannot change places with words of ours. */
const Fact = ({ name, children }: { name: string; children: string }) => (
  <Labelled name={name}>
    <Text text={visible(children)} />
  </Labelled>
);

/** JSON as it is. Letters from right to left keep their own order inside a line. */
function Exact({ text, theme }: { text: string; theme: Theme }) {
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

function Changes({ proposal, theme }: { proposal: ReadProposal; theme: Theme }) {
  const { space, size, color } = theme;
  const { summary, changes, isStale } = proposal;
  return (
    <View style={{ gap: space.m }}>
      <Fact name="What the agent suggests, in its own words">{summary}</Fact>
      {changes.map(({ title, fields, reason, basedOn }, n) => (
        <View
          // The place in the list is all that tells two new records apart.
          key={n}
          role="group"
          aria-label={`Change ${n + 1} of ${changes.length}`}
          style={{
            gap: space.s,
            paddingLeft: space.m,
            borderColor: color.line.divider,
            borderLeftWidth: size.mark,
          }}
        >
          <Text text={visible(`${n + 1}. ${title}`)} variant="label" />
          {fields.map(({ name, was, becomes }) => (
            <View key={name}>
              {was === undefined ? null : (
                <Fact name={`${name} ${becomes ? "was" : "is"}`}>{was}</Fact>
              )}
              {becomes === undefined ? null : (
                <Fact name={was === undefined ? name : `${name} becomes`}>{becomes}</Fact>
              )}
            </View>
          ))}
          <Fact name="Why, in the agent's own words">{reason}</Fact>
          {basedOn.length > 0 ? <Fact name="Based on">{basedOn.join(", ")}</Fact> : null}
        </View>
      ))}
      {isStale ? <Text text={STALE} variant="label" tone="warning" /> : null}
    </View>
  );
}
