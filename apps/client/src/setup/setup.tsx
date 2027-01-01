/**
 * The small window that changes the models, the key and the budgets (ADR-0055). It has a page of its own, shows no text
 * of a model or a record, and takes nothing from the main page. The user fills in a form, sees what hostd says about the
 * change, and only then gives the key and agrees.
 */
import { visible } from "@hn/spec-runtime";
import { type Theme, themes } from "@hn/tokens";
import { Button, Card, Section, Text, Themed } from "@hn/ui-catalog";
import { type RefObject, useEffect, useRef, useState } from "react";
import { type ScrollViewInstance, useColorScheme, View } from "react-native";
import { clock, type Say } from "../ask/words";
import { NOT_SENT, SETTLE, type SetupBridge } from "../bridge";
import { Notice } from "../node";
import { Page } from "../page";
import { Fact } from "../shown";
import { KeyField, type KeyHandle, Line, Tick } from "./fields";
import {
  type Change,
  type Form,
  formOf,
  hasKey,
  type Name,
  type Plan,
  read,
  type Setup,
  type SetupNow,
  type Wrong,
} from "./form";
import { describe, effects, isSame, SAID, troubleOf, whyNotSent, whyRefused } from "./words";

/** After a try to read the setup that failed. */
const TRY_AGAIN = 3_000;

type Step =
  | { at: "reading" }
  | { at: "form"; isAsking: boolean; wrong: Wrong }
  | { at: "review"; change: Change; plan: Plan; isSaving: boolean }
  | { at: "done"; change: Change; plan: Plan; unchecked: readonly string[] };

export function SetupWindow({ bridge }: { bridge?: SetupBridge | undefined }) {
  const name = useColorScheme() === "dark" ? "dark" : "light";
  const theme = themes[name];
  const page = useRef<ScrollViewInstance>(null);
  return (
    <Themed name={name}>
      <View role="main" style={{ flex: 1, backgroundColor: theme.color.surface.page }}>
        <Page ref={page} theme={theme} isWide={false}>
          <Text text="Models and budgets" variant="title" />
          {bridge ? (
            <Steps bridge={bridge} theme={theme} page={page} />
          ) : (
            <Text text="This is a window of the Home Node app." />
          )}
        </Page>
      </View>
    </Themed>
  );
}

