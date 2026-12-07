// What to write where. Pure: no browser APIs, so test/plan.test.mjs can feed it made-up cards.
//
// A package is the release zip, whose top level is the card's top level:
//   autorun.sh               firmware 1.4's entry
//   autorun/...              the runner, the program, SampleBoot's name and picture
//   BEATWORKS/... chords/... data: licences replaced, everything else written only if missing
//
// A card is the snapshot card.js's scan() takes (see scan() there for the shape).

export const BACKUP_PREFIX = "OS-BACKUP-";
// A system on its way into SampleBoot's menu. Left at the top only if an install stopped
// halfway; the next install with SampleBoot finishes the move.
export const MOVE_PREFIX = "SAMPLEBOOT-MOVE-";
const JUNK = /(^|\/)(__MACOSX\/|\.DS_Store$|\._)/;
const RUNNER_LAST = new Set(["autorun.json", "autorun.check"]); // written last: they make it run
// Top-level names the MPC Sample (stock or a custom OS) leaves on a card.
const CARD_SIGNS = /^(autorun|autorun\.sh|beatworks|mixworks|mpcseq|mpcmidi|sampleboot.*|mpcqol\.conf|projects|samples|expansions|system volume information|\.fseventsd|\.spotlight-v100|\.trashes)$/i;
// Top-level names only a computer's home or system drive has (not Music, Samples, System…:
// cards from other devices have those). A hint to ask, never a reason to refuse.
const HOME_SIGNS = /^(desktop|documents|downloads|library|applications|users|windows|program files|\.ssh|\.config)$/i;

// A system's release zip -> the package. Two layouts are read:
//   flat: the card's top level as it is (autorun.sh, autorun/, data folders): ours, Melodee
//   in a folder: "DFOS V.0.3.9/autorun.sh", ".../autorun/", beside its manual and licences
// Of another system's zip, only autorun.sh and autorun/ go on the card.
// The program (the package's id) is what in autorun/ isn't the firmware's autorun.* or
// SampleBoot's sampleboot.*: a file (beatworks) or a folder (melodee/). With several (DFOS:
// dfos, dfos-plug, plugins/...), the one named like the system ("Start DFOS?" -> dfos).
export function readPackage(entries, { title, version, sampleBootTxt } = {}) {
  let files = entries.filter((e) => !JUNK.test(e.path));
  const top = /^[^/]+\//.exec(files[0]?.path || "")?.[0];
  const wrapped = top && top !== "autorun/" && files.every((e) => e.path.startsWith(top));
  if (wrapped) files = files.map((e) => ({ ...e, path: e.path.slice(top.length) }));
  // Another system's zip (no sampleboot.txt, which ours carry): its manual, README and licences
  // stay out of the card's top level.
  const ours = files.some((e) => e.path === "autorun/sampleboot.txt");
  if (wrapped || !ours) files = files.filter((e) => e.path === "autorun.sh" || e.path.startsWith("autorun/"));
  for (const need of ["autorun/autorun.json", "autorun/autorun.sh", "autorun/autorun.check"]) {
    if (!files.some((e) => e.path === need)) {
      throw new Error(`this ZIP isn't a system for the MPC Sample: there is no ${need} in it`);
    }
  }
  const text = (path) => {
    const e = files.find((f) => f.path === path);
    return e?.bytes ? new TextDecoder().decode(e.bytes) : null;
  };
  sampleBootTxt ??= text("autorun/sampleboot.txt");
  const named = nameFromAutorunJson(text("autorun/autorun.json"));
  const programs = [...new Set(files.map((e) => /^autorun\/([^/]+)/.exec(e.path)?.[1]).filter(Boolean))]
    .filter((n) => !/^(autorun|sampleboot)\./i.test(n) && !/^\._/.test(n)).sort();
  const plain = programs.filter((n) => !n.includes("."));
  const key = (n) => n.toLowerCase().replace(/[^a-z0-9]/g, "");
  const id = (plain.length === 1 ? plain[0] : null)
    || (named && plain.find((n) => key(n) === key(named)))
    || plain[0] || programs[0];
  if (!id) throw new Error("this ZIP isn't a system for the MPC Sample: there is no program in its autorun folder");
  return {
    id,
    title: title || sampleBootTxt?.split("\n")[0].trim() || named || id,
    version: version || "unknown",
    // Ours carry sampleboot.txt and start from a plain menu folder; others go into SampleBoot's
    // menu as their release is (mods/<name>/autorun/ and autorun.sh), the layout it starts.
    release: !ours,
    files,
  };
}

