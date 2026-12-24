# @hn/pack-format

Pure pack codec (Claude Code plugin layout); no I/O.

Zone: runtime · Workstream: WS05 · Status: v0

- `decodePack(files)` reads a map of path to text into a `Pack`, and lists the files that are not part of the layout.
- `encodePack(pack)` writes it back. `decode(encode(x))` equals `x`, or it throws `pack.not_encodable`.
- `compilePack(pack, { author, sha256 })` makes draft registry objects that `@hn/validate` accepts. Their bodies are not
  specified until P4, and until then a pack with hooks or MCP servers is refused.
- Errors are `PackError` with a `pack.*` code and the file's path.

Not here yet: importing Pi's `package.json`, skill files that are not text, and the `tools/codegen` step that writes the
core pack's JSON for the host (ADR-0016).

See [AGENTS.md](AGENTS.md) for boundaries and invariants.
