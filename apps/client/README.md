# @hn/client

The Home Node client: one Expo app for the desktop window, the web and the phones. Now it is the page in the window of `apps/desktop`: Today, Ask, Approvals and Settings, each still empty.

Zone: client · Workstream: WS08 · Status: web export only, no phone build.

```sh
pnpm --filter @hn/client build            # dist/web/, the page, and dist/web.js.map, which does not ship
cargo run -p hn-desktop --features app    # the app with this page; build the page first
```

- `src/main.tsx` starts it, and `src/app.tsx` is the frame with the four places.
- `src/bridge.ts` asks hostd through the app and hears the events of runs. `src/node.tsx` says what is wrong when there is no connection. In a browser there is no app, so there is no bridge.
- `public/` holds the HTML and CSS files, and the page of the About window. The window allows no inline style, so Expo's own reset is the file `app.css` here.
- React, React Native and Expo change together: Expo's SDK decides their versions (`pnpm-workspace.yaml`).

See [AGENTS.md](AGENTS.md) for boundaries and invariants.
