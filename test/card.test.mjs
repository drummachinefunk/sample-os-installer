// card.js against an in-memory stand-in for the File System Access handles, with the real zip.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { scan, apply, verify } from "../js/card.js";
import { unzip, sha256 } from "../js/unzip.js";
import { readPackage, readSampleBoot, plan, planRemove } from "../js/plan.js";

const err = (name) => Object.assign(new Error(name), { name });

class FileH {
  kind = "file";
  constructor(name, bytes = new Uint8Array()) { this.name = name; this.bytes = bytes; }
  async getFile() {
    const b = this.bytes;
    return { size: b.length, text: async () => new TextDecoder().decode(b), arrayBuffer: async () => b.slice().buffer };
  }
  async createWritable() {
    let next = new Uint8Array();
    return {
      write: async (bytes) => { next = new Uint8Array(bytes); },
      close: async () => { // committed whole, as the swap file is
        this.bytes = next;
        // macOS on exFAT: Chrome's tags land in a "._" twin
        if (this.parent?.mac && !this.name.startsWith("._")) this.parent.kids.set(`._${this.name}`, new FileH(`._${this.name}`, new Uint8Array(4096)));
      },
      abort: async () => {},
    };
  }
}

class DirH {
  kind = "directory";
  constructor(name, mac = false) { this.name = name; this.kids = new Map(); this.mac = mac; }
  async *entries() { yield* this.kids.entries(); }
  #get(name, kind, create) {
    const h = this.kids.get(name);
    if (h) { if (h.kind !== kind) throw err("TypeMismatchError"); return h; }
    if (!create) throw err("NotFoundError");
    const made = kind === "file" ? new FileH(name) : new DirH(name, this.mac);
    made.parent = this;
    this.kids.set(name, made);
    return made;
  }
  async getFileHandle(n, o = {}) { return this.#get(n, "file", o.create); }
  async getDirectoryHandle(n, o = {}) { return this.#get(n, "directory", o.create); }
  #drop(n) {
    this.kids.delete(n);
    if (this.mac) this.kids.delete(`._${n}`); // macOS deletes the twin with its file
  }
  async removeEntry(n, o = {}) {
    const h = this.kids.get(n);
    if (!h) throw err("NotFoundError");
    if (h.kind === "directory" && h.kids.size && !o.recursive) throw err("InvalidModificationError");
    if (h.kind === "directory" && this.mac) {
      // Chrome's recursive delete: lists first, then deletes each name it listed
      for (const k of [...h.kids.keys()]) await h.removeEntry(k, { recursive: true });
    }
    this.#drop(n);
  }
}

function put(root, path, text) {
  const parts = path.split("/");
  let dir = root;
  for (const p of parts.slice(0, -1)) dir = dir.kids.get(p) || dir.kids.set(p, new DirH(p)).get(p);
  dir.kids.set(parts.at(-1), new FileH(parts.at(-1), new TextEncoder().encode(text)));
}
function get(root, path) {
  let h = root;
  for (const p of path.split("/")) h = h?.kids?.get(p);
  return h && (h.kind === "file" ? new TextDecoder().decode(h.bytes) : h);
}

const site = new URL("..", import.meta.url).pathname;
const entries = await unzip(readFileSync(`${site}releases/beatworks/beatworks-0.1.0-sdcard.zip`));
const pkg = readPackage(entries, { title: "Beat Works", version: "0.1.0" });
const files = new Map();
for (const e of pkg.files) files.set(e.path, { bytes: e.bytes, sha: await sha256(e.bytes) });

const index = JSON.parse(readFileSync(`${site}releases/releases.json`, "utf8"));
const sbEntries = await unzip(readFileSync(site + index.sampleboot.zip));
const sb = readSampleBoot(sbEntries, { version: index.sampleboot.version });
for (const e of sbEntries) files.set(`sb:${e.path}`, { bytes: e.bytes, sha: await sha256(e.bytes) });

