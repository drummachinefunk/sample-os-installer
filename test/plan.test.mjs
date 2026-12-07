import { test } from "node:test";
import assert from "node:assert/strict";
import { readPackage, readSampleBoot, plan, planRemove, otherSystemName, compareVersions, installKind } from "../js/plan.js";

const ZIP = ["BEATWORKS/licenses/IBM-Plex-OFL.txt", "BEATWORKS/samples/README.txt", "autorun/autorun.check",
  "autorun/autorun.json", "autorun/autorun.sh", "autorun/beatworks", "autorun/sampleboot.bmp",
  "autorun/sampleboot.txt", "autorun.sh", "chords/README.txt", "__MACOSX/autorun/._beatworks"];
const pkg = readPackage(ZIP.map((path) => ({ path, size: 1 })), { title: "Beat Works", version: "0.2.0" });
const now = new Date(2026, 11, 7, 9, 5);

const f = (name) => ({ name, kind: "file" });
const d = (name) => ({ name, kind: "directory" });
const card = (over = {}) => ({ name: "MPC SAMPLE", top: [], autorun: null, sampleboot: false, mods: [],
  install: null, autorunJson: null, ...over });
const paths = (r) => r.actions.map((a) => a.path || `${a.from}->${a.to}`);

test("package: junk dropped, id from the program", () => {
  assert.equal(pkg.id, "beatworks");
  assert.ok(!pkg.files.some((x) => x.path.includes("__MACOSX")));
  assert.throws(() => readPackage([{ path: "autorun/autorun.json" }]), /isn.t a system for the MPC Sample/);
});

test("empty card: top level, data first, runner json/check then install.json last", () => {
  const r = plan(card(), pkg, { now });
  assert.equal(r.mode, "top");
  assert.equal(r.blocked, null);
  const p = paths(r);
  assert.deepEqual(p.slice(-3), ["autorun/autorun.json", "autorun/autorun.check", "autorun/install.json"]);
  assert.ok(p.indexOf("autorun/beatworks") < p.indexOf("autorun/autorun.json"));
  assert.ok(p.indexOf("BEATWORKS/samples/README.txt") < p.indexOf("autorun/beatworks"));
  const op = Object.fromEntries(r.actions.map((a) => [a.path, a.op]));
  assert.equal(op["BEATWORKS/licenses/IBM-Plex-OFL.txt"], "write");
  assert.equal(op["BEATWORKS/samples/README.txt"], "write-if-missing");
  assert.equal(op["chords/README.txt"], "write-if-missing");
  assert.equal(op["autorun.sh"], "write");
  assert.equal(JSON.parse(r.actions.at(-1).text).version, "0.2.0");
});

test("update: installed version read from install.json", () => {
  const r = plan(card({ top: [d("autorun"), f("autorun.sh"), d("BEATWORKS")], autorun: [f("beatworks"), f("autorun.json")],
    install: { version: "0.1.0" } }), pkg, { now });
  assert.deepEqual(r.installed, { version: "0.1.0", folder: "autorun/" });
  assert.ok(!r.actions.some((a) => a.op === "move"));
});

test("install from before install.json: version unknown", () => {
  const r = plan(card({ top: [d("autorun")], autorun: [f("beatworks")] }), pkg, { now });
  assert.equal(r.installed.version, "unknown");
});

test("another OS at the top: blocked until backup chosen, then moved aside first", () => {
  const c = card({ top: [d("autorun"), f("autorun.sh")], autorun: [f("melodee"), f("autorun.json")],
    autorunJson: JSON.stringify({ value0: { scripts: [{ message: "Start Melodee?" }] } }) });
  const no = plan(c, pkg, { now });
  assert.equal(no.otherSystem, "Melodee");
  assert.match(no.blocked, /Melodee is installed/);
  assert.equal(no.actions.length, 0);
  const yes = plan(c, pkg, { now, backup: true });
  assert.equal(yes.blocked, null);
  assert.equal(yes.backupFolder, "OS-BACKUP-2026-12-07-090500");
  assert.deepEqual(paths(yes).slice(0, 2), ["autorun->OS-BACKUP-2026-12-07-090500/autorun", "autorun.sh->OS-BACKUP-2026-12-07-090500/autorun.sh"]);
});