function Steps(props: {
  bridge: SetupBridge;
  theme: Theme;
  page: RefObject<ScrollViewInstance | null>;
}) {
  const { bridge, theme, page } = props;
  const [step, setStep] = useState<Step>({ at: "reading" });
  const [now, setNow] = useState<SetupNow>();
  const [form, setForm] = useState<Form>();
  const [says, setSays] = useState<Say>();
  /** When the step came on the screen. */
  const since = useRef(0);
  const key = useRef<KeyHandle>(null);

  const go = (next: Step, why?: Say) => {
    since.current = performance.now();
    setStep(next);
    setSays(why);
  };

  // Each step is read from its start: where data goes stands at the top.
  useEffect(() => page.current?.scrollTo({ y: 0, animated: false }), [step.at]);

  /** Reads the setup in force, again and again until that works. `why` stays on the screen. */
  const readingWhy = useRef<Say>(undefined);
  const keepsForm = useRef(false);
  const readAgain = (why: Say | undefined, isFormKept: boolean) => {
    readingWhy.current = why;
    keepsForm.current = isFormKept;
    go({ at: "reading" }, why);
  };
  useEffect(() => {
    if (step.at !== "reading") return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let isLeft = false;
    const look = async () => {
      let why: Say;
      try {
        const found = await bridge.request("setup.read", {});
        if (isLeft) return;
        if (found.status === "setup") {
          setNow(found);
          setForm((old) => (keepsForm.current && old) || formOf(found));
          since.current = performance.now();
          setStep({ at: "form", isAsking: false, wrong: {} });
          setSays(readingWhy.current);
          return;
        }
        why = found.status === "refused" ? whyRefused(found) : SAID.notRead;
      } catch (code) {
        if (isLeft) return;
        why = troubleOf(code) ?? SAID.notRead;
      }
      setSays(why);
      timer = setTimeout(() => void look(), TRY_AGAIN);
    };
    void look();
    return () => {
      isLeft = true;
      clearTimeout(timer);
    };
  }, [step.at, bridge]);

  /** What the user has filled in stays. Without that, a window that comes to the front again shows what is in use now. */
  const isAsFound =
    step.at === "form" &&
    !step.isAsking &&
    now !== undefined &&
    JSON.stringify(form) === JSON.stringify(formOf(now));
  useEffect(() => {
    if (!isAsFound) return;
    let isLeft = false;
    const look = async () => {
      const found = await bridge.request("setup.read", {}).catch(() => undefined);
      if (isLeft || found?.status !== "setup") return;
      setNow(found);
      setForm(formOf(found));
    };
    const onFocus = () => void look();
    window.addEventListener("focus", onFocus);
    return () => {
      isLeft = true;
      window.removeEventListener("focus", onFocus);
    };
  }, [isAsFound, bridge]);

  /** Asks hostd what the change would do. Nothing is stored. */
  const preview = async () => {
    if (step.at !== "form" || step.isAsking || !form || !now) return;
    if (!form.isLocal && !form.isCloud) return setSays(SAID.noModel);
    const checked = read(form, now);
    if ("wrong" in checked) {
      setStep({ ...step, wrong: checked.wrong });
      return setSays(SAID.toFix);
    }
    const back = { at: "form", isAsking: false, wrong: {} } as const;
    setStep({ ...back, isAsking: true });
    setSays(undefined);
    let { change } = checked;
    try {
      // Another client can have changed the setup since this window read it, and the user is to see what is in use now.
      const fresh = await bridge.request("setup.read", {});
      if (fresh.status !== "setup") {
        return go(back, fresh.status === "refused" ? whyRefused(fresh) : SAID.notRead);
      }
      setNow(fresh);
      const again = read(form, fresh);
      if ("change" in again) change = again.change;
      let plan = await bridge.request("setup.preview", { change });
      if (plan.status === "refused" && plan.code === "key_mismatch" && change.cloud) {
        // The files no longer say what `now` says. In both cases the user types the key.
        const use = plan.detail === "setup.no_key" ? "set" : "replace";
        change = { ...change, cloud: { ...change.cloud, key: use } };
        plan = await bridge.request("setup.preview", { change });
      }
      if (plan.status === "setup_change") go({ at: "review", change, plan, isSaving: false });
      else go(back, plan.status === "refused" ? whyRefused(plan, change) : SAID.notRead);
    } catch (code) {
      go(back, whyNotSent(code));
    }
  };

  const save = async () => {
    // A press right after the change came on the screen was meant for what stood there before.
    if (step.at !== "review" || step.isSaving || performance.now() - since.current < SETTLE) return;
    const { change, plan } = step;
    const isKeyNeeded = change.cloud !== null && change.cloud.key !== "keep";
    const typed = isKeyNeeded ? key.current?.take() : undefined;
    if (isKeyNeeded && !/^[\x21-\x7e]{1,4096}$/.test(typed ?? "")) return setSays(SAID.noKey);
    setStep({ ...step, isSaving: true });
    setSays(undefined);
    const params = { change, change_hash: plan.change_hash, ...(typed && { key: typed }) };
    try {
      const done = await bridge.request("setup.apply", params);
      if (done.status === "setup_applied") {
        return go({ at: "done", change, plan, unchecked: done.unchecked });
      }
      if (done.status !== "refused") return readAgain(SAID.unsure, false);
      const port = plan.after.kind === "set" ? plan.after.local?.port : undefined;
      const why = whyRefused(done, change, port);
      // The change still holds, so the user can try again or go back.
      if (["check_failed", "busy", "stopping"].includes(done.code)) return go(step, why);
      // For example a full disk: hostd may already have it.
      readAgain(why, done.code !== "unsupported");
    } catch (code) {
      if (NOT_SENT.has(code)) {
        return go(step, whyNotSent(code));
      }
      readAgain(SAID.unsure, false);
    }
  };

  const notice = (
    <View aria-live="polite">
      {says ? <Notice title={visible(says[0])} next={visible(says[1])} theme={theme} /> : null}
    </View>
  );
  if (step.at === "reading" || !now || !form) {
    return says ? notice : <Text text="Reading your setup…" variant="caption" />;
  }
  if (step.at === "form") {
    return (
      <Fill
        {...{ form, now, theme, notice }}
        wrong={step.wrong}
        isAsking={step.isAsking}
        onChange={setForm}
        onNext={() => void preview()}
      />
    );
  }
  if (step.at === "review") {
    return (
      <Review
        {...{ step, theme, notice, key_: key }}
        inUse={now.setup}
        onBack={() => go({ at: "form", isAsking: false, wrong: {} })}
        onSave={() => void save()}
      />
    );
  }
  return <Done step={step} theme={theme} onAgain={() => readAgain(undefined, false)} />;
}

