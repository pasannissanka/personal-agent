import type { UiComponentName, UiGap, UiState, UiTextVariant, UiTone } from "@hn/spec-schema";
import type { Theme } from "@hn/tokens";
import { Children, type ComponentType, type ReactNode, useState } from "react";
import { Text as NativeText, Pressable, type TextStyle, View } from "react-native";
import { Titled, useLook, useTitle } from "./theme";

/** What every component with data can say about it. `asOf` is the time of old data, already as text. */
interface DataProps {
  state?: UiState | undefined;
  asOf?: string | undefined;
}

const typeStyle = (theme: Theme, name: keyof Theme["type"]["style"]): TextStyle => {
  const { size, line, weight } = theme.type.style[name];
  return {
    fontFamily: theme.type.family.text,
    fontSize: size,
    lineHeight: line,
    fontWeight: weight,
  };
};
const textColor = (theme: Theme, tone: UiTone) =>
  tone === "neutral" ? theme.color.text.primary : theme.color.text[tone];

/** Small words under or beside the content. */
function Note({ children, tone }: { children: string; tone?: UiTone }) {
  const { theme } = useLook();
  const color = tone ? textColor(theme, tone) : theme.color.text.secondary;
  return <NativeText style={[typeStyle(theme, "caption"), { color }]}>{children}</NativeText>;
}

function Age({ state, asOf }: DataProps) {
  const { words } = useLook();
  return state === "stale" && asOf !== undefined ? <Note>{words.asOf(asOf)}</Note> : null;
}

/** Data as plain text, or the words for data that is not there. */
function Value(props: {
  text: string;
  state: UiState | undefined;
  style: TextStyle;
  role?: "heading";
}) {
  const { theme, words } = useLook();
  const { text, state, style, role } = props;
  if (state === "missing") {
    return (
      <NativeText style={[style, { color: theme.color.text.secondary }]}>
        {words.missing}
      </NativeText>
    );
  }
  return (
    <NativeText style={style} {...(role ? { role } : {})}>
      {text}
    </NativeText>
  );
}

/** Only places its children, so it says nothing to a screen reader. */
export function Stack({ gap = "m", children }: { gap?: UiGap; children?: ReactNode }) {
  const { theme } = useLook();
  return <View style={{ gap: theme.space[gap] }}>{children}</View>;
}

export function Section({ title, children }: { title: string; children?: ReactNode }) {
  const { theme } = useLook();
  const style = { ...typeStyle(theme, "heading"), color: theme.color.text.primary };
  return (
    <View role="region" aria-label={title} style={{ gap: theme.space.m }}>
      <NativeText role="heading" style={style}>
        {title}
      </NativeText>
      <Titled title={title}>{children}</Titled>
    </View>
  );
}

export interface CardProps extends DataProps {
  title?: string | undefined;
  tone?: UiTone;
  children?: ReactNode;
}

export function Card({ title, tone = "neutral", state, asOf, children }: CardProps) {
  const { theme, words } = useLook();
  const { color, space, radius, size } = theme;
  const name = state === "missing" ? words.missing : title;
  return (
    <View
      role="group"
      aria-label={name}
      style={{
        gap: space.s,
        padding: space.m,
        backgroundColor: color.surface.card,
        borderColor: color.line.divider,
        borderWidth: size.line,
        borderRadius: radius.m,
        ...(tone === "neutral"
          ? {}
          : { borderLeftColor: color.fill[tone], borderLeftWidth: size.mark }),
      }}
    >
      {name === undefined ? null : (
        <Value
          role="heading"
          text={name}
          state={state}
          style={{ ...typeStyle(theme, "heading"), color: textColor(theme, tone) }}
        />
      )}
      <Age state={state} asOf={asOf} />
      <Titled title={name}>{children}</Titled>
    </View>
  );
}

interface RowsProps extends DataProps {
  empty: string;
  /** How many rows are not shown. */
  more?: number;
}

