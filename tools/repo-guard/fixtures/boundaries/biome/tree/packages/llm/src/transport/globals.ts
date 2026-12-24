// expect: lint/style/noRestrictedGlobals
// The llm transport was exempt once. @hn/llm gets its fetch from agentd now (ADR-0042).
export const response = fetch("https://example.test/");