test("Mix Works at the top counts as another system for Beat Works", () => {
  const r = plan(card({ top: [d("autorun")], autorun: [f("mixworks")], install: { title: "Mix Works", version: "0.1.0" } }), pkg, { now });
  assert.equal(r.otherSystem, "Mix Works");
});

test("SampQOL found by its module", () => {
  assert.equal(otherSystemName(card({ autorun: [f("mpcqol_hook.so")] })), "SampQOL OS");
});

test("SampleBoot: into mods, its top-level autorun.sh left alone, mpcqol.conf warned", () => {
  const c = card({ top: [d("autorun"), f("autorun.sh"), f("mpcqol.conf")], autorun: [d("mods"), d("sampleboot")], sampleboot: true,
    mods: [{ name: "Melodee 0.10", files: ["melodee"], install: null }] });
  const r = plan(c, pkg, { now });
  assert.equal(r.mode, "sampleboot");
  assert.equal(r.folder, "autorun/mods/Beat Works/");
  assert.ok(!paths(r).includes("autorun.sh"));
  assert.ok(paths(r).includes("autorun/mods/Beat Works/beatworks"));
  assert.ok(paths(r).includes("BEATWORKS/samples/README.txt"));
  assert.equal(r.warnings.length, 1);
});

test("SampleBoot: our renamed mod folder is found and updated in place", () => {
  const c = card({ top: [d("autorun")], autorun: [d("mods"), d("sampleboot")], sampleboot: true,
    mods: [{ name: "BW dev", files: ["beatworks", "install.json"], install: { version: "0.1.0" } }] });
  const r = plan(c, pkg, { now });
  assert.equal(r.folder, "autorun/mods/BW dev/");
  assert.equal(r.installed.version, "0.1.0");
  assert.deepEqual(planRemove(c, "beatworks"), [
    { op: "remove-file", path: "autorun/mods/BW dev/beatworks" },
    { op: "remove-file", path: "autorun/mods/BW dev/install.json" },
    { op: "remove-dir-if-empty", path: "autorun/mods/BW dev" }]);
});

test("SampleBoot: a foreign folder with our name gets a versioned name", () => {
  const c = card({ top: [d("autorun")], autorun: [d("mods"), d("sampleboot")], sampleboot: true,
    mods: [{ name: "Beat Works", files: ["other"], install: null }] });
  assert.equal(plan(c, pkg, { now }).folder, "autorun/mods/Beat Works 0.2.0/");
});

test("wrong folder picked", () => {
  assert.match(plan(card({ name: "autorun" }), pkg).blocked, /Pick the card itself/);
  const home = plan(card({ name: "me", top: ["Desktop", "Documents", "Library"].map(d) }), pkg);
  assert.equal(home.blocked, null);
  assert.match(home.confirm, /folder of this computer/);
  // another device's card (an M8's, say) installs without a question
  const m8 = plan(card({ name: "M8", top: ["Songs", "Samples", "Instruments", "Music", "System", "Themes"].map(d) }), pkg);
  assert.equal(m8.blocked, null);
  assert.equal(m8.confirm, null);
  const big = plan(card({ name: "Stuff", top: Array.from({ length: 40 }, (_, i) => f(`x${i}`)) }), pkg);
  assert.equal(big.blocked, null);
  assert.match(big.confirm, /really the SD card/);
});

test("remove at the top: only our files, then the folder if empty; never the data", () => {
  const c = card({ top: [d("autorun"), f("autorun.sh"), d("BEATWORKS")], autorun: [f("beatworks")] });
  assert.deepEqual(planRemove(c, "beatworks").map((a) => a.path), ["autorun/beatworks", "autorun/install.json", "autorun.sh", "autorun"]);
  const listed = card({ top: [d("autorun")], autorun: [f("beatworks")], install: { product: "beatworks", files: ["beatworks", "old-helper", "../x"] } });
  const p = planRemove(listed, "beatworks", pkg).map((a) => a.path);
  assert.ok(p.includes("autorun/old-helper") && p.includes("autorun/autorun.json") && !p.some((x) => x.includes("..")));
  assert.ok(planRemove(listed, "beatworks", pkg).every((a) => a.op === "remove-file" || a.op === "remove-dir-if-empty"));
  assert.deepEqual(planRemove(card({ top: [d("autorun")], autorun: [f("melodee")] }), "beatworks"), []);
});

