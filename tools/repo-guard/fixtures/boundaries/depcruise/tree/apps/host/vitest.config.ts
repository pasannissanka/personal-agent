// expect: none
// Control: a tool config file may import npm dev tools (C-05) and @hn/config presets (C-24-config-presets-only).
import "left-pad";
import "../../packages/config/src/index.ts";
