/** Starts the app in the page. Not with `expo` itself, which would bring its code for phones along. */
import { createRoot } from "react-dom/client";
import { App } from "./app";
import { findBridge } from "./bridge";

const root = document.getElementById("root");
if (!root) throw new Error("the page has no root");
createRoot(root).render(<App bridge={findBridge()} />);
