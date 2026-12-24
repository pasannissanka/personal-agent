// expect: C-03-runtime-net-only-in-transport
// The llm transport was exempt once. @hn/llm gets its fetch from agentd now (ADR-0042).
import "node:http";
