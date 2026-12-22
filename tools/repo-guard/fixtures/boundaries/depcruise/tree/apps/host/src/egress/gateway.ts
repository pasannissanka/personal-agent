// expect: none
// Control: apps/host/src/egress is the only host dir that may import network modules (C-03).
import "node:https";
import "node:net";
