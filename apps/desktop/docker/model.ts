// The stand-in for a model server, for docker.test.ts. Runs in a container whose network hostd then shares.
import { serveModel } from "@hn/testkit";

const { port } = await serveModel({ answer: "The gym is at 15:30." });
console.log(port);
process.once("SIGTERM", () => process.exit(0));
