// expect: none
// Second half of the cycle in cycle-a.ts. dependency-cruiser reports a cycle once, from the first
// module it reaches (cycle-a.ts), so this file carries no violation of its own.
import "./cycle-a.ts";