const SB = readSampleBoot(["SampleBoot-1.0.6/LICENSE", "SampleBoot-1.0.6/README.md", "SampleBoot-1.0.6/autorun.sh",
  "SampleBoot-1.0.6/autorun/autorun.sh", "SampleBoot-1.0.6/autorun/autorun.json", "SampleBoot-1.0.6/autorun/autorun.check",
  "SampleBoot-1.0.6/autorun/sampleboot/sampleboot.sh", "SampleBoot-1.0.6/autorun/sampleboot/sampleboot-ui",
  "SampleBoot-1.0.6/autorun/mods/README.txt", "SampleBoot-1.0.6/tools/add_mod.py"].map((path) => ({ path, size: 1 })), { version: "1.0.6" });

test("SampleBoot zip: prefix off, licence kept, tools left out", () => {
  assert.deepEqual(SB.files.map((f) => f.path).sort(), ["autorun.sh", "autorun/autorun.check", "autorun/autorun.json",
    "autorun/autorun.sh", "autorun/mods/README.txt", "autorun/sampleboot/LICENSE.txt", "autorun/sampleboot/sampleboot-ui",
    "autorun/sampleboot/sampleboot.sh"]);
});

test("with SampleBoot on an empty card: SampleBoot (runner last, top autorun.sh last of all), then ours in mods", () => {
  const r = plan(card(), pkg, { now, sampleboot: SB });
  assert.equal(r.blocked, null);
  assert.equal(r.mode, "sampleboot");
  assert.deepEqual(r.sampleBoot, { version: "1.0.6", kept: null, replaced: false });
  const p = paths(r);
  const top = p.indexOf("autorun.sh");
  assert.ok(top > p.indexOf("autorun/autorun.check") && top > p.indexOf("autorun/sampleboot/sampleboot.sh"));
  assert.ok(top < p.indexOf("autorun/mods/Beat Works/beatworks"));
  assert.equal(p.filter((x) => x === "autorun.sh").length, 1, "our own top autorun.sh is not written");
  assert.ok(r.actions.every((a) => a.op !== "write" || a.src.startsWith("sb:") || !a.src.startsWith("autorun/") || a.path.startsWith("autorun/mods/")));
});

test("with SampleBoot over another OS: it goes into the menu as its release was, no backup asked", () => {
  const c = card({ top: [d("autorun"), f("autorun.sh")], autorun: [f("melodee"), f("autorun.json")],
    autorunJson: JSON.stringify({ value0: { scripts: [{ message: "Start Melodee?" }] } }) });
  const r = plan(c, pkg, { now, sampleboot: SB });
  assert.equal(r.blocked, null);
  assert.equal(r.sampleBoot.kept, "Melodee");
  const p = paths(r);
  assert.deepEqual(p.slice(0, 2), ["autorun->SAMPLEBOOT-MOVE-2026-12-07-090500/autorun", "autorun.sh->SAMPLEBOOT-MOVE-2026-12-07-090500/autorun.sh"]);
  const moveIn = p.indexOf("SAMPLEBOOT-MOVE-2026-12-07-090500->autorun/mods/Melodee");
  assert.ok(moveIn > p.indexOf("autorun.sh") && moveIn < p.indexOf("autorun/mods/Beat Works/beatworks"));
});

