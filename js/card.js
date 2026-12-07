// The card through the File System Access API: scan() reads what plan() needs, apply() carries
// out plan()'s steps, verify() reads written files back.

async function child(dir, name, kind) {
  try {
    return kind === "directory" ? await dir.getDirectoryHandle(name) : await dir.getFileHandle(name);
  } catch (e) {
    if (e.name === "NotFoundError" || e.name === "TypeMismatchError") return null;
    throw e;
  }
}

async function list(dir) {
  const out = [];
  for await (const [name, h] of dir.entries()) out.push({ name, kind: h.kind });
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

async function readText(dir, name) {
  const h = await child(dir, name, "file");
  if (!h) return null;
  const f = await h.getFile();
  return f.size > 64 * 1024 ? null : f.text();
}

async function readJson(dir, name) {
  try { return JSON.parse((await readText(dir, name)) ?? "null"); } catch { return null; }
}

// {name, top: [{name, kind}], autorun: [{name, kind}] | null, sampleboot, mods: [{name, files,
// install}], install, autorunJson}
export async function scan(root) {
  const card = { name: root.name, top: await list(root), autorun: null, sampleboot: false, mods: [],
    install: null, autorunJson: null };
  const autorun = await child(root, "autorun", "directory");
  if (!autorun) return card;
  card.autorun = await list(autorun);
  card.install = await readJson(autorun, "install.json");
  card.autorunJson = await readText(autorun, "autorun.json");
  card.sampleBootTxt = await readText(autorun, "sampleboot.txt");
  const sb = await child(autorun, "sampleboot", "directory");
  card.sampleboot = !!(sb && (await child(sb, "sampleboot.sh", "file")));
  const mods = card.sampleboot && (await child(autorun, "mods", "directory"));
  if (mods) {
    for (const e of await list(mods)) {
      if (e.kind !== "directory") continue;
      const dir = await mods.getDirectoryHandle(e.name);
      const mod = { name: e.name, files: (await list(dir)).map((f) => f.name), install: await readJson(dir, "install.json") };
      // A release copied as it is (SampleBoot 1.0.6): its files one folder down.
      const inner = await child(dir, "autorun", "directory");
      if (inner) {
        mod.inner = (await list(inner)).map((f) => f.name);
        mod.install ||= await readJson(inner, "install.json");
      }
      card.mods.push(mod);
    }
  }
  return card;
}

const parts = (path) => path.split("/").filter(Boolean);

async function dirAt(root, names, create) {
  let dir = root;
  for (const n of names) dir = await dir.getDirectoryHandle(n, { create });
  return dir;
}

async function lookup(root, path) {
  const p = parts(path);
  try {
    const dir = await dirAt(root, p.slice(0, -1), false);
    return (await child(dir, p.at(-1), "file")) || (await child(dir, p.at(-1), "directory"));
  } catch (e) {
    if (e.name === "NotFoundError" || e.name === "TypeMismatchError") return null;
    throw e;
  }
}

async function writeFile(root, path, bytes) {
  const p = parts(path);
  const dir = await dirAt(root, p.slice(0, -1), true);
  const h = await dir.getFileHandle(p.at(-1), { create: true });
  const w = await h.createWritable(); // a swap file, put in place on close()
  try {
    await w.write(bytes);
    await w.close();
  } catch (e) {
    await w.abort().catch(() => {});
    throw e;
  }
}

// macOS keeps a file's extended attributes on exFAT in a hidden "._name" file beside it, made and
// deleted with it. Chrome tags every file it writes (quarantine, where from), so each one gets
// one. They are never copied; they vanish under us when their file is deleted.
const APPLE_DOUBLE = /^\._/;
const gone = (e) => e.name === "NotFoundError";

async function copyTree(handle, root, to) {
  if (handle.kind === "file") return writeFile(root, to, new Uint8Array(await (await handle.getFile()).arrayBuffer()));
  await dirAt(root, parts(to), true);
  for await (const [name, h] of handle.entries()) if (!APPLE_DOUBLE.test(name)) await copyTree(h, root, `${to}/${name}`);
}

// A real rename where the browser has handle.move() (fast: an OS can be tens of MB). False if not.
async function rename(root, handle, to) {
  if (typeof handle.move !== "function") return false;
  const p = parts(to);
  try {
    await handle.move(await dirAt(root, p.slice(0, -1), true), p.at(-1));
    return true;
  } catch {
    return false;
  }
}

// One entry at a time, not removeEntry(recursive): Chrome lists a folder first, and when deleting a
// file takes its "._" twin with it, Chrome's own delete fails on the twin and stops halfway.
async function removeIn(dir, name) {
  let h;
  try {
    h = await child(dir, name, "directory") || await child(dir, name, "file");
  } catch (e) {
    if (gone(e)) return;
    throw e;
  }
  if (!h) return;
  if (h.kind === "directory") {
    const names = [];
    for await (const [n] of h.entries()) names.push(n);
    // real files first: their "._" twins may go with them
    names.sort((a, b) => APPLE_DOUBLE.test(a) - APPLE_DOUBLE.test(b));
    for (const n of names) await removeIn(h, n);
  }
  for (let tries = 0; ; tries++) {
    try {
      await dir.removeEntry(name, { recursive: true });
      return;
    } catch (e) {
      if (gone(e)) return;
      // a "._" twin written meanwhile: empty it again, once
      if (e.name !== "InvalidModificationError" || tries > 0 || h.kind !== "directory") throw e;
      for await (const [n] of h.entries()) await removeIn(h, n);
    }
  }
}

async function remove(root, path) {
  const p = parts(path);
  await removeIn(await dirAt(root, p.slice(0, -1), false), p.at(-1));
}

// The "._" twins of the files we wrote: only macOS's tags, so take them off (best effort).
async function dropTwins(root, paths) {
  for (const path of paths) {
    const p = parts(path);
    try {
      await (await dirAt(root, p.slice(0, -1), false)).removeEntry(`._${p.at(-1)}`);
    } catch { /* none, or not allowed: harmless */ }
  }
}

// files: Map zip path -> {bytes, sha}. onStep(i, count, action, outcome).
// Returns [{path, sha}] of everything written, for verify().
export async function apply(root, actions, files, onStep = () => {}) {
  const written = [], texts = [];
  for (let i = 0; i < actions.length; i++) {
    const a = actions[i];
    let outcome = "done";
    if (a.op === "write" || a.op === "write-if-missing") {
      if (a.op === "write-if-missing" && (await lookup(root, a.path))) {
        outcome = "kept";
      } else {
        const f = files.get(a.src);
        await writeFile(root, a.path, f.bytes);
        written.push({ path: a.path, sha: f.sha });
      }
    } else if (a.op === "write-text") {
      await writeFile(root, a.path, new TextEncoder().encode(a.text));
      texts.push(a.path);
    } else if (a.op === "move") {
      const h = await lookup(root, a.from);
      if (!h) outcome = "missing";
      else if (!(await rename(root, h, a.to))) {
        // No move() in this browser, or it refused: copy, then remove the original once copied.
        await copyTree(h, root, a.to);
        await remove(root, a.from);
      }
    } else if (a.op === "remove") {
      if (await lookup(root, a.path)) await remove(root, a.path);
      else outcome = "missing";
    } else {
      throw new Error(`unknown step ${a.op}`);
    }
    onStep(i + 1, actions.length, a, outcome);
  }
  await dropTwins(root, [...written.map((w) => w.path), ...texts]);
  return written;
}

// Reads each file back from the card and compares its SHA-256. Returns the paths that differ.
export async function verify(root, written, sha256, onStep = () => {}) {
  const bad = [];
  for (let i = 0; i < written.length; i++) {
    const { path, sha } = written[i];
    const h = await lookup(root, path);
    const ok = h?.kind === "file" && (await sha256(new Uint8Array(await (await h.getFile()).arrayBuffer()))) === sha;
    if (!ok) bad.push(path);
    onStep(i + 1, written.length, path, ok);
  }
  return bad;
}
