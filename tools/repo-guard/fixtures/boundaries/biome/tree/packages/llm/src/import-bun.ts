// expect: lint/style/noRestrictedImports
// The runtime zone never imports Bun APIs (C-01, C-03, C-06).
import { connect } from "bun";

export const socket = connect;