test("with SampleBoot over our own top-level copy: it moves into the menu and is updated there", () => {
  const c = card({ top: [d("autorun"), f("autorun.sh"), d("BEATWORKS")], autorun: [f("beatworks"), d("projects")], install: { version: "0.1.0" } });
  const r = plan(c, pkg, { now, sampleboot: SB });
  assert.equal(r.sampleBoot.replaced, true);
  assert.equal(r.sampleBoot.kept, null);
  assert.deepEqual(paths(r).slice(0, 2), ["autorun->SAMPLEBOOT-MOVE-2026-12-07-090500/autorun", "autorun.sh->SAMPLEBOOT-MOVE-2026-12-07-090500/autorun.sh"]);
  assert.ok(paths(r).includes("SAMPLEBOOT-MOVE-2026-12-07-090500->autorun/mods/Beat Works"));
  assert.equal(r.folder, "autorun/mods/Beat Works/autorun/");
  assert.ok(paths(r).includes("autorun/mods/Beat Works/autorun.sh"));
  assert.ok(!r.actions.some((a) => a.op === "remove"));
  assert.ok(!paths(r).some((x) => x.startsWith("BEATWORKS") && r.actions.find((a) => a.path === x)?.op === "remove"));
});

test("SampleBoot card with a release copied as it is: found one folder down", () => {
  const c = card({ top: [d("autorun")], autorun: [d("mods"), d("sampleboot")], sampleboot: true,
    mods: [{ name: "BW", files: ["autorun", "autorun.sh"], inner: ["beatworks", "autorun.json"], install: { version: "0.1.0" } }] });
  const r = plan(c, pkg, { now });
  assert.equal(r.folder, "autorun/mods/BW/autorun/");
  assert.equal(r.installed.version, "0.1.0");
  assert.deepEqual(planRemove(c, "beatworks").map((a) => `${a.op} ${a.path}`), [
    "remove-file autorun/mods/BW/autorun/beatworks", "remove-file autorun/mods/BW/autorun/install.json",
    "remove-file autorun/mods/BW/autorun.sh",
    "remove-dir-if-empty autorun/mods/BW/autorun", "remove-dir-if-empty autorun/mods/BW"]);
});

test("other OS names, from what their autorun says", () => {
  const json = (message) => JSON.stringify({ value0: { scripts: [{ message }] } });
  const name = (over) => otherSystemName(card({ autorun: [f("autorun.sh"), f("autorun.json"), f("autorun.check")], ...over }));
  assert.equal(name({ autorunJson: json("Start Melodee?"), autorun: [f("melodee"), f("autorun.json")] }), "Melodee");
  assert.equal(name({ autorunJson: json("Start DFOS?"), autorun: [f("dfos"), f("dfos-launch.sh")] }), "DFOS");
  assert.equal(name({ autorunJson: json("Start SampQOL OS?\nB1=Start, B3=Cancel"), autorun: [f("mpcqol-130.so"), f("qol-run.sh")] }), "SampQOL OS");
  assert.equal(name({ autorunJson: json("Start mpc-os?"), autorun: [f("mpc-os")] }), "MPC 600 S");
  assert.equal(name({ autorunJson: json("Start X?"), sampleBootTxt: "My OS 2\n" }), "My OS 2");
  assert.equal(name({ autorun: [f("tracker"), f("autorun.sh")] }), "Tracker");
  assert.equal(name({}), "another system");
});

test("an autorun folder that starts nothing (leftover data) isn't another system", () => {
  const r = plan(card({ top: [f("autorun.sh"), d("autorun")], autorun: [f("beatworks.log"), d("projects"), d("samples")] }), pkg, { now });
  assert.equal(r.otherSystem, null);
  assert.equal(r.blocked, null);
});

// Other systems' release zips, as "Use a ZIP" gets them.
const zipOf = (paths, json) => paths.map((path) => ({ path, size: 1,
  bytes: path.endsWith("autorun/autorun.json") ? new TextEncoder().encode(JSON.stringify({ value0: { scripts: [{ message: json }] } })) : undefined }));

