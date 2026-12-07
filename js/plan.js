// What to write where. Pure: no browser APIs, so test/plan.test.mjs can feed it made-up cards.
//
// A package is the release zip, whose top level is the card's top level:
//   autorun.sh               firmware 1.4's entry
//   autorun/...              the runner, the program, SampleBoot's name and picture
//   BEATWORKS/... chords/... data: licences replaced, everything else written only if missing
//
// A card is the snapshot card.js's scan() takes (see scan() there for the shape).

export const BACKUP_PREFIX = "OS-BACKUP-";
const JUNK = /(^|\/)(__MACOSX\/|\.DS_Store$|\._)/;
const RUNNER_LAST = new Set(["autorun.json", "autorun.check"]); // written last: they make it run
// Top-level names the MPC Sample (stock or a custom OS) leaves on a card.
const CARD_SIGNS = /^(autorun|autorun\.sh|beatworks|mixworks|mpcseq|mpcmidi|sampleboot.*|mpcqol\.conf|projects|samples|expansions|system volume information|\.fseventsd|\.spotlight-v100|\.trashes)$/i;
// Top-level names only a computer's home or system drive has (not Music, Samples, System…:
// cards from other devices have those). A hint to ask, never a reason to refuse.
const HOME_SIGNS = /^(desktop|documents|downloads|library|applications|users|windows|program files|\.ssh|\.config)$/i;

// Files from a zip ([{path, size}]) and its autorun/sampleboot.txt, if any -> the package.
export function readPackage(entries, { title, version, sampleBootTxt } = {}) {
  const files = entries.filter((e) => !JUNK.test(e.path));
  const programs = files
    .map((e) => e.path.match(/^autorun\/([^/.]+)$/)?.[1])
    .filter(Boolean);
  if (programs.length !== 1) {
    throw new Error(programs.length ? `more than one program in autorun/: ${programs.join(", ")}` :
      "this zip has no program in autorun/: not a Beat Works card zip");
  }
  for (const need of ["autorun/autorun.json", "autorun/autorun.sh", "autorun/autorun.check"]) {
    if (!files.some((e) => e.path === need)) throw new Error(`this zip has no ${need}`);
  }
  const id = programs[0];
  return {
    id,
    title: title || sampleBootTxt?.trim() || id,
    version: version || "unknown",
    files,
  };
}

function stamp(now) {
  const z = (n) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${z(now.getMonth() + 1)}-${z(now.getDate())}-${z(now.getHours())}${z(now.getMinutes())}`;
}

// The name of what is in the card's autorun/, when it isn't us.
export function otherSystemName(card) {
  if (card.install?.title) return card.install.title;
  try {
    const msg = JSON.parse(card.autorunJson || "")?.value0?.scripts?.[0]?.message;
    const m = /^(?:Start|Run|Launch|Boot)\s+(.+?)\??$/i.exec(msg || "");
    if (m) return m[1];
  } catch { /* not JSON: fall through */ }
  if (card.autorun?.some((e) => /^mpcqol.*\.so$/.test(e.name))) return "SampQOL OS";
  return "another system";
}

const has = (list, name, kind) => !!list?.some((e) => e.name === name && (!kind || e.kind === kind));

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

// Where the package goes on this card, what is there now, and the steps.
// opts.backup: move another system's autorun/ aside (asked for when result.otherSystem is set).
// opts.now: the time for the backup folder's name.
export function plan(card, pkg, opts = {}) {
  const now = opts.now || new Date();
  const result = {
    mode: card.sampleboot ? "sampleboot" : "top",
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

  if (card.sampleboot) {
    const mine = card.mods.find((m) => m.files.includes(pkg.id));
    let name = mine ? mine.name : pkg.title;
    if (!mine && card.mods.some((m) => m.name === name)) name = `${pkg.title} ${pkg.version}`;
    if (!mine && card.mods.some((m) => m.name === name)) {
      return { ...result, blocked: `SampleBoot already has a folder "autorun/mods/${name}" that isn't ${pkg.title}. Rename it and try again.` };
    }
    result.folder = `autorun/mods/${name}/`;
    if (mine) result.installed = { version: mine.install?.version || "unknown", folder: result.folder };
    if (has(card.top, "mpcqol.conf", "file")) {
      result.warnings.push("mpcqol.conf is at the top of the card (SampQOL's settings). SampleBoot 1.0.5 mounts it for every system, and then SD CARD ACCESS can't hand the card over. If it says IN USE, set ROOT_FILES=\"\" in autorun/sampleboot/sampleboot.conf.");
    }
  } else if (card.autorun?.length) {
    if (has(card.autorun, pkg.id, "file")) {
      result.installed = { version: card.install?.version || "unknown", folder: "autorun/" };
    } else {
      result.otherSystem = otherSystemName(card);
      if (!opts.backup) {
        result.blocked = `${result.otherSystem} is installed on this card. To install ${pkg.title}, it has to be moved aside first.`;
        return result;
      }
      result.backupFolder = BACKUP_PREFIX + stamp(now);
      result.actions.push({ op: "move", from: "autorun", to: `${result.backupFolder}/autorun` });
      if (has(card.top, "autorun.sh", "file")) {
        result.actions.push({ op: "move", from: "autorun.sh", to: `${result.backupFolder}/autorun.sh` });
      }
    }
  }

  const data = [], runner = [], last = [];
  for (const f of pkg.files) {
    if (f.path === "autorun.sh") {
      if (card.sampleboot) continue; // SampleBoot's own top-level autorun.sh starts its menu
      runner.push({ op: "write", src: f.path, path: f.path });
    } else if (f.path.startsWith("autorun/")) {
      const rel = f.path.slice("autorun/".length);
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
    text: JSON.stringify({ product: pkg.id, title: pkg.title, version: pkg.version,
      installed: now.toISOString(), by: "web installer" }, null, 2) + "\n",
  });
  return result;
}

// Taking the product off the card: its autorun folder (and the top-level autorun.sh), never
// its data folder.
export function planRemove(card, id) {
  if (card.sampleboot) {
    const mine = card.mods.find((m) => m.files.includes(id));
    return mine ? [{ op: "remove", path: `autorun/mods/${mine.name}` }] : [];
  }
  if (!has(card.autorun, id, "file")) return [];
  const steps = [{ op: "remove", path: "autorun" }];
  if (has(card.top, "autorun.sh", "file")) steps.push({ op: "remove", path: "autorun.sh" });
  return steps;
}
