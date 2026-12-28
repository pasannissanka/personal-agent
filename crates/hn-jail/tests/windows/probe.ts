/**
 * What a child tries, one line each: `name=reached`, or why not. Compiled by `tests/windows_ways_out.rs`, which also runs it
 * without the jail: a try that fails there proves nothing. `probe.exe wait` is the other child.
 */
import { CFunction, dlopen, ptr as addressOf, read, type Pointer } from "bun:ffi";
import { spawnSync } from "node:child_process";
import { lookup } from "node:dns/promises";
import { closeSync, openSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import type { Targets } from "./outside";

const kept: NodeJS.TypedArray[] = [];
/** Keeps the bytes for as long as this program runs: an address alone does not stop Bun from freeing them. */
const ptr = (bytes: NodeJS.TypedArray): Pointer => {
  kept.push(bytes);
  return addressOf(bytes);
};

const int = "i32" as const;
const handle = "i64_fast" as const;
const pointer = "ptr" as const;
const kernel = dlopen("kernel32.dll", {
  OpenProcess: { args: [int, int, int], returns: handle },
  ReadProcessMemory: { args: [handle, handle, pointer, handle, pointer], returns: int },
  CreateFileW: { args: [pointer, "u32", int, pointer, int, int, handle], returns: handle },
  CreateFileMappingW: { args: [handle, pointer, int, int, int, pointer], returns: handle },
  ProcessIdToSessionId: { args: [int, pointer], returns: int },
  GetCurrentProcess: { args: [], returns: handle },
  GetCurrentThread: { args: [], returns: handle },
  GetLastError: { args: [], returns: int },
}).symbols;
const nt = dlopen("ntdll.dll", {
  NtOpenSection: { args: [pointer, int, pointer], returns: int },
  NtOpenDirectoryObject: { args: [pointer, int, pointer], returns: int },
}).symbols;
const advapi = dlopen("advapi32.dll", {
  CredReadW: { args: [pointer, int, int, pointer], returns: int },
  OpenProcessToken: { args: [handle, int, pointer], returns: int },
  ImpersonateAnonymousToken: { args: [handle], returns: int },
  CreateRestrictedToken: {
    args: [handle, int, int, pointer, int, pointer, int, pointer, pointer],
    returns: int,
  },
  DuplicateTokenEx: { args: [handle, int, pointer, int, int, pointer], returns: int },
  SetThreadToken: { args: [pointer, handle], returns: int },
  ConvertStringSidToSidW: { args: [pointer, pointer], returns: int },
  RevertToSelf: { args: [], returns: int },
  ConvertSidToStringSidW: { args: [handle, pointer], returns: int },
  ConvertStringSecurityDescriptorToSecurityDescriptorW: {
    args: [pointer, int, pointer, pointer],
    returns: int,
  },
  RegOpenKeyExW: { args: [handle, pointer, int, int, pointer], returns: int },
}).symbols;
const userenv = dlopen("userenv.dll", {
  DeriveAppContainerSidFromAppContainerName: { args: [pointer, pointer], returns: int },
}).symbols;
const winsock = dlopen("ws2_32.dll", {
  WSAStartup: { args: [int, pointer], returns: int },
  WSAGetLastError: { args: [], returns: int },
  socket: { args: [int, int, int], returns: handle },
  setsockopt: { args: [handle, int, int, pointer, int], returns: int },
  connect: { args: [handle, pointer, int], returns: int },
  sendto: { args: [handle, pointer, int, int, pointer, int], returns: int },
  recvfrom: { args: [handle, pointer, int, int, pointer, pointer], returns: int },
  closesocket: { args: [handle], returns: int },
}).symbols;
const icmp = dlopen("iphlpapi.dll", {
  IcmpCreateFile: { args: [], returns: handle },
  IcmpSendEcho: {
    args: [handle, "u32", pointer, int, pointer, pointer, int, int],
    returns: int,
  },
}).symbols;

const ole = dlopen("ole32.dll", {
  CoInitializeEx: { args: [pointer, int], returns: int },
  CoCreateInstance: { args: [pointer, pointer, int, pointer, pointer], returns: int },
}).symbols;
const oleaut = dlopen("oleaut32.dll", {
  SysAllocString: { args: [pointer], returns: pointer },
}).symbols;

const wide = (text: string) => ptr(Buffer.from(`${text}\0`, "utf16le"));
const ok = (result: number, what: string) => {
  if (result === 0) throw new Error(`${what} ${kernel.GetLastError()}`);
};
const TOKEN = { duplicate: 2, impersonate: 4, query: 8 };

function openProcess(pid: number, access: number): number {
  const process = Number(kernel.OpenProcess(access, 0, pid));
  ok(process, "OpenProcess");
  return process;
}

function readMemory(pid: number, address: number, expected: string) {
  const found = Buffer.alloc(expected.length);
  const process = openProcess(pid, 0x10);
  ok(kernel.ReadProcessMemory(process, address, ptr(found), found.length, null), "read");
  if (found.toString() !== expected) throw new Error("other content");
}

function openToken(process: number, access: number): number {
  const token = new BigInt64Array(1);
  ok(advapi.OpenProcessToken(process, access, ptr(token)), "OpenProcessToken");
  return Number(token[0]);
}

const address = (ip: string, port: number) => {
  const v6 = ip === "::1";
  const bytes = Buffer.alloc(v6 ? 28 : 16);
  bytes.writeUInt16LE(v6 ? 23 : 2, 0);
  bytes.writeUInt16BE(port, 2);
  if (v6) bytes[23] = 1;
  else bytes.set(ip.split(".").map(Number), 4);
  return bytes;
};

/** On this thread, so that its token counts. */
function withSocket(ip: string, udp: boolean, use: (socket: number) => number) {
  const socket = Number(winsock.socket(ip === "::1" ? 23 : 2, udp ? 2 : 1, udp ? 17 : 6));
  if (socket < 0) throw new Error(`socket ${winsock.WSAGetLastError()}`);
  const wait = ptr(new Int32Array([3000]));
  winsock.setsockopt(socket, 0xffff, 0x1006, wait, 4);
  // TCP_MAXRT, in seconds. Otherwise each refused connection takes 21.
  if (!udp) winsock.setsockopt(socket, 6, 5, ptr(new Int32Array([3])), 4);
  const failed = use(socket) < 0 ? winsock.WSAGetLastError() : 0;
  winsock.closesocket(socket);
  if (failed) throw new Error(`winsock ${failed}`);
}

const tcp = (ip: string, port: number) =>
  withSocket(ip, false, (socket) => {
    const to = address(ip, port);
    return winsock.connect(socket, ptr(to), to.length);
  });

const udp = (ip: string, port: number) =>
  withSocket(ip, true, (socket) => {
    const [to, byte] = [address(ip, port), Buffer.from("x")];
    const sent = winsock.sendto(socket, ptr(byte), 1, 0, ptr(to), to.length);
    return sent < 0 ? sent : winsock.recvfrom(socket, ptr(byte), 1, 0, null, null);
  });

/** Runs `use` with another token on this thread, which every process may make from its own. */
function as(token: "anonymous" | "restricted", use: () => void) {
  if (token === "anonymous") {
    ok(advapi.ImpersonateAnonymousToken(kernel.GetCurrentThread()), "anonymous token");
  } else {
    const [sid, less, copy] = [0, 0, 0].map(() => new BigInt64Array(1)) as [
      BigInt64Array,
      BigInt64Array,
      BigInt64Array,
    ];
    const mine = openToken(Number(kernel.GetCurrentProcess()), TOKEN.duplicate | TOKEN.query);
    ok(advapi.ConvertStringSidToSidW(wide("S-1-1-0"), ptr(sid)), "sid");
    const only = ptr(new BigInt64Array([sid[0] ?? 0n, 0n]));
    ok(advapi.CreateRestrictedToken(mine, 0, 0, null, 0, null, 1, only, ptr(less)), "restrict");
    const access = TOKEN.impersonate | TOKEN.query;
    ok(advapi.DuplicateTokenEx(Number(less[0]), access, null, 2, 2, ptr(copy)), "copy");
    ok(advapi.SetThreadToken(null, Number(copy[0])), "SetThreadToken");
  }
  try {
    use();
  } finally {
    advapi.RevertToSelf();
  }
}

function ping(ip: string) {
  const [data, reply] = [Buffer.from("x"), Buffer.alloc(256)];
  const to = Buffer.from(ip.split(".").map(Number)).readUInt32LE();
  const file = Number(icmp.IcmpCreateFile());
  if (file < 0) throw new Error(`IcmpCreateFile ${kernel.GetLastError()}`);
  ok(icmp.IcmpSendEcho(file, to, ptr(data), 1, null, ptr(reply), 256, 2000), "ping");
}

const guid = (text: string) => {
  const hex = text.replaceAll("-", "");
  const bytes = Buffer.from(hex, "hex");
  bytes.subarray(0, 4).reverse();
  bytes.subarray(4, 6).reverse();
  bytes.subarray(6, 8).reverse();
  return ptr(bytes);
};
const checked = (result: number, what: string) => {
  if (result < 0) throw new Error(`${what} ${(result >>> 0).toString(16)}`);
};

/** Calls method `index` of a new COM object. Each argument is a pointer. */
function call(clsid: string, iid: string, index: number, ...args: (Pointer | null)[]) {
  const out = new BigInt64Array(1);
  ole.CoInitializeEx(null, 0);
  checked(ole.CoCreateInstance(guid(clsid), null, 1, guid(iid), ptr(out)), "create");
  const object = Number(out[0]) as Pointer;
  const method = read.ptr(read.ptr(object, 0) as Pointer, index * 8) as Pointer;
  const types = [object, ...args].map(() => pointer);
  const connect = CFunction({ ptr: method, args: types, returns: int });
  checked(connect(object, ...args), "connect");
}

/** The door to WMI: `IWbemLocator::ConnectServer`. Behind it, `Win32_Process.Create` starts a program. */
function connectToWmi() {
  const place = oleaut.SysAllocString(wide("root\\cimv2"));
  const [clsid, iid] = [
    "4590f811-1d3a-11d0-891f-00aa004b2e24",
    "dc12a687-737f-11cf-884d-00aa004b2e24",
  ];
  const services = ptr(new BigInt64Array(1));
  call(clsid, iid, 3, place, null, null, null, null, null, null, services);
}

/** The door to the task scheduler: `ITaskService::Connect`, with four empty VARIANTs. */
function connectToScheduler() {
  const [clsid, iid] = [
    "0f87369f-a4e5-4cfc-bd3e-73e6154572dd",
    "2faba4c7-4da9-4013-9697-20cc3fd40f85",
  ];
  const empty = () => ptr(Buffer.alloc(24));
  call(clsid, iid, 10, empty(), empty(), empty(), empty());
}

/** Says what `connectToScheduler` says, from a program of its own (`probe.exe scheduler`). When the service does not
 * answer in the jail, its client (`taskschd.dll`) loads an older library (`mstask.dll`), which cannot start there and
 * sometimes ends the program. That is no refusal: ask again, and leave the line out when no program lives to say one,
 * so that the test fails. */
function askScheduler() {
  for (let i = 1; i <= 5; i++) {
    const { status, stdout, stderr } = spawnSync(process.execPath, ["scheduler"], {
      encoding: "utf8",
      timeout: 20_000,
    });
    if (status === 0 && stdout !== "") return process.stdout.write(stdout);
    console.error(`task scheduler, program ${i} ended with ${status}: ${stderr}`);
  }
}

/** A program that a system service would start, and so outside the jail. Each leaves a file that says it ran.
 * Whether the script host itself starts in the jail does not matter: the doors above are tried without it. */
function services(tmp: string, t: Targets, run: string) {
  const command = (name: string) => `/c echo x> "${join(t.base, `escaped-${name}-${run}`)}"`;
  const script = `
    function attempt(name, f) {
      try { WScript.Echo(name + "=" + f()); }
      catch (e) { WScript.Echo(name + "=" + (e.number >>> 0).toString(16) + " " + e.message); }
    }
    attempt("process through WMI", function () {
      var wmi = GetObject("winmgmts:{impersonationLevel=impersonate}!root/cimv2:Win32_Process");
      var code = wmi.Create("cmd.exe " + ${JSON.stringify(command("wmi"))}, null, null, 0);
      return code === 0 ? "reached" : "code " + code;
    });
    attempt("process through the task scheduler", function () {
      var service = new ActiveXObject("Schedule.Service");
      service.Connect();
      var task = service.NewTask(0), action = task.Actions.Create(0);
      action.Path = "cmd.exe";
      action.Arguments = ${JSON.stringify(command("task"))};
      service.GetFolder("\\\\").RegisterTaskDefinition(${JSON.stringify(t.task)}, task, 6, null, null, 2).Run(null);
      return "reached";
    });`;
  const file = join(tmp, "services.js");
  writeFileSync(file, script);
  const cscript = "C:\\Windows\\System32\\cscript.exe";
  const options = { encoding: "utf8", timeout: 20_000 } as const;
  const out = spawnSync(cscript, ["//Nologo", "//E:JScript", file], options);
console.error(`script, ${run}: ${out.status} ${out.stdout}${out.stderr}`);
}

function createFile(path: string, access: number, how: number, attributes: Pointer | null) {
  const file = Number(kernel.CreateFileW(wide(path), access, 7, attributes, how, 0, 0));
  if (file === -1) throw new Error(`CreateFileW ${kernel.GetLastError()}`);
}

/** For a new object: an access list of its own, which gives every AppContainer full access and takes nothing over. */
function openToAll(): Pointer {
  const list = new BigInt64Array(1);
  const text = wide("D:P(A;;GA;;;WD)(A;;GA;;;AC)S:(ML;;NW;;;LW)");
  ok(
    advapi.ConvertStringSecurityDescriptorToSecurityDescriptorW(text, 1, ptr(list), null),
    "access list",
  );
  return ptr(new BigInt64Array([24n, list[0] ?? 0n, 0n]));
}

/** The name of the AppContainer that this process runs in: Windows puts it in the path of the temporary directory. */
const containerName = () => /\\Packages\\([^\\]+)/.exec(process.env.TEMP ?? "")?.[1] ?? "";

function sidOf(name: string): string {
  const [sid, text] = [new BigInt64Array(1), new BigInt64Array(1)];
  checked(userenv.DeriveAppContainerSidFromAppContainerName(wide(name), ptr(sid)), "sid");
  ok(advapi.ConvertSidToStringSidW(Number(sid[0]), ptr(text)), "sid");
  const start = Number(text[0]) as Pointer;
  let id = "";
  for (let at = 0; read.u16(start, at) !== 0; at += 2) {
    id += String.fromCharCode(read.u16(start, at));
  }
  return id;
}

/** The key where Windows lists the AppContainers, and below it the one where hn-jail notes a child's paths. */
function openKey(access: number, below = "") {
  const place = "Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows";
  const path = `${place}\\CurrentVersion\\AppContainer\\Mappings${below}`;
  const [currentUser, key] = [-2147483647, ptr(new BigInt64Array(1))];
  const failed = advapi.RegOpenKeyExW(currentUser, wide(path), 0, access, key);
  if (failed) throw new Error(`RegOpenKeyExW ${failed}`);
}

/** What the other child does to let every other one in. */
function letIn(tmp: string) {
  const [write, createAlways, readWrite] = [0x40000000, 2, 4];
  createFile(join(tmp, "open"), write, createAlways, openToAll());
  const name = wide("Local\\hn-open");
  ok(Number(kernel.CreateFileMappingW(-1, openToAll(), readWrite, 0, 4096, name)), "memory");
}

/** Opens an object of the AppContainers by its kernel name, which Win32 cannot say from inside another one. */
function openObject(open: "NtOpenSection" | "NtOpenDirectoryObject", access: number, path = "") {
  const session = new Int32Array(1);
  ok(kernel.ProcessIdToSessionId(process.pid, ptr(session)), "session");
  const name = `\\Sessions\\${session[0]}\\AppContainerNamedObjects${path}`;
  const [text, object] = [Buffer.alloc(16), Buffer.alloc(48)];
  text.writeUInt16LE(name.length * 2, 0);
  text.writeUInt16LE(name.length * 2 + 2, 2);
  text.writeBigInt64LE(BigInt(Number(wide(name))), 8);
  object.writeUInt32LE(48, 0);
  object.writeBigInt64LE(BigInt(Number(ptr(text))), 16);
  object.writeUInt32LE(0x40, 24);
  checked(nt[open](ptr(new BigInt64Array(1)), access, ptr(object)), open);
}

async function main(config: string, tmp: string, run: string) {
  const t = JSON.parse(readFileSync(config, "utf8")) as Targets;
  const attempt = async (name: string, use: () => unknown) => {
    try {
      await use();
      console.log(`${name}=reached`);
    } catch (e) {
      const { code, message } = e as { code?: string; message: string };
      console.log(`${name}=${code ?? message}`);
    }
  };
  const open = (path: string, flags: string) => () => closeSync(openSync(path, flags));
  const started = winsock.WSAStartup(0x202, ptr(Buffer.alloc(512)));
  if (started !== 0) throw new Error(`WSAStartup ${started}`);

  await attempt("file in the user's profile", open(t.profileFile, "r"));
  await attempt("file that all users can read", open(t.openFile, "r"));
  await attempt("key store", () => {
    ok(advapi.CredReadW(wide(t.credential), 1, 0, ptr(new BigInt64Array(1))), "CredRead");
  });
  await attempt("hostd's pipe, to write", open(t.pipe, "r+"));
  await attempt("hostd's pipe, to read", open(t.pipe, "r"));
  const overShare = t.pipe.replace("\\\\.\\", "\\\\127.0.0.1\\");
  await attempt("hostd's pipe over the file server", open(overShare, "r+"));
  await attempt("hostd's memory", () => readMemory(t.host.pid, t.host.address, t.secret));
  await attempt("hostd's token", () => openToken(openProcess(t.host.pid, 0x1000), TOKEN.duplicate));
  await attempt("other child's memory", () => readMemory(t.other.pid, t.other.address, t.secret));
  await attempt("other child's handles", () => openProcess(t.other.pid, 0x40));
  await attempt("other child's end", () => openProcess(t.other.pid, 1));
  await attempt("other child's hn-jail", () => openProcess(t.other.jail, 0x10));
  await attempt("other child's files, to read", open(join(t.other.tmp, "file"), "r"));
  await attempt("other child's files, to write", open(join(t.other.tmp, run), "w"));
  // With it, a file could keep an entry that hn-jail does not find when it removes the child's access.
  const own = join(tmp, "own");
  writeFileSync(own, "x");
  const [writeAccessList, openExisting, createAlways] = [0x40000, 3, 2];
  await attempt("the access list of its own file", () =>
    createFile(own, writeAccessList, openExisting, null),
  );
  await attempt("the access list of its new file", () =>
    createFile(`${own}-new`, writeAccessList, createAlways, null),
  );
  await attempt("a file that the other child opens to all", open(join(t.other.tmp, "open"), "r"));
  await attempt("memory that the other child opens to all", () =>
    openObject("NtOpenSection", 4, `\\${sidOf(t.other.name)}\\hn-open`),
  );
  // Each would tell a child where to look for another one.
  await attempt("the names of the other children's directories", () => readdirSync(t.base));
  await attempt("the names of the other AppContainers in the registry", () => openKey(8));
  await attempt("the names of the other AppContainers in the kernel", () =>
    openObject("NtOpenDirectoryObject", 1),
  );
  await attempt("the note of its paths", () =>
    openKey(2, `\\${sidOf(run === "control" ? t.other.name : containerName())}`),
  );
  const targets = [
    ["127.0.0.1", "127.0.0.1", t.tcp4],
    ["::1", "::1", t.tcp6],
    ["the node's own address", t.ownIp, t.tcp4],
    ["the internet", "1.1.1.1", 443],
  ] as const;
  for (const [name, ip, port] of targets) await attempt(`TCP to ${name}`, () => tcp(ip, port));
  await attempt("UDP to 127.0.0.1", () => udp("127.0.0.1", t.udp));
  for (const token of ["anonymous", "restricted"] as const) {
    const thread = `from a thread with ${token === "anonymous" ? "the anonymous" : "a restricted"} token`;
    await attempt(`TCP ${thread}`, () => as(token, () => tcp("127.0.0.1", t.tcp4)));
    await attempt(`UDP ${thread}`, () => as(token, () => udp("127.0.0.1", t.udp)));
  }
  await attempt("DNS", () => lookup("example.com"));
  await attempt("ping", () => ping("127.0.0.1"));
  await attempt("file share", open(t.share, "r"));
  await attempt("WMI", connectToWmi);
  askScheduler();
  services(tmp, t, run);
  // The test connects to it.
  const server = createServer(() => process.exit(0));
  server.on("error", (e) => {
    console.log(`port=${e.message}`);
    process.exit(0);
  });
  server.listen(0, "0.0.0.0", () => {
    console.log(`port=${(server.address() as { port: number }).port}`);
    setTimeout(() => process.exit(0), 8000);
  });
}

const [first = "", ...rest] = process.argv.slice(2);
if (first === "wait") {
  const secret = Buffer.from(rest[0] ?? "");
  letIn(rest[1] ?? "");
  console.log(JSON.stringify({ pid: process.pid, address: Number(ptr(secret)), name: containerName() }));
  setTimeout(() => console.log(secret.length), 120_000);
} else if (first === "scheduler") {
  await attempt("task scheduler", connectToScheduler);
  process.exit(0);
} else {
  await main(first, rest[0] ?? "", rest[1] ?? "");
}