async function install(root, opts = {}) {
  const r = plan(await scan(root), pkg, opts);
  assert.equal(r.blocked, null);
  const written = await apply(root, r.actions, files);
  assert.deepEqual(await verify(root, written, sha256), []);
  return r;
}

test("fresh card: every zip file lands, install.json written", async () => {
  const root = new DirH("MPC SAMPLE");
  await install(root);
  for (const e of pkg.files) assert.ok(get(root, e.path) !== undefined, e.path);
  assert.equal(JSON.parse(get(root, "autorun/install.json")).version, "0.1.0");
  const again = plan(await scan(root), pkg);
  assert.equal(again.installed.version, "0.1.0");
});

test("user data kept: an edited README and samples survive an update", async () => {
  const root = new DirH("MPC SAMPLE");
  await install(root);
  put(root, "BEATWORKS/samples/README.txt", "mine");
  put(root, "BEATWORKS/samples/A01.wav", "RIFF");
  await install(root);
  assert.equal(get(root, "BEATWORKS/samples/README.txt"), "mine");
  assert.equal(get(root, "BEATWORKS/samples/A01.wav"), "RIFF");
});

test("another OS moved aside whole, then removal keeps data", async () => {
  const root = new DirH("MPC SAMPLE");
  put(root, "autorun/melodee", "bin");
  put(root, "autorun/lib/x.so", "so");
  put(root, "autorun/autorun.json", JSON.stringify({ value0: { scripts: [{ message: "Start Melodee?" }] } }));
  put(root, "autorun.sh", "#!/bin/sh");
  const r = await install(root, { backup: true, now: new Date(2026, 0, 2, 3, 4) });
  assert.equal(get(root, "OS-BACKUP-2026-01-02-0304/autorun/lib/x.so"), "so");
  assert.equal(get(root, "OS-BACKUP-2026-01-02-0304/autorun.sh"), "#!/bin/sh");
  assert.equal(get(root, "autorun/melodee"), undefined);
  assert.equal(r.otherSystem, "Melodee");
  await apply(root, planRemove(await scan(root), "beatworks"), files);
  assert.equal(get(root, "autorun"), undefined);
  assert.ok(get(root, "BEATWORKS"));
  assert.ok(get(root, "OS-BACKUP-2026-01-02-0304"));
});

test("SampleBoot card: into mods, SampleBoot's files untouched", async () => {
  const root = new DirH("MPC SAMPLE");
  put(root, "autorun.sh", "sampleboot top");
  put(root, "autorun/autorun.sh", "sampleboot runner");
  put(root, "autorun/sampleboot/sampleboot.sh", "menu");
  put(root, "autorun/mods/Melodee/melodee", "bin");
  await install(root);
  assert.equal(get(root, "autorun.sh"), "sampleboot top");
  assert.equal(get(root, "autorun/autorun.sh"), "sampleboot runner");
  assert.ok(get(root, "autorun/mods/Beat Works/beatworks") !== undefined);
  assert.equal(JSON.parse(get(root, "autorun/mods/Beat Works/install.json")).product, "beatworks");
});

test("verify catches a file that doesn't read back", async () => {
  const root = new DirH("MPC SAMPLE");
  const r = plan(await scan(root), pkg);
  const written = await apply(root, r.actions, files);
  put(root, "autorun/beatworks", "corrupt");
  assert.deepEqual(await verify(root, written, sha256), ["autorun/beatworks"]);
});

