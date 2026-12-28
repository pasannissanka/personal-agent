/**
 * @hn/spec-renderer: Renders surface/1 specs via the UI catalog.
 * Zone: client · Workstream: WS07 · Constraints: C-13, C-15, C-24, C-29
 * Architecture: docs/architecture/09-generated-ui.md
 */
export const PACKAGE_NAME = "@hn/spec-renderer" as const;

export { type Command, SurfaceView, type SurfaceViewProps } from "./surface-view";
