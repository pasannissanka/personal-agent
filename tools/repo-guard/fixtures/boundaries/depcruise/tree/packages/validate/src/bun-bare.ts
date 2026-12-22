// expect: C-24-shared-no-platform
// Bare "bun" is registered as a core module (builtInModules.add), so the core-type rule matches it.
import "bun";
