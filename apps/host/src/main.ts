// Entry stub for @hn/host. Not imported by tests.
import { selfTest } from "./store/self-test";

if (process.argv[2] === "self-test") {
  await selfTest();
  console.log("hostd self-test: ok");
} else {
  console.log("hostd stub");
}
