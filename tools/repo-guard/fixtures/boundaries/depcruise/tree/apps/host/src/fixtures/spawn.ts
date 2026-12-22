// expect: C-06-spawn-only-in-launcher
// A src/fixtures/ dir is product code: no test exemption from C-06.
import "node:child_process";
