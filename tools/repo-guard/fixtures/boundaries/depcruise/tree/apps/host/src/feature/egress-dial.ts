// expect: C-03-egress-entry-only
// Past the entry of the egress module, where a request would go out without the audit log.
import "../egress/gateway.ts";