const LOOKS: Record<Setup["kind"], string | undefined> = {
  none: "No model is set up yet. Your agents need one: a model on this computer, a cloud provider, or both.",
  set: undefined,
  by_hand:
    "Your setup was written by hand and says more than this window can. What you choose here replaces it. You see both before you agree.",
  unreadable:
    "The files of your setup are not valid, so this window cannot say what they hold. What you choose here replaces them.",
};

function Fill(props: {
  form: Form;
  now: SetupNow;
  wrong: Wrong;
  isAsking: boolean;
  theme: Theme;
  notice: React.ReactNode;
  onChange: (form: Form) => void;
  onNext: () => void;
}) {
  const { form, now, wrong, isAsking, theme, notice, onChange, onNext } = props;
  const { space } = theme;
  const looks = LOOKS[now.setup.kind];
  const line = (name: Name, label: string, hint?: string) => (
    <Line
      theme={theme}
      label={label}
      hint={hint}
      wrong={wrong[name]}
      value={form.text[name]}
      onChange={(text) => onChange({ ...form, text: { ...form.text, [name]: text } })}
    />
  );
  return (
    <View style={{ gap: space.l }}>
      {looks ? <Text text={looks} /> : null}
      {now.changed_at ? (
        <Text text={`Last changed on ${clock(now.changed_at)}.`} variant="caption" />
      ) : null}
      <View style={{ gap: space.m }}>
        <Tick
          theme={theme}
          label="Use a model on this computer"
          isOn={form.isLocal}
          onChange={(isLocal) => onChange({ ...form, isLocal })}
        />
        {form.isLocal ? (
          <>
            <Text text="All data, also private, goes to the program at this port. So choose a model that itself runs on this computer, and none that the program only passes on to a cloud. A model server such as llama-server has to run here. Home Node does not start it." />
            {line("localName", "Name of the model", "As the server knows it.")}
            {line("port", "Port of the model server")}
          </>
        ) : null}
      </View>
      <View style={{ gap: space.m }}>
        <Tick
          theme={theme}
          label="Use a cloud provider"
          isOn={form.isCloud}
          onChange={(isCloud) => onChange({ ...form, isCloud })}
        />
        {form.isCloud ? (
          <>
            <Text text="What you type goes to this provider when its model answers. Private data never does. The next step shows both, before anything is saved." />
            {line(
              "provider",
              "A short name for the provider",
              "Yours to choose, such as example-cloud.",
            )}
            {line(
              "url",
              "Address of its API",
              "The base address for OpenAI-compatible calls, from its documentation. It begins with https and often ends in /v1.",
            )}
            {line("small", "Model for everyday questions", "Its exact name at the provider.")}
            {line(
              "smallIn",
              "USD for a million input tokens",
              "From its price list. 0 when it is free.",
            )}
            {line("smallOut", "USD for a million output tokens")}
            {line("large", "Stronger model for hard work", "Leave it empty to use the same one.")}
            {form.text.large.trim() && form.text.large.trim() !== form.text.small.trim() ? (
              <>
                {line("largeIn", "Stronger model: USD for a million input tokens")}
                {line("largeOut", "Stronger model: USD for a million output tokens")}
              </>
            ) : null}
            {line("window", "USD that may be spent in 8 hours", "Empty or 0: no paid calls.")}
            {line("week", "USD that may be spent in a week", "Empty or 0: no paid calls.")}
            {hasKey(now, form) ? (
              <Tick
                theme={theme}
                label="Replace the stored key"
                isOn={form.isNewKey}
                onChange={(isNewKey) => onChange({ ...form, isNewKey })}
              />
            ) : (
              <Text text="You type the key in the next step." variant="caption" />
            )}
          </>
        ) : null}
      </View>
      {notice}
      <Button
        label="Show what changes"
        emphasis="primary"
        state={isAsking ? "busy" : undefined}
        onPress={onNext}
      />
    </View>
  );
}

