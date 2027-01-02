/** Ask: a question, what the agents do with it, and the answer. All text of a model is plain text (C-15, C-29). */
import type { Theme } from "@hn/tokens";
import { Button, Card, Stack, Text } from "@hn/ui-catalog";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { type ScrollViewInstance, View } from "react-native";
import type { NodeState } from "../bridge";
import { Notice, Trouble } from "../node";
import { Page, READABLE } from "../page";
import { Conversations } from "./conversations";
import { Field } from "./field";
import type { Past } from "./past";
import {
  canLeave,
  canStartNew,
  isWaiting,
  openTurn,
  type Question,
  type Talk,
  type TalkState,
  type Turn,
} from "./talk";
import { agentName, clock, duration, plain, SAID, stepText, WITHHELD, whyFailed } from "./words";

/** After this long the screen says that a model on this computer is slow, and that nothing is wrong. */
const LONG = 20_000;

export function Ask(props: {
  talk: Talk;
  past: Past;
  node: NodeState | undefined;
  theme: Theme;
  isWide: boolean;
  onApprovals: () => void;
}) {
  const { talk, past, node, theme, isWide, onApprovals } = props;
  const { color, space, size } = theme;
  const state = useSyncExternalStore(talk.subscribe, talk.snapshot);
  useEffect(() => talk.open(), [talk]);
  const run = openTurn(state);
  const last = state.turns.at(-1);
  const page = useRef<ScrollViewInstance>(null);
  const [isListOpen, setListOpen] = useState(false);
  // Whatever is new stands at the end.
  const end = `${isListOpen} ${last?.run_id} ${last?.end?.outcome} ${state.questions.length} ${state.approvals} ${state.sending?.at} ${state.trouble?.[0]}`;
  useEffect(() => page.current?.scrollToEnd({ animated: false }), [end]);
  const isEmpty = state.isRead && !last && !state.sending;
  if (isListOpen) {
    return (
      <Conversations
        {...{ past, node, theme, isWide }}
        current={state.conversation}
        isBusy={!canLeave(state)}
        onOpen={(id) => {
          talk.choose(id);
          setListOpen(false);
        }}
        onBack={() => setListOpen(false)}
      />
    );
  }
  return (
    <View style={{ flex: 1 }}>
      <Page ref={page} theme={theme} isWide={isWide}>
        <Text text="Ask" variant="title" />
        {state.hasEarlier ? (
          <Button
            label="Show earlier questions"
            emphasis="quiet"
            onPress={() => void talk.readEarlier()}
          />
        ) : null}
        {isEmpty ? (
          <Text text="Ask your agents something. This is a new conversation." tone="neutral" />
        ) : null}
        <View role="log" aria-label="Conversation" style={{ gap: space.l }}>
          {state.turns.map((turn) => (
            <TurnView
              key={turn.run_id}
              turn={turn}
              why={state.why[turn.run_id]}
              isWithheld={state.withheld[turn.run_id] === true}
              theme={theme}
            />
          ))}
          {state.sending ? <Asked text={state.sending.text} theme={theme} /> : null}
        </View>
        <Work state={state} theme={theme} />
        <Waits state={state} talk={talk} theme={theme} onApprovals={onApprovals} />
        <View aria-live="polite">
          {state.trouble ? (
            <Notice title={state.trouble[0]} next={state.trouble[1]} theme={theme} />
          ) : null}
        </View>
      </Page>
      <View
        style={{
          paddingHorizontal: isWide ? space.xl : space.m,
          paddingVertical: space.s,
          borderColor: color.line.divider,
          borderTopWidth: size.line,
        }}
      >
        <View style={{ gap: space.s, maxWidth: READABLE }}>
          <Trouble state={node} theme={theme} />
          <Field
            theme={theme}
            label="Your question"
            value={state.drafts[""] ?? ""}
            lines={3}
            isReadOnly={state.sending !== undefined}
            onChange={(text) => talk.setDraft("", text)}
            onSend={() => void talk.ask()}
          />
          <View
            style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space.s }}
          >
            {run ? (
              <Button
                label={state.isStopping ? "Stopping…" : "Stop"}
                state={state.isStopping ? "disabled" : undefined}
                onPress={() => void talk.stop()}
              />
            ) : (
              <Button
                label="Send"
                emphasis="primary"
                state={state.sending ? "disabled" : undefined}
                onPress={() => void talk.ask()}
              />
            )}
            <Button
              label="New conversation"
              emphasis="quiet"
              state={canStartNew(state) ? undefined : "disabled"}
              onPress={() => talk.startNew()}
            />
            <Button label="Conversations" emphasis="quiet" onPress={() => setListOpen(true)} />
            <Text
              text={
                run
                  ? "You can send the next question when this one is done."
                  : "Enter sends, Shift+Enter starts a new line."
              }
              variant="caption"
            />
          </View>
        </View>
      </View>
    </View>
  );
}

function Asked({ text, at, theme }: { text: string; at?: string; theme: Theme }) {
  const { color, space, radius } = theme;
  return (
    <View
      style={{
        gap: space.xs,
        padding: space.m,
        borderRadius: radius.m,
        backgroundColor: color.surface.well,
      }}
    >
      <Text text={at === undefined ? "You" : `You, ${clock(at)}`} variant="caption" />
      <Text text={plain(text)} />
    </View>
  );
}

