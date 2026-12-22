// expect: lint/suspicious/noConsole
// Only the entrypoint apps/agentd/src/main.ts is exempt; a nested main.ts is not.
console.log("fixture");