/** A list with its rows, or the words for none. */
function Rows({ empty, more = 0, state, asOf, children }: RowsProps & { children: ReactNode[] }) {
  const { theme, words } = useLook();
  const title = useTitle();
  const style = { ...typeStyle(theme, "body"), color: theme.color.text.secondary };
  const bare = state === "missing" ? words.missing : state === "empty" ? empty : undefined;
  return (
    <View style={{ gap: theme.space.s }}>
      {bare === undefined ? (
        <View role="list" aria-label={title} style={{ gap: theme.space.s }}>
          {children}
        </View>
      ) : (
        <NativeText style={style}>{bare}</NativeText>
      )}
      {more > 0 ? <Note>{words.more(more)}</Note> : null}
      <Age state={asOf === undefined ? state : "stale"} asOf={asOf} />
    </View>
  );
}

/** Each child is one row. */
export function List({ children, ...rest }: RowsProps & { children?: ReactNode }) {
  return (
    <Rows {...rest}>
      {Children.map(children, (row) => <View role="listitem">{row}</View>) ?? []}
    </Rows>
  );
}

export interface AgendaProps extends RowsProps {
  items: readonly {
    key: string;
    start?: string | undefined;
    end?: string | undefined;
    title?: string | undefined;
  }[];
}

export function Agenda({ items, ...rest }: AgendaProps) {
  const { theme, words } = useLook();
  const { color, space, size } = theme;
  return (
    <Rows {...rest}>
      {items.map(({ key, start, end, title }) => (
        <View
          key={key}
          role="listitem"
          style={{
            paddingLeft: space.m,
            borderLeftColor: color.fill.accent,
            borderLeftWidth: size.mark,
          }}
        >
          {start === undefined ? null : (
            <Note>{end === undefined ? start : `${start}–${end}`}</Note>
          )}
          <NativeText style={{ ...typeStyle(theme, "body"), color: color.text.primary }}>
            {title ?? words.missing}
          </NativeText>
        </View>
      ))}
    </Rows>
  );
}

export interface TextProps extends DataProps {
  text: string;
  variant?: UiTextVariant;
  tone?: UiTone;
}

export function Text({ text, variant = "body", tone = "neutral", state, asOf }: TextProps) {
  const { theme } = useLook();
  const isHeading = variant === "title" || variant === "heading";
  const style = { ...typeStyle(theme, variant), color: textColor(theme, tone) };
  return (
    <View>
      <Value text={text} state={state} style={style} {...(isHeading ? { role: "heading" } : {})} />
      <Age state={state} asOf={asOf} />
    </View>
  );
}

export function Badge({ text, tone = "neutral", state, asOf }: Omit<TextProps, "variant">) {
  const { theme } = useLook();
  const { color, space, radius } = theme;
  if (state === "missing") return <Text text={text} variant="label" state={state} />;
  return (
    <View style={{ alignItems: "flex-start" }}>
      <View
        style={{
          backgroundColor: color.fill[tone],
          borderRadius: radius.full,
          paddingHorizontal: space.s,
          paddingVertical: space.xs,
        }}
      >
        <NativeText style={{ ...typeStyle(theme, "label"), color: color.onFill[tone] }}>
          {text}
        </NativeText>
      </View>
      <Age state={state} asOf={asOf} />
    </View>
  );
}

export interface StatProps extends DataProps {
  label: string;
  value: string;
  unit?: string | undefined;
  tone?: UiTone;
}

export function Stat({ label, value, unit, tone = "neutral", state, asOf }: StatProps) {
  const { theme } = useLook();
  // A value that is not there is a remark, not a figure.
  const style = typeStyle(theme, state === "missing" ? "body" : "figure");
  return (
    <View role="group" aria-label={label}>
      <Note>{label}</Note>
      <View
        style={{
          flexDirection: "row",
          alignItems: "baseline",
          flexWrap: "wrap",
          gap: theme.space.xs,
        }}
      >
        <Value text={value} state={state} style={{ ...style, color: textColor(theme, tone) }} />
        {unit === undefined || state === "missing" ? null : <Note>{unit}</Note>}
      </View>
      <Age state={state} asOf={asOf} />
    </View>
  );
}