function TurnView(props: {
  turn: Turn;
  why: readonly [string, string] | undefined;
  isWithheld: boolean;
  theme: Theme;
}) {
  const { turn, why, isWithheld, theme } = props;
  const { question, asked_at, end } = turn;
  return (
    <View style={{ gap: theme.space.m }}>
      <Asked text={question.text} at={asked_at} theme={theme} />
      {isWithheld ? <Text text={WITHHELD} variant="label" tone="warning" /> : null}
      <End end={end} why={why} theme={theme} />
    </View>
  );
}

function End({
  end,
  why,
  theme,
}: {
  end: Turn["end"];
  why: readonly [string, string] | undefined;
  theme: Theme;
}) {
  if (!end) return null;
  if (end.outcome === "cancelled") return <Text text="This was stopped." variant="label" />;
  if (end.outcome === "failed") {
    const [title, next] = why ?? whyFailed(end.code);
    return <Notice title={title} next={next} theme={theme} />;
  }
  const { answer } = end;
  return (
    <Stack gap="xs">
      <Text text="Answer" variant="caption" />
      <Text text={answer ? plain(answer.text) : "The agent is done, and wrote no answer."} />
    </Stack>
  );
}

/** Who works, on what, and for how long. The time goes on by itself, so the screen never looks stuck. */
function Work({ state, theme }: { state: TalkState; theme: Theme }) {
  const run = openTurn(state);
  const since = state.sending?.at ?? (run ? Date.parse(run.asked_at) : undefined);
  const isWorking = since !== undefined && !isWaiting(state) && !state.kept;
  const now = useNow(isWorking);
  const { step } = state;
  const says = !isWorking
    ? ""
    : state.sending
      ? "An agent starts"
      : step && step.runId === run?.run_id
        ? `${agentName(step.agent)} ${stepText(step.step)}`
        : "Your agents work on it";
  const time = now - (since ?? now);
  return (
    <View style={isWorking ? { gap: theme.space.xs } : undefined}>
      <View aria-live="polite">{says ? <Text text={says} variant="label" /> : null}</View>
      {isWorking ? (
        <View role="timer" aria-live="off">
          <Text text={duration(time)} variant="caption" />
        </View>
      ) : null}
      {isWorking && time > LONG ? (
        <Text
          text="A model on this computer can take minutes. You can close the window: the work goes on."
          variant="caption"
        />
      ) : null}
    </View>
  );
}

function useNow(isOn: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!isOn) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [isOn]);
  return now;
}

/** What waits for the user: approvals of this run, and questions of agents. */
function Waits(props: { state: TalkState; talk: Talk; theme: Theme; onApprovals: () => void }) {
  const { state, talk, theme, onApprovals } = props;
  const { approvals, questions, kept } = state;
  const run = openTurn(state)?.run_id;
  return (
    <View aria-live="polite" style={{ gap: theme.space.m }}>
      {approvals > 0 ? (
        <Card title="An agent waits for your approval" tone="warning">
          <Text text="Look at what it wants to do, and say yes or no. After that it goes on." />
          <Button label="Open Approvals" emphasis="primary" onPress={onApprovals} />
        </Card>
      ) : null}
      {questions.map((question) => (
        <Asks
          key={question.id}
          question={question}
          isOfThisRun={question.run_id === run}
          state={state}
          talk={talk}
          theme={theme}
        />
      ))}
      {kept ? (
        <Card title={SAID.answerKept[0]} tone="warning">
          <Text text={SAID.answerKept[1]} />
          <Button
            label="Try again"
            state={state.answering ? "disabled" : undefined}
            onPress={() => void talk.answer(kept.question, kept.answer)}
          />
        </Card>
      ) : null}
    </View>
  );
}

function Asks(props: {
  question: Question;
  isOfThisRun: boolean;
  state: TalkState;
  talk: Talk;
  theme: Theme;
}) {
  const { question, isOfThisRun, state, talk, theme } = props;
  const { id, agent, text, choices, untrusted } = question;
  const typed = state.drafts[id] ?? "";
  const off = state.answering ? "disabled" : undefined;
  const send = () => void talk.answer(question, { kind: "text", text: typed });
  return (
    <Card title={`${agentName(agent)} asks you`} tone="accent">
      {isOfThisRun ? null : <Text text="This is about another conversation." variant="caption" />}
      <Text text={plain(text)} />
      {untrusted ? (
        <Text
          text="Be careful: the agent has read text that you did not write."
          variant="caption"
          tone="warning"
        />
      ) : null}
      {choices.length > 0 ? (
        <View role="group" aria-label="Choices" style={{ gap: theme.space.s }}>
          {choices.map((choice, index) => (
            <Button
              // The place in the list is what the answer names.
              key={index}
              label={plain(choice)}
              state={off}
              onPress={() => void talk.answer(question, { kind: "choice", index })}
            />
          ))}
        </View>
      ) : null}
      <Field
        theme={theme}
        label={choices.length > 0 ? "Or your own words" : "Your answer"}
        value={typed}
        lines={2}
        isReadOnly={state.answering === id}
        onChange={(value) => talk.setDraft(id, value)}
        onSend={send}
      />
      <Button label="Send answer" emphasis="primary" state={off} onPress={send} />
      <Text
        text="Your answer approves nothing. Never give a password or a code."
        variant="caption"
      />
    </Card>
  );
}
