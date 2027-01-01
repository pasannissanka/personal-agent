# @hn/client

The Home Node client: one Expo app for the desktop window, the web and the phones. Now it is the page in the window of `apps/desktop`: Today, Ask, Approvals and Settings.

Zone: client · Workstream: WS08 · Status: web export only, no phone build.

```sh
pnpm --filter @hn/client build            # dist/web/, the page, and dist/web.js.map, which does not ship
cargo run -p hn-desktop --features app    # the app with this page; build the page first
```

- `src/main.tsx` starts it, and `src/app.tsx` is the frame with the four places.
- `src/bridge.ts` asks hostd through the app and hears the events of runs. `src/node.tsx` says what is wrong when there is no connection. In a browser there is no app, so there is no bridge.
- `src/today/` is the screen Today. `day.ts` holds the surface that hostd gave last, and knows when to read it again. `today.tsx` checks it and gives it to `@hn/spec-renderer`; it has no layout of its own.
- `src/ask/` is the screen Ask. `talk.ts` holds the conversation, and reads it from hostd again after each event, so nothing is lost with the window or the connection. `words.ts` has what the screen says, with a next step for each trouble. `conversations.tsx` is the list behind its button Conversations, and `past.ts` holds it: it finds one by the words of its first question, and deletes one at a time, after a question. `false-node.ts` is a node for the tests.
- `src/approvals/` is the screen Approvals. `desk.ts` holds what waits and sends each yes or no. It reads the list again before a yes, keeps every call in its place while the user looks, and takes no press right after something moved. `lists.ts` reads a list of hostd to its end.
- `src/settings/` is the screen Settings. `facts.ts` holds what the node says about itself, and reads it again every 30 seconds while the user looks. It promotes and discards one note at a time; agents and rules are read-only. `words.ts` says what they may do, and nothing of an agent or a rule that it cannot read whole. `src/shown.tsx` draws a fact and exact text, for Approvals too.
- `src/setup/` is the page of the small window that changes the models, the key and the budgets ([ADR-0055](../../docs/adr/README.md#adr-0055)). `form.ts` makes the change from the fields, `setup.tsx` asks hostd what it would do and then to make it, and `words.ts` says it. The key stays in its field until it is sent, and is in no state or store (C-21). `build.sh` gives this page its HTML file; the script is the same, and `main.tsx` tells them apart.
- `public/` holds the HTML and CSS files, and the page of the About window. The window allows no inline style, so Expo's own reset is the file `app.css` here.
- React, React Native and Expo change together: Expo's SDK decides their versions (`pnpm-workspace.yaml`).

See [AGENTS.md](AGENTS.md) for boundaries and invariants.
