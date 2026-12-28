import { type Drawn, formatValue, type Region, type Resolved } from "@hn/spec-runtime";
import {
  Agenda,
  Badge,
  Button,
  Card,
  List,
  Progress,
  Section,
  Stack,
  Stat,
  Text,
  Themed,
  type Words,
} from "@hn/ui-catalog";
import { Component, type ReactNode } from "react";

/** What the user pressed. A request, not a permission: hostd looks up the command and its risk (C-13). */
export interface Command {
  /** Of the button, for `buttons`. */
  key: string;
  command: string;
  args: Record<string, string | number | boolean>;
}

export interface SurfaceViewProps {
  surface: Extract<Resolved, { ok: true }>;
  theme: "light" | "dark";
  region: Region;
  onCommand: (command: Command) => void;
  /** Commands that run or did not run, by the key of their button. */
  buttons?: Readonly<Record<string, "busy" | "failed">>;
  words?: Words;
  /** Stands in the place of a component that cannot be drawn. */
  notice?: string;
}

const NOTICE = "This part cannot be shown.";

/** Draw a resolved surface. It runs nothing: a press goes to `onCommand`, and all data is plain text (C-15, C-29). */
export function SurfaceView(props: SurfaceViewProps) {
  const { surface, theme, words, notice = NOTICE, ...rest } = props;
  return (
    <Themed name={theme} {...(words ? { words } : {})}>
      <Stack gap="l">
        <Text text={surface.title} variant="title" />
        <Node node={surface.root} notice={notice} {...rest} />
      </Stack>
    </Themed>
  );
}

type NodeProps = Pick<SurfaceViewProps, "region" | "onCommand" | "buttons"> & {
  node: Drawn;
  notice: string;
};

/** One component. If it fails, a notice takes its place and everything around it stays. */
class Node extends Component<NodeProps, { failed: Drawn | undefined }> {
  override state = { failed: undefined as Drawn | undefined };

  static getDerivedStateFromError() {
    return { failed: FAILED };
  }

  /** New data gets a new try. */
  static getDerivedStateFromProps({ node }: NodeProps, { failed }: { failed: Drawn | undefined }) {
    if (failed === FAILED) return { failed: node };
    return failed !== undefined && failed !== node ? { failed: undefined } : null;
  }

  override render(): ReactNode {
    if (this.state.failed) return <Text text={this.props.notice} variant="caption" />;
    return <Draw {...this.props} />;
  }
}
/** Marks a failure until the next step, which notes the node that failed. */
const FAILED = {} as Drawn;

function Draw(props: NodeProps) {
  const { node, region, onCommand, buttons = {} } = props;
  const inside = (children: readonly Drawn[]) =>
    children.map((child) => <Node {...props} key={child.key} node={child} />);
  const data = { state: node.state, asOf: timeOf(node.staleSince, region) };
  switch (node.component) {
    case "Stack":
      return <Stack gap={node.gap}>{inside(node.children)}</Stack>;
    case "Section":
      return <Section title={node.title}>{inside(node.children)}</Section>;
    case "Card":
      return (
        <Card title={node.title} tone={node.tone} {...data}>
          {inside(node.children)}
        </Card>
      );
    case "List":
      return (
        <List empty={node.empty} more={node.more} {...data}>
          {inside(node.children)}
        </List>
      );
    case "Text":
      return <Text text={node.text} variant={node.variant} tone={node.tone} {...data} />;
    case "Badge":
      return <Badge text={node.text} tone={node.tone} {...data} />;
    case "Stat":
      return (
        <Stat label={node.label} value={node.value} unit={node.unit} tone={node.tone} {...data} />
      );
    case "Progress": {
      const number = (value: number) => formatValue(value, "number", region) ?? "";
      const text = `${number(node.value)} / ${number(node.max)}`;
      const { label, value, max, tone } = node;
      return <Progress label={label} value={value} max={max} text={text} tone={tone} {...data} />;
    }
    case "Agenda":
      return <Agenda items={node.items} empty={node.empty} more={node.more} {...data} />;
    case "Button": {
      const { key, command, args, label, emphasis } = node;
      const running = Object.hasOwn(buttons, key) ? buttons[key] : undefined;
      return (
        <Button
          label={label}
          emphasis={emphasis}
          // A button that cannot run stays so, whatever ran before.
          state={node.state === "ready" ? (running ?? "ready") : node.state}
          onPress={() => onCommand({ key, command, args })}
        />
      );
    }
  }
}

/** With the date: the time alone would make yesterday's data look like today's. */
function timeOf(since: string | undefined, region: Region): string | undefined {
  if (since === undefined) return undefined;
  const parts = [formatValue(since, "date", region), formatValue(since, "time", region)];
  return parts.every((part) => part !== undefined) ? parts.join(" ") : since;
}
