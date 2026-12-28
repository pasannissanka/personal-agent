/**
 * @hn/ui-catalog: Concrete UI components implementing the catalog.
 * Zone: client · Workstream: WS07 · Constraints: C-13, C-15, C-24
 * Architecture: docs/architecture/09-generated-ui.md
 */
export const PACKAGE_NAME = "@hn/ui-catalog" as const;

export {
  Agenda,
  type AgendaProps,
  Badge,
  Button,
  type ButtonProps,
  Card,
  type CardProps,
  COMPONENTS,
  List,
  Progress,
  type ProgressProps,
  Section,
  Stack,
  Stat,
  type StatProps,
  Text,
  type TextProps,
} from "./components";
export { ENGLISH, Themed, type Words } from "./theme";