// SampleBoot's release zip (SampleBoot-1.0.6/autorun.sh, .../autorun/...) -> the files it puts
// on the card, its own folder prefix taken off, its LICENSE kept next to it. Each file's src is
// its path in the zip.
export function readSampleBoot(entries, { version } = {}) {
  const files = [];
  const prefix = /^[^/]+\//.exec(entries[0]?.path || "")?.[0] || "";
  const inside = entries.every((e) => e.path.startsWith(prefix)) ? prefix : "";
  for (const e of entries) {
    if (JUNK.test(e.path)) continue;
    const p = e.path.slice(inside.length);
    if (p === "autorun.sh" || p.startsWith("autorun/")) files.push({ path: p, src: e.path, size: e.size });
    else if (p === "LICENSE") files.push({ path: "autorun/sampleboot/LICENSE.txt", src: e.path, size: e.size });
  }
  for (const need of ["autorun.sh", "autorun/autorun.sh", "autorun/autorun.json", "autorun/autorun.check", "autorun/sampleboot/sampleboot.sh"]) {
    if (!files.some((f) => f.path === need)) throw new Error(`the SampleBoot zip has no ${need}`);
  }
  return { id: "sampleboot", title: "SampleBoot", version: version || "unknown", files };
}

// A folder name for SampleBoot's menu.
const menuName = (name) => (name === "another system" ? "Previous system" : name).replace(/[/\\:]/g, "-").trim();

// Installing SampleBoot on a card that doesn't have it. What is at the top now: another system is
// moved into SampleBoot's menu as its release was (mods/<name>/autorun/ and autorun.sh: SampleBoot
// 1.0.6 starts that layout); the product being installed is taken off, as it goes into the menu
// anew. Returns the steps, and the card as plan() should then see it.
function sampleBootSteps(card, pkg, sb, now) {
  const steps = [];
  const tmp = `${MOVE_PREFIX}${stamp(now)}`;
  let kept = null, replaced = false, into = null;
  const mine = card.autorun?.length && topIsMine(card, pkg.id);
  if (mine || (card.autorun?.length && startable(card))) {
    // A system at the top, ours or another: into the menu whole, as its release was. Ours is
    // then updated there, so nothing in its folder (logs, projects) is lost.
    replaced = !!mine;
    into = mine ? menuName(pkg.title) : menuName(otherSystemName(card));
    if (!mine) kept = into;
    steps.push({ op: "move", from: "autorun", to: `${tmp}/autorun` });
    if (has(card.top, "autorun.sh", "file")) steps.push({ op: "move", from: "autorun.sh", to: `${tmp}/autorun.sh` });
  } else if (has(card.top, "autorun.sh", "file")) {
    // No system (no autorun/, or only leftover files: those stay where they are).
    steps.push({ op: "move", from: "autorun.sh", to: `autorun.sh-before-sampleboot-${stamp(now)}` });
  }
  // SampleBoot itself: its folder, then its runner, the top-level autorun.sh last.
  const order = ["autorun/autorun.sh", "autorun/autorun.json", "autorun/autorun.check", "autorun.sh"];
  const writes = sb.files.map((f) => ({ op: "write", src: `sb:${f.src}`, path: f.path }));
  steps.push(...writes.filter((a) => !order.includes(a.path)),
    ...order.map((p) => writes.find((a) => a.path === p)));
  const mods = [];
  if (into) {
    steps.push({ op: "move", from: tmp, to: `autorun/mods/${into}` });
    mods.push({ name: into, files: ["autorun"], inner: card.autorun.map((e) => e.name), install: card.install });
  }
  const after = { ...card, sampleboot: true, autorun: [{ name: "mods", kind: "directory" }, { name: "sampleboot", kind: "directory" }],
    mods, install: null, autorunJson: null };
  return { steps, after, kept, replaced };
}

