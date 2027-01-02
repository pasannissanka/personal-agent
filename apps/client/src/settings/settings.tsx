/**
 * Settings: the state of the node, the notes of the agents, the agents and the rules. Agents and rules are read-only
 * here. All text of a note or an agent is shown whole and as text (C-19, C-29).
 */
import { visible } from "@hn/spec-runtime";
import type { Theme } from "@hn/tokens";
import { Button, Card, Progress, Section, Text } from "@hn/ui-catalog";
import { type ReactNode, useEffect, useState, useSyncExternalStore } from "react";
import { View } from "react-native";
import { agentName, clock, SETUP, whyBudget, whyNoAgents } from "../ask/words";
import type { NodeState } from "../bridge";
import { Notice, Trouble } from "../node";
import { Page } from "../page";
import { Exact, Fact, Labelled } from "../shown";
import type { Entry, Facts, FactsState, Host, LocalObject } from "./facts";
import {
  asSet,
  CEILINGS,
  CLASSES,
  CLEARANCES,
  isSetUp,
  money,
  NO_MODEL,
  readAgent,
  readRules,
  resets,
  ruleText,
  TIERS,
  usedBy,
  whose,
} from "./words";

export function Settings(props: {
  facts: Facts;
  node: NodeState | undefined;
  theme: Theme;
  isWide: boolean;
  onSetup: () => Promise<void>;
}) {
  const { facts, onSetup, node, theme, isWide } = props;
  const state = useSyncExternalStore(facts.subscribe, facts.snapshot);
  useEffect(() => facts.show(), [facts]);
  const { host, notes, agents, rules, readAt, isOld } = state;
  const isAway = node !== "running";
  return (
    <Page theme={theme} isWide={isWide}>
      <Text text="Settings" variant="title" />
      <Trouble state={node} theme={theme} />
      {isOld && readAt !== undefined ? (
        <Text text={`From ${clock(readAt)}`} variant="caption" />
      ) : null}
      <View style={{ gap: theme.space.xl }}>
        <Part title="Your node" theme={theme} has={host}>
          {(found) => <Node host={found} theme={theme} />}
        </Part>
        <Part title="Models and budget" theme={theme} has={host}>
          {(found) => <Models host={found} onSetup={onSetup} theme={theme} />}
        </Part>
        <Part title="Memory" theme={theme} has={notes}>
          {(found) => <Memory entries={found} facts={facts} isAway={isAway} theme={theme} />}
        </Part>
        <Part title="Agents" theme={theme} has={agents}>
          {(found) => <Agents agents={found} theme={theme} />}
        </Part>
        <Part title="Rules" theme={theme} has={rules}>
          {(found) => <Rules rules={found} theme={theme} />}
        </Part>
        <Section title="This window">
          <Text text="Closing it leaves the app in the tray, and your node goes on. If your desktop shows no icon in the tray, start Home Node again to come back." />
        </Section>
      </View>
    </Page>
  );
}

function Part<T>(props: {
  title: string;
  theme: Theme;
  has: T | undefined;
  children: (found: T) => ReactNode;
}) {
  const { title, theme, has, children } = props;
  return (
    <Section title={title}>
      <View style={{ gap: theme.space.m }}>
        {has === undefined ? <Text text="Not read yet." variant="caption" /> : children(has)}
      </View>
    </Section>
  );
}

function Node({ host, theme }: { host: Host; theme: Theme }) {
  const { host_version, agents } = host;
  return (
    <>
      <Fact name="Version">{host_version}</Fact>
      {agents.status === "ready" ? (
        <Fact name="Agents">They can start here.</Fact>
      ) : (
        <Notice
          title="No agent can start on this computer"
          next={visible(whyNoAgents(agents.code))}
          theme={theme}
        />
      )}
    </>
  );
}