test("SampleBoot over another OS: the OS lands in the menu as its release was, we beside it", async () => {
  const root = new DirH("MPC SAMPLE");
  put(root, "autorun/melodee", "bin");
  put(root, "autorun/autorun.json", JSON.stringify({ value0: { scripts: [{ message: "Start Melodee?" }] } }));
  put(root, "autorun.sh", "melodee top");
  const r = await install(root, { sampleboot: sb, now: new Date(2026, 0, 2, 3, 4) });
  assert.equal(r.sampleBoot.kept, "Melodee");
  assert.equal(get(root, "autorun/mods/Melodee/autorun/melodee"), "bin");
  assert.equal(get(root, "autorun/mods/Melodee/autorun.sh"), "melodee top");
  assert.match(get(root, "autorun.sh"), /SampleBoot/);
  assert.ok(get(root, "autorun/sampleboot/sampleboot.sh"));
  assert.ok(get(root, "autorun/mods/Beat Works/beatworks") !== undefined);
  assert.equal(get(root, "SAMPLEBOOT-MOVE-2026-01-02-0304"), undefined);
  // and the card now reads as SampleBoot with both systems
  const after = await scan(root);
  assert.equal(after.sampleboot, true);
  assert.deepEqual(after.mods.map((m) => m.name).sort(), ["Beat Works", "Melodee", "_template"]);
  assert.equal(plan(after, pkg).installed.version, "0.1.0");
});

test("macOS twins: Remove finishes, and our writes leave none behind", async () => {
  const root = new DirH("M8", true);
  put(root, "autorun/sampleboot/sampleboot.sh", "menu");
  root.kids.get("autorun").mac = root.kids.get("autorun").kids.get("sampleboot").mac = true;
  const r = await install(root);
  const folder = get(root, "autorun/mods/Beat Works");
  assert.deepEqual([...folder.kids.keys()].filter((n) => n.startsWith("._")), [], "twins dropped after install");
  // a removal that stopped halfway on a twin (Chrome's own recursive delete) left only some files
  for (const n of ["beatworks", "autorun.sh"]) { folder.kids.set(`._${n}`, new FileH(`._${n}`)); }
  folder.kids.delete("beatworks");
  const half = await scan(root);
  assert.equal(plan(half, pkg).installed.version, "0.1.0", "still found by install.json");
  await apply(root, planRemove(half, "beatworks"), files);
  assert.equal(get(root, "autorun/mods/Beat Works"), undefined);
  assert.ok(get(root, "autorun/sampleboot/sampleboot.sh"));
  assert.equal(r.mode, "sampleboot");
});

test("Chrome refuses the .sh files: the install fails, and Try again finishes it with DFOS intact", async () => {
  const root = new DirH("MPC SAMPLE");
  put(root, "autorun/dfos", "bin");
  put(root, "autorun/dfos-launch.sh", "launch");
  put(root, "autorun/autorun.sh", "dfos runner");
  put(root, "autorun/autorun.json", JSON.stringify({ value0: { scripts: [{ message: "Start DFOS?" }] } }));
  put(root, "autorun.sh", "dfos top");
  const close = FileH.prototype.createWritable;
  FileH.prototype.createWritable = async function () {
    const w = await close.call(this);
    if (this.name.endsWith(".sh")) w.close = async () => { throw err("AbortError"); };
    return w;
  };
  const opts = { sampleboot: sb, now: new Date(2026, 0, 2, 3, 4) };
  try {
    const r = plan(await scan(root), pkg, opts);
    await assert.rejects(apply(root, r.actions, files));
  } finally {
    FileH.prototype.createWritable = close;
  }
  // Try again: rescan, the same choice, now allowed
  const again = plan(await scan(root), pkg, opts);
  assert.equal(again.blocked, null);
  const written = await apply(root, again.actions, files);
  assert.deepEqual(await verify(root, written, sha256), []);
  assert.equal(get(root, "autorun/mods/DFOS/autorun/dfos"), "bin");
  assert.equal(get(root, "autorun/mods/DFOS/autorun/dfos-launch.sh"), "launch");
  assert.equal(get(root, "autorun/mods/DFOS/autorun.sh"), "dfos top");
  assert.match(get(root, "autorun.sh"), /SampleBoot/);
  assert.ok(get(root, "autorun/mods/Beat Works/beatworks") !== undefined);
  const after = await scan(root);
  assert.deepEqual(after.mods.map((m) => m.name).sort(), ["Beat Works", "DFOS", "_template"]);
});
