// expect: none
// c-ids: C-26
// Control: the agentd entrypoint is exempt from noConsole (startup output before @hn/log exists).
console.log("fixture");