/** Opens the small window that makes the change. This page only reads the setup, and never sees the key (ADR-0055). */
function ToSetup({ onSetup, theme }: { onSetup: () => Promise<void>; theme: Theme }) {
  const [hasFailed, setFailed] = useState(false);
  const open = () =>
    onSetup().then(
      () => setFailed(false),
      () => setFailed(true),
    );
  return (
    <>
      <Button label={SETUP} onPress={() => void open()} />
      <View aria-live="polite">
        {hasFailed ? (
          <Notice
            title="The window did not open"
            next="Try again, or use “hn setup” in a terminal."
            theme={theme}
          />
        ) : null}
      </View>
    </>
  );
}

function Models(props: { host: Host; onSetup: () => Promise<void>; theme: Theme }) {
  const { host, onSetup, theme } = props;
  const { routing, budget, setup_changed_at } = host;
  const tiers = routing?.tiers.filter(isSetUp) ?? [];
  if (routing?.status !== "active" || tiers.length === 0) {
    return (
      <>
        <Notice title={NO_MODEL[0]} next={NO_MODEL[1]} theme={theme} />
        <ToSetup {...{ onSetup, theme }} />
      </>
    );
  }
  const trouble = whyBudget(budget);
  const parts = budget && [
    { name: "8 hours", part: budget.window },
    { name: "This week", part: budget.week },
  ];
  return (
    <>
      {tiers.map(({ tier, provider, model }) => (
        <Fact key={tier} name={TIERS[tier]}>{`${model}, from ${provider}`}</Fact>
      ))}
      {trouble ? <Notice title={trouble[0]} next={trouble[1]} theme={theme} /> : null}
      {parts?.map(({ name, part }) =>
        part.limit_usd || part.spent_usd > 0 ? (
          <View key={name}>
            <Progress
              label={name}
              value={part.spent_usd}
              max={part.limit_usd || part.spent_usd}
              text={money(part)}
              tone={part.spent_usd >= (part.limit_usd ?? 0) ? "danger" : "neutral"}
            />
            <Text text={resets(part)} variant="caption" />
          </View>
        ) : null,
      )}
      {setup_changed_at ? (
        <Fact name="Last changed">
          {`${clock(setup_changed_at)}. If that was not you, open the setup below. It also shows the address, the port and the budgets.`}
        </Fact>
      ) : null}
      <ToSetup {...{ onSetup, theme }} />
    </>
  );
}

type MemoryProps = { facts: Facts; isAway: boolean; theme: Theme };

function Memory({ entries, ...rest }: MemoryProps & { entries: readonly Entry[] }) {
  if (entries.length === 0) {
    return (
      <Text text="There are no notes. When you tell an agent something that it should remember, it writes a note, and you find it here." />
    );
  }
  const isWaiting = ({ note }: Entry) => note.state === "candidate";
  const waiting = entries.filter(isWaiting);
  const others = entries.filter((entry) => !isWaiting(entry));
  return (
    <>
      {waiting.length > 0 ? (
        <Text text="No agent starts with a suggested note before you say so. It can come from a text that you did not write, so read it first." />
      ) : null}
      {[...waiting, ...others].map((entry) => (
        <NoteCard key={entry.note.id} entry={entry} canChange={entries.every(isStill)} {...rest} />
      ))}
    </>
  );
}
const isStill = ({ state }: Entry) => state !== "changing";

function NoteCard(props: MemoryProps & { entry: Entry; canChange: boolean }) {
  const { entry, canChange, facts, isAway, theme } = props;
  const { note, state, says } = entry;
  const { id, text, data_class } = note;
  const { space, size } = theme;
  const isCandidate = note.state === "candidate";
  const off = isAway || !canChange ? "disabled" : undefined;
  return (
    <Card
      title={isCandidate ? "Suggested note" : "Note in use"}
      tone={isCandidate ? "warning" : "neutral"}
    >
      <Labelled name="All of its text">
        <Exact text={text} theme={theme} />
      </Labelled>
      <Fact name={isCandidate ? "Who would use it" : "Who uses it"}>{usedBy(note)}</Fact>
      <Fact name="Who may read it">{CLASSES[data_class]}</Fact>
      {/* The buttons and what comes in their place are about as high. */}
      <View style={{ minHeight: 2 * size.touch, gap: space.s }}>
        {state === "asking" ? (
          <>
            <Text text="Discard this note? You cannot bring it back." variant="label" />
            <View style={{ flexDirection: "row", gap: space.l }}>
              <Button label="Keep it" onPress={() => facts.keep(id)} />
              <Button label="Discard it" state={off} onPress={() => void facts.discard(id)} />
            </View>
          </>
        ) : state === "gone" ? null : (
          <View style={{ flexDirection: "row", gap: space.l }}>
            {isCandidate ? (
              <Button label="Use it" state={off} onPress={() => void facts.promote(id)} />
            ) : null}
            <Button label="Discard" state={off} onPress={() => facts.askToDiscard(id)} />
          </View>
        )}
        <View aria-live="polite">
          {says ? <Notice title={says[0]} next={says[1]} theme={theme} /> : null}
        </View>
      </View>
    </Card>
  );
}

