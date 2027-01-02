/** The list of the user's conversations, in the place of Ask: find one, open it, or delete it. */
import type { Theme } from "@hn/tokens";
import { Button, Card, Text } from "@hn/ui-catalog";
import { useEffect, useState, useSyncExternalStore } from "react";
import { View } from "react-native";
import type { NodeState } from "../bridge";
import { Notice, Trouble } from "../node";
import { Page } from "../page";
import { Line } from "../setup/fields";
import type { Entry, Past } from "./past";
import { clock, DELETE, plain } from "./words";

/** So many at once. */
const SOME = 50;
/** hostd cuts a first question to this length in its list. */
const CUT = 256;

const wordsOf = (text: string) => text.toLocaleLowerCase().split(/\s+/).filter(Boolean);
function isFound({ conversation }: Entry, words: readonly string[]): boolean {
  const text = conversation.first_question.text.toLocaleLowerCase();
  return words.every((word) => text.includes(word));
}

export function Conversations(props: {
  past: Past;
  node: NodeState | undefined;
  theme: Theme;
  isWide: boolean;
  /** The conversation that Ask shows. */
  current: string | undefined;
  /** An agent works on a question, and another conversation would hide it. */
  isBusy: boolean;
  onOpen: (id: string) => void;
  onBack: () => void;
}) {
  const { past, node, theme, isWide, current, isBusy, onOpen, onBack } = props;
  const { entries, isOld } = useSyncExternalStore(past.subscribe, past.snapshot);
  useEffect(() => past.show(), [past]);
  const [typed, setTyped] = useState("");
  const [most, setMost] = useState(SOME);
  const words = wordsOf(typed);
  const found = entries?.filter((entry) => isFound(entry, words)) ?? [];
  const isDeleting = entries?.some(({ state }) => state === "deleting") ?? false;
  const isAway = node !== "running";
  return (
    <Page theme={theme} isWide={isWide}>
      <Text text="Conversations" variant="title" />
      <View style={{ flexDirection: "row" }}>
        <Button label="Back to Ask" onPress={onBack} />
      </View>
      <Trouble state={node} theme={theme} />
      {isOld && !isAway ? (
        <Text
          text="The list could not be read. The page tries again by itself."
          variant="caption"
        />
      ) : null}
      {entries === undefined ? (
        <Text text="Not read yet." variant="caption" />
      ) : entries.length === 0 ? (
        <Text text="There are no conversations. Each new question in Ask starts one or goes on with one." />
      ) : (
        <>
          <Line
            theme={theme}
            label="Find a conversation"
            hint="Looks for these words in the first question of each conversation."
            value={typed}
            onChange={(text) => {
              setTyped(text);
              setMost(SOME);
            }}
          />
          {isBusy ? (
            <Text
              text="An agent works on your question. You can open another conversation when it is done."
              variant="caption"
            />
          ) : null}
          <View aria-live="polite">
            {found.length === 0 ? (
              <Text text="No first question has these words. Try fewer words." />
            ) : null}
          </View>
          {found.slice(0, most).map((entry) => (
            <One
              key={entry.conversation.id}
              {...{ entry, past, theme, isBusy, onOpen }}
              isCurrent={entry.conversation.id === current}
              canDelete={!isAway && !isDeleting}
            />
          ))}
          {found.length > most ? (
            <Button
              label="Show more"
              emphasis="quiet"
              onPress={() => setMost((count) => count + SOME)}
            />
          ) : null}
        </>
      )}
    </Page>
  );
}

function One(props: {
  entry: Entry;
  past: Past;
  theme: Theme;
  isCurrent: boolean;
  isBusy: boolean;
  canDelete: boolean;
  onOpen: (id: string) => void;
}) {
  const { entry, past, theme, isCurrent, isBusy, canDelete, onOpen } = props;
  const { conversation, state, says } = entry;
  const { id, last_at, first_question } = conversation;
  const { space } = theme;
  const text = plain(first_question.text);
  const off = canDelete ? undefined : "disabled";
  const open = () => {
    if (past.isSettled()) onOpen(id);
  };
  return (
    <Card title={`Last question ${clock(last_at)}`}>
      <Text text={first_question.text.length >= CUT ? `${text}…` : text} />
      {isCurrent ? <Text text="This one is open in Ask." variant="caption" /> : null}
      <View style={{ gap: space.s }}>
        {state === "gone" ? null : state === "there" ? (
          <View style={{ flexDirection: "row", gap: space.l }}>
            <Button
              label="Open"
              state={isBusy && !isCurrent ? "disabled" : undefined}
              onPress={open}
            />
            <Button label="Delete" state={off} onPress={() => past.askToDelete(id)} />
          </View>
        ) : (
          <>
            <Text text={DELETE[0]} variant="label" />
            <Text text={DELETE[1]} />
            <View style={{ flexDirection: "row", gap: space.l }}>
              <Button
                label="Keep it"
                state={state === "deleting" ? "disabled" : undefined}
                onPress={() => past.keep(id)}
              />
              <Button
                label={state === "deleting" ? "Deleting…" : "Delete it"}
                state={off}
                onPress={() => void past.delete(id)}
              />
            </View>
          </>
        )}
        <View aria-live="polite">
          {says ? <Notice title={says[0]} next={says[1]} theme={theme} /> : null}
        </View>
      </View>
    </Card>
  );
}