// To the second: a Try again a moment later never meets the folder of the first try.
function stamp(now) {
  const z = (n) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${z(now.getMonth() + 1)}-${z(now.getDate())}-${z(now.getHours())}${z(now.getMinutes())}${z(now.getSeconds())}`;
}

// Programs whose file name isn't the name people know them by.
const KNOWN = { "mpc-os": "MPC 600 S" };

// "Start Melodee?" (first line of the question in autorun.json) -> "Melodee".
function nameFromAutorunJson(text) {
  try {
    const msg = JSON.parse(text || "")?.value0?.scripts?.[0]?.message || "";
    const m = /^\s*(?:Start|Run|Launch|Boot)\s+(.+?)\s*\??\s*$/i.exec(msg.split("\n")[0]);
    return m ? KNOWN[m[1]] || m[1] : null;
  } catch {
    return null; // not JSON
  }
}

// The name of what is in the card's autorun/, when it isn't us, from what its files say: the
// installer's install.json, the name it gives SampleBoot's menu (sampleboot.txt), the question
// in its autorun.json ("Start Melodee?", first line), else its program's file name.
export function otherSystemName(card) {
  if (card.install?.title) return card.install.title;
  const menu = card.sampleBootTxt?.split("\n")[0].trim();
  if (menu) return menu;
  if (card.autorun?.some((e) => /^mpcqol.*\.so$/.test(e.name))) return "SampQOL OS";
  const program = card.autorun?.find((e) => e.kind === "file" && /^[a-z][\w-]*$/i.test(e.name) && !/^autorun$/i.test(e.name))?.name;
  const named = nameFromAutorunJson(card.autorunJson);
  if (named) return named;
  if (program) return KNOWN[program] || program[0].toUpperCase() + program.slice(1);
  return "another system";
}

// A SampleBoot menu folder holding the product: its program, in it or one folder down, or the
// install.json the installer wrote (all that is left of a removal that stopped halfway).
const isMine = (m, id) => m.files.includes(id) || !!m.inner?.includes(id) || m.install?.product === id;
// The same for the card's own autorun/.
const topIsMine = (card, id) => has(card.autorun, id) || (!!card.autorun?.length && card.install?.product === id);

const has = (list, name, kind) => !!list?.some((e) => e.name === name && (!kind || e.kind === kind));
// An autorun/ that starts something: without autorun.sh or autorun.json it holds only leftover
// files (logs, projects), which are not a system.
const startable = (card) => !!card.install || !!card.autorun?.some((e) => e.kind === "file" && /^autorun\.(sh|json)$/.test(e.name));

// Checks that apply whatever is installed: the wrong folder picked.
function checkFolder(card) {
  const lower = card.name.toLowerCase();
  if (["autorun", "mods", "sampleboot", "beatworks", "mixworks"].includes(lower)) {
    return { blocked: `You picked the folder "${card.name}" on the card. Pick the card itself (the drive, e.g. "MPC SAMPLE").` };
  }
  const homeish = card.top.filter((e) => HOME_SIGNS.test(e.name)).length;
  const cardish = card.top.some((e) => CARD_SIGNS.test(e.name));
  if (cardish) return {};
  if (homeish >= 3) {
    return { confirm: `"${card.name}" looks like a folder of this computer (it has ${card.top.filter((e) => HOME_SIGNS.test(e.name)).map((e) => e.name).join(", ")}). Is it really the SD card?` };
  }
  if (card.top.length > 30) {
    return { confirm: `"${card.name}" holds ${card.top.length} things and nothing an MPC put there. Is it really the SD card?` };
  }
  return {};
}

// Two versions ("0.1.10", "1.2"): < 0, 0, > 0 as a is older, the same, newer; null when either
// isn't a version (a ZIP without one in its name, a card without install.json).
export function compareVersions(a, b) {
  const parse = (v) => (/^\d+(\.\d+)*$/.test(String(v ?? "")) ? String(v).split(".").map(Number) : null);
  const x = parse(a), y = parse(b);
  if (!x || !y) return null;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d;
  }
  return 0;
}

// What putting `version` on a card that has `installed` ({version} or null) is: "install" (not
// there), "update" (newer, or either version unknown), "same", "older".
export function installKind(installed, version) {
  if (!installed) return "install";
  const c = compareVersions(version, installed.version);
  return c === null || c > 0 ? "update" : c === 0 ? "same" : "older";
}

// Where the package goes on this card, what is there now, and the steps.
// opts.sampleboot: SampleBoot's package (readSampleBoot()), to install it first when the card
//   lacks it; another system at the top then goes into its menu instead of a backup folder.
// opts.backup: move another system's autorun/ aside (asked for when result.otherSystem is set).
// opts.now: the time for the backup and move folders' names.
export function plan(card, pkg, opts = {}) {
  const now = opts.now || new Date();
  const result = {
    mode: card.sampleboot ? "sampleboot" : "top",
    sampleBoot: null, // {version, kept: name moved into its menu, replaced: our old top-level copy}
    folder: "autorun/",
    installed: null, // {version, folder} of this product already on the card
    otherSystem: null, // name of what is at the top level now, if not us
    backupFolder: null,
    warnings: [],
    confirm: null,
    blocked: null,
    actions: [],
  };
  const folderCheck = checkFolder(card);
  if (folderCheck.blocked) return { ...result, blocked: folderCheck.blocked };
  result.confirm = folderCheck.confirm || null;

  if (opts.sampleboot && !card.sampleboot) {
    const sb = sampleBootSteps(card, pkg, opts.sampleboot, now);
    const rest = plan(sb.after, pkg, { now });
    if (rest.blocked) return { ...result, blocked: rest.blocked };
    return { ...rest, confirm: result.confirm, mode: "sampleboot",
      sampleBoot: { version: opts.sampleboot.version, kept: sb.kept, replaced: sb.replaced },
      installed: null, actions: [...sb.steps, ...rest.actions] };
  }

  if (card.sampleboot) {
    // A move into the menu that an earlier install didn't finish: finish it.
    const mods = [...card.mods];
    for (const o of card.moving || []) {
      let name = menuName(otherSystemName(o)), n = 2;
      const base = name;
      while (mods.some((m) => m.name === name)) name = `${base} ${n++}`;
      result.actions.push({ op: "move", from: o.name, to: `autorun/mods/${name}` });
      mods.push({ name, files: ["autorun"], inner: (o.autorun || []).map((e) => e.name), install: o.install });
    }
    // A system's files are in mods/<name>/, or in mods/<name>/autorun/ for a release copied as it is.
    const mine = mods.find((m) => isMine(m, pkg.id));
    let name = mine ? mine.name : pkg.title;
    if (!mine && mods.some((m) => m.name === name)) name = `${pkg.title} ${pkg.version}`;
    if (!mine && mods.some((m) => m.name === name)) {
      return { ...result, blocked: `SampleBoot already has a folder "autorun/mods/${name}" that isn't ${pkg.title}. Rename it and try again.` };
    }
    const inner = mine ? !mine.files.includes(pkg.id) : !!pkg.release;
    result.folder = `autorun/mods/${name}/${inner ? "autorun/" : ""}`;
    if (mine) result.installed = { version: mine.install?.version || "unknown", folder: result.folder };
    if (has(card.top, "mpcqol.conf", "file")) {
      result.warnings.push(`mpcqol.conf (SampQOL's settings) is on the card. SampleBoot mounts it for every system, and then SD Card Access in ${pkg.title} can't hand the card over. If it says IN USE, set ROOT_FILES="" in autorun/sampleboot/sampleboot.conf.`);
    }
  } else if (card.autorun?.length) {
    // Without autorun.sh or autorun.json the folder starts nothing (leftover data, logs): not a
    // system, so it's installed over and those files stay.
    if (topIsMine(card, pkg.id)) {
      result.installed = { version: card.install?.version || "unknown", folder: "autorun/" };
    } else if (startable(card)) {
      result.otherSystem = otherSystemName(card);
      result.backupFolder = BACKUP_PREFIX + stamp(now);
      if (!opts.backup) {
        result.blocked = `${result.otherSystem} is installed on this card. To install ${pkg.title}, it has to be moved aside first.`;
        return result;
      }
      result.actions.push({ op: "move", from: "autorun", to: `${result.backupFolder}/autorun` });
      if (has(card.top, "autorun.sh", "file")) {
        result.actions.push({ op: "move", from: "autorun.sh", to: `${result.backupFolder}/autorun.sh` });
      }
    }
  }

  // An autorun.sh at the top that starts nothing of ours (leftover, or another system's without
  // its folder): kept under another name, not written over.
  if (!card.sampleboot && !result.installed && !result.backupFolder && has(card.top, "autorun.sh", "file")) {
    result.actions.push({ op: "move", from: "autorun.sh", to: `autorun.sh-before-${pkg.id}-${stamp(now)}` });
  }

  // The 1.4 entry next to the folder: the card's top, or mods/<name>/ for a release copied as it
  // is (none for a plain menu folder: SampleBoot's own top-level autorun.sh starts its menu).
  const entry = !card.sampleboot ? "autorun.sh" : result.folder.endsWith("/autorun/") ? result.folder.replace(/autorun\/$/, "autorun.sh") : null;
  const data = [], runner = [], last = [];
  const ours = [];
  for (const f of pkg.files) {
    if (f.path === "autorun.sh") {
      if (!entry) continue;
      runner.push({ op: "write", src: f.path, path: entry });
    } else if (f.path.startsWith("autorun/")) {
      const rel = f.path.slice("autorun/".length);
      ours.push(rel);
      (RUNNER_LAST.has(rel) ? last : runner).push({ op: "write", src: f.path, path: result.folder + rel });
    } else if (/(^|\/)licenses\//.test(f.path)) {
      data.push({ op: "write", src: f.path, path: f.path });
    } else {
      data.push({ op: "write-if-missing", src: f.path, path: f.path });
    }
  }
  last.sort((a, b) => b.path.localeCompare(a.path)); // autorun.json, then autorun.check
  result.actions.push(...data, ...runner, ...last, {
    op: "write-text",
    path: result.folder + "install.json",
    // files: what Remove takes off again (in the folder; plus the entry beside it). Nothing else.
    text: JSON.stringify({ product: pkg.id, title: pkg.title, version: pkg.version,
      installed: now.toISOString(), by: "web installer", files: [...ours, "install.json"] }, null, 2) + "\n",
  });
  return result;
}