const listOf = (names: readonly string[]) => names.join(", ") || "None";

function Agents({ agents, theme }: { agents: NonNullable<FactsState["agents"]>; theme: Theme }) {
  return (
    <>
      <Text text="“hn agents add <file>” in a terminal adds an agent of your own or replaces it, and “hn agents remove <id>” removes it." />
      {agents.length === 0 ? (
        <Text text="There are no agents. Install Home Node again: its main agent is missing." />
      ) : null}
      {agents.map((agent) => (
        <Agent key={agent.ref} agent={agent} theme={theme} />
      ))}
    </>
  );
}

function Agent({ agent, theme }: { agent: LocalObject; theme: Theme }) {
  const body = readAgent(agent);
  return (
    <Card title={visible(agentName(agent.id))}>
      <Fact name="Name and version">{`${agent.id} ${agent.version}`}</Fact>
      <Fact name="From">{whose(agent)}</Fact>
      {body ? (
        <>
          <Labelled name="What it is for, in its own words">
            <Exact text={body.description} theme={theme} />
          </Labelled>
          <Fact name="May use these tools">{listOf(body.tools)}</Fact>
          {body.disallowedTools.length > 0 ? (
            <Fact name="May never use">{listOf(body.disallowedTools)}</Fact>
          ) : null}
          {body.engines?.length ? <Fact name="Solvers">{listOf(body.engines)}</Fact> : null}
          {body.skills?.length ? <Fact name="Skills">{listOf(body.skills)}</Fact> : null}
          <Fact name="May see">{CLEARANCES[body.dataClearance]}</Fact>
          <Fact name="May do">{CEILINGS[body.riskCeiling]}</Fact>
          <Fact name="Model">{TIERS[body.model]}</Fact>
          {agent.author === "vendor" ? null : (
            <Fact name="Who may read its prompt">{CLASSES[body.promptClass]}</Fact>
          )}
          <Fact name="Limits of one run">{`${body.maxTurns} steps, ${asSet(body.maxBudget)}`}</Fact>
        </>
      ) : (
        <Text text="This app cannot read what this agent may do. Update the app. “hn agents” in a terminal shows its tools." />
      )}
    </Card>
  );
}

function Rules({ rules, theme }: { rules: NonNullable<FactsState["rules"]>; theme: Theme }) {
  return (
    <>
      <Text text="“hn rules add” in a terminal adds a rule, and “hn rules remove <id>” removes one of yours. The strictest rule wins." />
      {rules.length === 0 ? (
        <Text text="There are no rules of your own. Home Node still asks you before each change of your records." />
      ) : null}
      {rules.map((rule) => {
        const lines = readRules(rule.body);
        return (
          <Card key={rule.ref} title={visible(rule.id)}>
            <Fact name="From">{whose(rule)}</Fact>
            <View style={{ gap: theme.space.xs }}>
              {lines ? (
                lines.map((line, n) => (
                  // A rule has no name of its own.
                  <Text key={n} text={visible(ruleText(line))} />
                ))
              ) : (
                <Text text="This app cannot read this rule. “hn rules” in a terminal shows it." />
              )}
            </View>
          </Card>
        );
      })}
    </>
  );
}
