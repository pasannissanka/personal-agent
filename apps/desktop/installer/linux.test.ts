// The .deb on a clean machine (ADR-0054). HN_INSTALLERS is a folder with the package of a version and the one of the
// next. It changes the machine and the data of the user who runs it, so it runs only on a machine that is thrown away,
// with a systemd user session and sudo without a password.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { localRouting, runProgram, serveModel } from "@hn/testkit";
import { installersIn } from "../test/installers";
import { FIRST_SCREEN } from "./first-screen";

const folder = process.env.HN_INSTALLERS;

// The tests that get packages of Ubuntu have 15 minutes: its mirror is now and then very slow.
describe.skipIf(process.platform !== "linux" || !folder)("the .deb", () => {
  const root = "/usr/lib/homenode";
  const data = join(homedir(), ".homenode");
  const bus = `/run/user/${process.getuid?.()}`;
  const env = {
    ...(process.env as Record<string, string>),
    XDG_RUNTIME_DIR: bus,
    DBUS_SESSION_BUS_ADDRESS: `unix:path=${bus}/bus`,
    LC_ALL: "C.UTF-8",
  };
  let older: ReturnType<typeof installersIn>["older"];
  let newer: typeof older;
  let llm: Awaited<ReturnType<typeof serveModel>>;

  async function run(file: string, ...args: string[]) {
    const { code, out, err } = await runProgram(file, args, { env });
    return { code, said: `${out}${err}`.trim() };
  }
  async function must(file: string, ...args: string[]) {
    const { code, said } = await run(file, ...args);
    if (code !== 0) throw new Error(`${file} ${args.join(" ")}: ${code} ${said}`);
    return said;
  }
  const apt = (...args: string[]) => run("sudo", "apt-get", "-y", ...args);
  const show = (property: string) =>
    must("systemctl", "--user", "show", "-p", property, "--value", "homenode");
  const program = async () => fs.readlinkSync(`/proc/${await show("MainPID")}/exe`);
  const versions = () => fs.readdirSync(join(root, "versions")).sort();
  const key = () => fs.readFileSync(join(data, "node.db.key"), "utf8");
  const journal = async () =>
    (await run("journalctl", "--user", "-u", "homenode", "--no-pager", "-n100")).said;
  async function agentsCanStart() {
    for (const end = Date.now() + 60_000; ; await Bun.sleep(500)) {
      const { said } = await run("hn", "status");
      if (said.includes("agents: can start here")) return said;
      if (Date.now() > end) {
        throw new Error(`${said}\n${await journal()}`);
      }
    }
  }

  beforeAll(async () => {
    // Else this is not the machine for it.
    expect([fs.existsSync(root), fs.existsSync(data)]).toEqual([false, false]);
    ({ older, newer } = installersIn(folder ?? ""));
    llm = await serveModel({ answer: "The gym is at 15:30." });
    fs.mkdirSync(data, { mode: 0o700 });
    fs.writeFileSync(join(data, "model-routing.json"), JSON.stringify(localRouting()));
    // A runner has no keyring.
    const settings = { nodeKeyPlace: "file", llamaServerPort: llm.port };
    fs.writeFileSync(join(data, "settings.json"), JSON.stringify(settings));
  });
  afterAll(() => llm?.stop());

  test("puts the app and the node in place, and hostd runs for the one who installed it", async () => {
    const { code, said } = await apt("install", older.path);
    console.log(said);
    expect(code).toBe(0);
    expect(await agentsCanStart()).toContain("hostd: running");
    expect(await program()).toBe(`${root}/versions/${older.version}/hostd`);
    expect(await must("systemctl", "--user", "is-enabled", "homenode")).toBe("enabled");
    expect(await must("hn", "ask", "When is the gym?")).toContain("The gym is at 15:30.");
    expect(await must("ldd", "/usr/bin/hn-desktop")).not.toContain("not found");
  }, 900_000);

  test("the app opens and shows its first screen, with what the node says", async () => {
    // What a desktop has and a runner lacks. Not before the package, which has to bring what the app needs.
    const screen = ["xvfb", "dbus", "at-spi2-core", "python3-gi", "gir1.2-atspi-2.0"];
    expect((await apt("install", "--no-install-recommends", ...screen)).code).toBe(0);
    const look = ["/usr/bin/python3", join(import.meta.dir, "window.py")];
    const opened = await run("dbus-run-session", "--", "xvfb-run", "-a", ...look, FIRST_SCREEN);
    if (opened.code !== 0) console.log(await journal());
    // Only an answer of hostd brings it.
    expect(opened.said.split("\n")).toContain(FIRST_SCREEN);
    expect(opened.code).toBe(0);
  }, 900_000);

  test("C-07 all of the node belongs to root, and nobody else can write to it", async () => {
    const wrong = await must(
      "find",
      root,
      "!",
      "-type",
      "l",
      "(",
      "!",
      "-uid",
      "0",
      "-o",
      "-perm",
      "/022",
      ")",
    );
    expect(wrong).toBe("");
  });

  test("C-25 brings nothing but what we put into it", async () => {
    const files = (await must("dpkg", "-L", "home-node")).split("\n").filter((path) => {
      return !fs.lstatSync(path).isDirectory();
    });
    const ours =
      /^\/usr\/(lib\/homenode\/|bin\/hn-desktop$|lib\/systemd\/user\/homenode\.service$|share\/(doc\/home-node\/licences|icons\/hicolor)\/|share\/applications\/Home Node\.desktop$)/;
    expect(files.filter((path) => !ours.test(path))).toEqual([]);
  });

  test("versions before the last one go only when that one is good for every user", async () => {
    const script = "/var/lib/dpkg/info/home-node.postinst";
    const others = ["0.0.0-alpha.1", "0.0.0-alpha.2"];
    for (const version of others) {
      await must(
        "sudo",
        "cp",
        "-a",
        `${root}/versions/${older.version}`,
        `${root}/versions/${version}`,
      );
    }
    const marks = join(data, "version-marks");
    expect(fs.readFileSync(marks, "utf8")).toBe(`${older.version} good\n`);
    fs.appendFileSync(marks, `${others[1]} starts 1\n`);
    await must("sudo", script, "configure");
    expect(versions()).toEqual([...others, older.version].sort());
    fs.appendFileSync(marks, `${others[1]} good\n`);
    await must("sudo", script, "configure");
    expect(versions()).toEqual([others[1] ?? "", older.version].sort());
    fs.writeFileSync(marks, `${older.version} good\n`);
    await must("systemctl", "--user", "restart", "homenode");
    await agentsCanStart();
  }, 300_000);

  test("a newer version goes beside the old one, and hostd goes on until its next start", async () => {
    const [pid, before] = [await show("MainPID"), key()];
    const { code, said } = await apt("install", newer.path);
    expect([code, said]).toEqual([0, expect.stringContaining("The version before it stays")]);
    expect(versions()).toEqual([older.version, newer.version]);
    expect(await show("MainPID")).toBe(pid);
    // The folder that hostd runs from is whole. Its new children come from it too.
    await must(
      "sh",
      "-c",
      `cd ${root}/versions/${older.version} && test -x hostd && test -x agentd && test -f manifest.json`,
    );
    expect(await must("hn", "ask", "When is the gym?")).toContain("The gym is at 15:30.");
    await must("systemctl", "--user", "restart", "homenode");
    await agentsCanStart();
    expect(await program()).toBe(`${root}/versions/${newer.version}/hostd`);
    expect(key()).toBe(before);
  }, 300_000);

  test("an older version is refused, and the newer one goes on", async () => {
    const pid = await show("MainPID");
    const { code, said } = await apt("install", "--allow-downgrades", older.path);
    expect(code).not.toBe(0);
    expect(said).toContain(
      `Home Node ${newer.version} is installed, which is newer than ${older.version}`,
    );
    const known = await must("dpkg", "-s", "home-node");
    expect(known).toContain("Status: install ok installed");
    expect(known).toContain(`Version: ${newer.version}`);
    expect(versions()).toEqual([older.version, newer.version]);
    expect(await show("MainPID")).toBe(pid);
    await agentsCanStart();
  }, 300_000);

  test("C-07 C-25 a damaged package is refused, and the version that runs stays", async () => {
    const file = `${root}/package/${newer.version}/agentd`;
    await must("sudo", "cp", "--remove-destination", "/bin/true", file);
    const script = "/var/lib/dpkg/info/home-node.postinst";
    const { code, said } = await run("sudo", script, "configure");
    expect([code, said]).toEqual([1, expect.stringContaining("the package is damaged")]);
    expect(versions()).toEqual([older.version, newer.version]);
    expect((await run("cmp", "-s", file, `${root}/versions/${newer.version}/agentd`)).code).toBe(1);
  });

  test("removing it stops hostd, takes the programs away and keeps the data", async () => {
    const [pid, before] = [await show("MainPID"), key()];
    const { code, said } = await apt("remove", "home-node");
    expect([code, said]).toEqual([0, expect.stringContaining("Its data stays")]);
    expect(said).toContain("~/.homenode");
    expect(fs.existsSync(`/proc/${pid}`)).toBe(false);
    const unit = "/usr/lib/systemd/user/homenode.service";
    const left = [root, unit, "/usr/bin/hn", "/usr/bin/hn-desktop", "/etc/apparmor.d/homenode"];
    expect(left.filter((path) => fs.lstatSync(path, { throwIfNoEntry: false }))).toEqual([]);
    expect(await show("LoadState")).toBe("not-found");
    expect(key()).toBe(before);
    expect(fs.existsSync(join(data, "node.db"))).toBe(true);
  }, 300_000);
});