function Shown({ title, setup }: { title: string; setup: Setup }) {
  return (
    <Card title={title}>
      {describe(setup).map(([name, text]) => (
        <Fact key={name} name={name}>
          {text}
        </Fact>
      ))}
    </Card>
  );
}

function Review(props: {
  step: Extract<Step, { at: "review" }>;
  inUse: Setup;
  theme: Theme;
  notice: React.ReactNode;
  key_: React.Ref<KeyHandle>;
  onBack: () => void;
  onSave: () => void;
}) {
  const { step, inUse, theme, notice, key_, onBack, onSave } = props;
  const { change, plan, isSaving } = step;
  const { space } = theme;
  const isChecked = plan.checks.some(({ call }) => call !== "no_budget");
  const off = isSaving ? "disabled" : undefined;
  return (
    <View style={{ gap: space.l }}>
      <Text text="Nothing is saved yet. This is what your node says about the change." />
      <Shown title="New" setup={plan.after} />
      <Section title="What it does">
        <View style={{ gap: space.s }}>
          {effects(plan, inUse, change).map((text) => (
            <Text key={text} text={visible(text)} />
          ))}
        </View>
      </Section>
      {inUse.kind === "none" ? null : <Shown title="Now" setup={inUse} />}
      {isSame(inUse, plan.before) ? null : (
        <>
          <Text text="The files were changed since your node started. They say this, and it is not in use:" />
          <Shown title="In the files" setup={plan.before} />
        </>
      )}
      {change.cloud && change.cloud.key !== "keep" ? (
        <View style={{ gap: space.xs }}>
          <KeyField ref={key_} theme={theme} label={`Key of ${change.cloud.provider}`} />
          <Text
            text="It goes into the vault of your node, and only to this address. No window shows it again. After a failed try, type it again."
            variant="caption"
          />
        </View>
      ) : null}
      {notice}
      {isSaving ? (
        <View aria-live="polite">
          <Text
            text={`${isChecked ? "Checking with one small call. " : "Saving. "}This can take some minutes. If you close this window, your node goes on.`}
          />
        </View>
      ) : null}
      <View style={{ flexDirection: "row", gap: space.l }}>
        <Button label="Back" state={off} onPress={onBack} />
        <Button
          label={isChecked ? "Check and save" : "Save"}
          emphasis="primary"
          state={isSaving ? "busy" : undefined}
          onPress={onSave}
        />
      </View>
    </View>
  );
}

function Done(props: { step: Extract<Step, { at: "done" }>; theme: Theme; onAgain: () => void }) {
  const { step, theme, onAgain } = props;
  const { change, plan, unchecked } = step;
  const nameOf = (server: string) =>
    server === "local" ? "the model server on this computer" : (change.cloud?.provider ?? server);
  const answered = plan.checks.filter(({ server }) => !unchecked.includes(server));
  return (
    <View role="status" style={{ gap: theme.space.m }}>
      <Notice
        title="The new setup is in use"
        next={`${answered.map(({ server }) => `One small call to ${nameOf(server)} got an answer. `).join("")}You can close this window.`}
        theme={theme}
      />
      {change.cloud && change.cloud.key !== "keep" ? (
        <Text text={`The key of ${change.cloud.provider} is in the vault of your node.`} />
      ) : null}
      {unchecked.map((server) => (
        <Text
          key={server}
          text={`No call has checked ${nameOf(server)}. If a question fails, come back here.`}
        />
      ))}
      <Shown title="In use" setup={plan.after} />
      <Button label="Change something" onPress={onAgain} />
    </View>
  );
}