export interface ProgressProps extends DataProps {
  label: string;
  value: number;
  max: number;
  /** The two numbers as text, such as `45 / 120`. */
  text: string;
  tone?: UiTone;
}

export function Progress({
  label,
  value,
  max,
  text,
  tone = "neutral",
  state,
  asOf,
}: ProgressProps) {
  const { theme, words } = useLook();
  const { color, space, radius, size } = theme;
  const missing = state === "missing" || !(max > 0);
  // More than all of it fills the bar. The text says how much more.
  const now = missing ? 0 : Math.min(Math.max(value, 0), max);
  return (
    <View style={{ gap: space.xs }}>
      <View
        style={{
          flexDirection: "row",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: space.s,
        }}
      >
        <NativeText style={{ ...typeStyle(theme, "label"), color: color.text.primary }}>
          {label}
        </NativeText>
        <Note>{missing ? words.missing : text}</Note>
      </View>
      <View
        role="progressbar"
        aria-label={label}
        aria-valuetext={missing ? words.missing : text}
        {...(missing ? {} : { "aria-valuemin": 0, "aria-valuemax": max, "aria-valuenow": now })}
        style={{
          flexDirection: "row",
          height: size.bar,
          borderRadius: radius.full,
          borderWidth: size.line,
          borderColor: color.line.control,
          overflow: "hidden",
        }}
      >
        <View
          style={{ flex: now, backgroundColor: color.fill[tone === "neutral" ? "accent" : tone] }}
        />
        <View style={{ flex: missing ? 1 : max - now }} />
      </View>
      <Age state={state} asOf={asOf} />
    </View>
  );
}

export interface ButtonProps {
  label: string;
  emphasis?: "primary" | "secondary" | "quiet";
  state?: UiState | undefined;
  onPress: () => void;
}

export function Button({ label, emphasis = "secondary", state, onPress }: ButtonProps) {
  const { theme, words } = useLook();
  const { color, space, radius, size } = theme;
  const [focused, setFocused] = useState(false);
  const off = state === "busy" || state === "disabled";
  const look = off
    ? { fill: color.surface.well, text: color.text.secondary, line: color.line.divider }
    : {
        primary: { fill: color.fill.accent, text: color.onFill.accent, line: color.fill.accent },
        secondary: { fill: color.surface.card, text: color.text.accent, line: color.line.control },
        quiet: { fill: undefined, text: color.text.accent, line: undefined },
      }[emphasis];
  return (
    <View style={{ alignItems: "flex-start", gap: space.xs }}>
      <Pressable
        role="button"
        aria-label={label}
        aria-busy={state === "busy"}
        aria-disabled={off}
        disabled={off}
        onPress={onPress}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={{
          minHeight: size.touch,
          justifyContent: "center",
          paddingHorizontal: space.m,
          borderRadius: radius.s,
          borderWidth: size.line,
          borderColor: look.line ?? "transparent",
          ...(look.fill === undefined ? {} : { backgroundColor: look.fill }),
          ...(focused
            ? {
                outlineColor: color.line.focus,
                outlineOffset: size.mark,
                outlineStyle: "solid",
                outlineWidth: size.mark,
              }
            : {}),
        }}
      >
        <NativeText style={{ ...typeStyle(theme, "label"), color: look.text }}>{label}</NativeText>
      </Pressable>
      {state === "busy" ? <Note>{words.busy}</Note> : null}
      {state === "failed" ? <Note tone="danger">{words.failed}</Note> : null}
    </View>
  );
}

/** Every component of the catalog that this client can draw, by its name there. */
export const COMPONENTS = {
  Stack,
  Section,
  Card,
  List,
  Text,
  Badge,
  Stat,
  Progress,
  Agenda,
  Button,
  // biome-ignore lint/suspicious/noExplicitAny: each has its own props; this only checks the names
} as const satisfies Record<UiComponentName, ComponentType<any>>;