test("a zip in a folder (DFOS): folder taken off, only autorun.sh and autorun/ kept, program by its name", () => {
  const p = readPackage(zipOf(["DFOS V.0.3.9/README.txt", "DFOS V.0.3.9/licenses/x.txt", "DFOS V.0.3.9/autorun.sh",
    "DFOS V.0.3.9/autorun/autorun.sh", "DFOS V.0.3.9/autorun/autorun.json", "DFOS V.0.3.9/autorun/autorun.check",
    "DFOS V.0.3.9/autorun/dfos", "DFOS V.0.3.9/autorun/dfos-plug", "DFOS V.0.3.9/autorun/plugins/a.so"], "Start DFOS?"), { version: "0.3.9" });
  assert.equal(p.id, "dfos");
  assert.equal(p.title, "DFOS");
  assert.equal(p.release, true);
  assert.deepEqual(p.files.map((f) => f.path).filter((x) => !x.startsWith("autorun/")), ["autorun.sh"]);
});

test("a program that is a folder (Melodee): found, installed into the menu as its release is, removed cleanly", () => {
  const p = readPackage(zipOf(["autorun.sh", "autorun/autorun.sh", "autorun/autorun.json", "autorun/autorun.check",
    "autorun/melodee/app", "autorun/melodee/VERSION"], "Start Melodee?"), { version: "0.13.1" });
  assert.equal(p.id, "melodee");
  assert.equal(p.title, "Melodee");
  const c = card({ top: [d("autorun"), f("autorun.sh")], autorun: [d("mods"), d("sampleboot")], sampleboot: true, mods: [] });
  const r = plan(c, p, { now });
  assert.equal(r.folder, "autorun/mods/Melodee/autorun/");
  assert.ok(paths(r).includes("autorun/mods/Melodee/autorun.sh"));
  const after = card({ ...c, mods: [{ name: "Melodee", files: ["autorun", "autorun.sh"], inner: ["autorun.json", "melodee"], install: null }] });
  assert.equal(plan(after, p, { now }).installed.folder, "autorun/mods/Melodee/autorun/");
  const rm = planRemove(after, "melodee", p).map((a) => `${a.op} ${a.path}`);
  assert.ok(rm.includes("remove-file autorun/mods/Melodee/autorun/melodee/app"));
  assert.ok(rm.includes("remove-dir-if-empty autorun/mods/Melodee/autorun/melodee"));
  assert.ok(rm.includes("remove-file autorun/mods/Melodee/autorun.sh"));
  // at the top level, the folder program counts as ours
  assert.equal(plan(card({ top: [d("autorun")], autorun: [d("melodee"), f("autorun.json")] }), p, { now }).installed.folder, "autorun/");
});

test("not a system: a plain message, no product named", () => {
  assert.throws(() => readPackage(zipOf(["photos/a.jpg"])), /^Error: this ZIP isn't a system for the MPC Sample: there is no autorun\/autorun.json in it$/);
  assert.throws(() => readPackage(zipOf(["autorun/autorun.sh", "autorun/autorun.json", "autorun/autorun.check"])), /there is no program/);
});

test("versions: compared number by number; Update only when the card's is older", () => {
  assert.ok(compareVersions("0.1.1", "0.1.0") > 0);
  assert.ok(compareVersions("0.1.10", "0.1.9") > 0);
  assert.ok(compareVersions("0.2", "0.1.9") > 0);
  assert.equal(compareVersions("1.0", "1.0.0"), 0);
  assert.ok(compareVersions("0.1.0", "0.1.1") < 0);
  assert.equal(compareVersions("unknown", "0.1.0"), null);
  assert.equal(installKind(null, "0.1.1"), "install");
  assert.equal(installKind({ version: "0.1.0" }, "0.1.1"), "update");
  assert.equal(installKind({ version: "0.1.1" }, "0.1.1"), "same");
  assert.equal(installKind({ version: "0.1.1" }, "0.1.0"), "older");
  assert.equal(installKind({ version: "unknown" }, "0.1.1"), "update");
  // what plan() reports for a card with our install.json
  const r = plan(card({ autorun: [f("beatworks"), f("autorun.json"), f("install.json")],
    top: [f("autorun.sh"), d("autorun"), d("BEATWORKS")], install: { product: "beatworks", version: "0.1.0" } }), pkg, { now });
  assert.equal(r.installed?.version, "0.1.0");
  assert.equal(installKind(r.installed, pkg.version), "update");
});
