/** Starts the app in the page. Not with `expo` itself, which would bring its code for phones along. */
import { createRoot } from "react-dom/client";
import { App } from "./app";
import { findBridge } from "./bridge";

const root = document.getElementById("root");
if (!root) throw new Error("the page has no root");
// React would print an error that a surface has caught, and it can hold what the user wrote (C-26). The screen says it.
createRoot(root, { onCaughtError: () => {} }).render(<App bridge={findBridge()} />);
