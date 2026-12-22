// expect: C-30-host-no-untrusted-parsers, C-05-host-deps-allowlist
// A src/test/ dir is product code: no test exemption from C-30 or C-05.
import "js-yaml";