// Taking the product off the card: only the files it put there (install.json's list, and the
// package's own names for installs from before that list), the entry autorun.sh beside its
// folder, then its folders if nothing else is left in them. Anything else (projects, logs,
// another system's files) stays. Never its data folder.
export function planRemove(card, id, pkg) {
  let folder, install, entry, outer = null;
  if (card.sampleboot) {
    const mine = card.mods.find((m) => isMine(m, id));
    if (!mine) return [];
    outer = `autorun/mods/${mine.name}`;
    const inner = !mine.files.includes(id) && !!mine.inner;
    folder = inner ? `${outer}/autorun` : outer;
    entry = inner && mine.files.includes("autorun.sh") ? `${outer}/autorun.sh` : null;
    install = mine.install;
  } else {
    if (!card.autorun?.length || !topIsMine(card, id)) return [];
    folder = "autorun";
    entry = has(card.top, "autorun.sh", "file") ? "autorun.sh" : null;
    install = card.install;
  }
  const names = new Set(["install.json", ...(Array.isArray(install?.files) ? install.files : [])]);
  for (const f of pkg?.files || []) if (f.path.startsWith("autorun/")) names.add(f.path.slice("autorun/".length));
  names.add(id);
  // install.json is a file on the card: take only plain names inside the folder from it.
  const safe = [...names].filter((n) => typeof n === "string" && n.split("/").every((x) => x && x !== "." && x !== "..")).sort();
  const steps = safe.map((n) => ({ op: "remove-file", path: `${folder}/${n}` }));
  if (entry) steps.push({ op: "remove-file", path: entry });
  const dirs = new Set([folder]);
  for (const n of safe) {
    const p = n.split("/");
    for (let i = p.length - 1; i > 0; i--) dirs.add(`${folder}/${p.slice(0, i).join("/")}`);
  }
  if (outer && outer !== folder) dirs.add(outer);
  for (const d of [...dirs].sort((a, b) => b.length - a.length)) steps.push({ op: "remove-dir-if-empty", path: d });
  return steps;
}
