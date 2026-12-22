// expect: none
// Control: packages/llm/src/transport targets the host /llm proxy and is exempt from C-03.
import "node:http";
import "undici";
