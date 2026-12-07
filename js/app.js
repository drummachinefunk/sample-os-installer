// The page, one step at a time: product -> connect -> plan -> work -> done.
// The zip downloads in the background from the moment a product is chosen.
import { unzip, sha256 } from "./unzip.js?v=d3492ea59b";
import { readPackage, readSampleBoot, plan, planRemove, installKind } from "./plan.js?v=d3492ea59b";
import { scan, apply, verify } from "./card.js?v=d3492ea59b";

const $ = (sel) => document.querySelector(sel);
const canWrite = "showDirectoryPicker" in window;

const S = {
  index: null, // releases/releases.json
  firmware: localStorage.getItem("firmware"), // the MPC's firmware, as the user said (remembered)
  chosen: null, // {title}: what step 1 picked
  loading: 0, // bumps on each choice, so an older download can't land late
  progress: 0, // download progress, 0..1
  ready: null, // {pkg, files} once the chosen zip is downloaded and unpacked
  error: null, // or why it couldn't be
  root: null, // the card's FileSystemDirectoryHandle
  card: null, // scan() result
  now: null, // fixed per card pick: the backup folder's name
  backup: false,
  sampleboot: null, // install SampleBoot too: true / false, null = the default for this card
  confirmed: false,
  sb: { started: false, ready: null, error: null }, // SampleBoot's zip: {pkg, files} once fetched
};

// ---- helpers ----

function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (v === true) e.setAttribute(k, "");
    else if (v !== false && v != null) e.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k);
  return e;
}

const note = (text, alert = false) => el("div", { class: alert ? "note alert" : "note" }, text);
const button = (label, onclick, cls = "") => el("button", { class: cls, onclick }, label);
const onStep = (step) => !$(`main > [data-step=${step}]`).hidden;

// step "done" with ok: the finished screen (every step ticked); without: the failure screen, still
// on Install. Nothing moves on by itself from either.
function show(step, ok = false) {
  document.querySelectorAll("main > [data-step]").forEach((s) => { s.hidden = s.dataset.step !== step; });
  const at = ["firmware", "product", "connect", "plan", "done"]
    .indexOf(step === "work" || (step === "done" && !ok) ? "plan" : step);
  document.querySelectorAll("#steps li").forEach((li, i) => {
    li.classList.toggle("now", i === at);
    li.classList.toggle("past", i < at);
  });
  window.scrollTo({ top: 0 });
}

// ---- step 1: the MPC's firmware ----

const is14 = () => /^1\.4\./.test(S.firmware || "");
const supports = (release) => !release.firmware || release.firmware.includes(S.firmware);

function renderFirmwares(other = false) {
  const list = S.index?.firmware || ["1.3.0.12", "1.4.0.7", "1.4.0.8"];
  $("#firmwares").replaceChildren(...list.map((v) => el("button", {
    class: v === S.firmware && !other ? "chosen" : "",
    onclick: () => {
      S.firmware = v;
      localStorage.setItem("firmware", v);
      renderFirmwares();
      renderProducts();
      show("product");
    },
  }, v)),
  el("button", { class: other ? "chosen" : "", onclick: () => renderFirmwares(true) }, "Other"),
  other ? note(`These systems only run on firmware ${list.join(", ").replace(/, ([^,]*)$/, " or $1")}. Other firmware versions aren't supported yet.`, true) : "");
}

// ---- step 2: what to install ----

async function loadIndex() {
  try {
    const res = await fetch("releases/releases.json", { cache: "no-cache" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    S.index = await res.json();
  } catch (e) {
    $("#products").replaceChildren(note(`Couldn't load the list of releases (${e.message}). Reload the page to try again.`, true));
    return;
  }
  renderFirmwares();
  renderProducts();
}

// Each product's newest release for this firmware; one without any is shown greyed out.
function renderProducts() {
  if (!S.index) return;
  const box = $("#products");
  const tpl = $("#product-card");
  const older = [];
  box.replaceChildren();
  for (const product of S.index.products) {
    const fits = product.releases.filter(supports);
    const latest = fits[0];
    if (!product.releases.length) continue;
    const card = tpl.content.firstElementChild.cloneNode(true);
    card.querySelector("img").src = product.image;
    card.querySelector(".title").textContent = product.title;
    card.querySelector(".tagline").textContent = product.tagline;
    card.querySelector(".meta").textContent = latest ? `Version ${latest.version}` : `Not for firmware ${S.firmware}`;
    card.disabled = !latest;
    if (latest) card.addEventListener("click", () => chooseRelease(product, latest));
    box.append(card);
    for (const r of fits.slice(1)) older.push([product, r]);
  }
  document.querySelector(".versions")?.remove();
  if (older.length) {
    const select = el("select", { "aria-label": "Older version" }, el("option", { value: "" }, "Choose…"),
      older.map(([p, r], i) => el("option", { value: i }, `${p.title} ${r.version}`)));
    select.addEventListener("change", () => select.value && chooseRelease(...older[select.value]));
    box.after(el("div", { class: "versions" }, "Older version:", select));
  }
}

async function download(url, size, token) {
  const res = await fetch(url, { cache: "no-cache" });
  if (!res.ok) throw new Error(`the download failed (HTTP ${res.status})`);
  const total = Number(res.headers.get("content-length")) || size;
  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    if (token === S.loading) {
      S.progress = Math.min(1, got / total);
      const bar = $("#download-bar");
      if (bar) bar.style.width = `${Math.round(S.progress * 100)}%`;
    }
  }
  const out = new Uint8Array(got);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

async function openZip(bytes, meta) {
  const entries = await unzip(bytes);
  const pkg = readPackage(entries, meta);
  const files = new Map();
  for (const e of pkg.files) files.set(e.path, { bytes: e.bytes, sha: await sha256(e.bytes) });
  return { pkg, files };
}

function choose(title, work) {
  const token = ++S.loading;
  Object.assign(S, { chosen: { title }, progress: 0, ready: null, error: null });
  work(token).then(
    (r) => { if (token === S.loading) S.ready = r; },
    (e) => { if (token === S.loading) S.error = e; },
  ).then(() => { if (token === S.loading && onStep("plan")) renderPlan(); });
  show("connect");
}

function chooseRelease(product, release) {
  choose(product.title, async (token) => {
    const bytes = await download(release.zip, release.size, token);
    if ((await sha256(bytes)) !== release.sha256) throw new Error("the download was damaged. Try again");
    return openZip(bytes, { title: product.title, version: release.version });
  });
}

function chooseFile(file) {
  if (!file) return;
  const version = /(\d+\.\d+\.\d+(?:\.\d+)?)/.exec(file.name)?.[1]; // any version in the name
  choose(file.name, async () => openZip(new Uint8Array(await file.arrayBuffer()), { version }));
}

function setupDrop() {
  const drop = $("#drop");
  $("#zip-file").addEventListener("change", (e) => chooseFile(e.target.files[0]));
  drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => {
    e.preventDefault();
    drop.classList.remove("over");
    chooseFile(e.dataTransfer.files[0]);
  });
}

// ---- step 2: connect ----

async function pickCard() {
  const err = $("#connect-error");
  err.replaceChildren();
  try {
    S.root = await window.showDirectoryPicker({ id: "mpc-card", mode: "readwrite" });
  } catch (e) {
    if (e.name !== "AbortError") {
      err.replaceChildren(note(`Couldn't open it: ${e.message}`, true));
      show("connect");
    }
    return;
  }
  S.now = new Date();
  S.backup = S.confirmed = false;
  S.sampleboot = null;
  if (await rescan()) show("plan");
}

async function rescan() {
  try {
    S.card = await scan(S.root);
  } catch (e) {
    S.card = null;
    $("#connect-error").replaceChildren(note(`Couldn't read ${S.root.name}: ${e.message}`, true));
    show("connect");
    return false;
  }
  renderPlan();
  return true;
}

// ---- step 3: the plan ----

// SampleBoot's zip, fetched the first time the option is shown (it is small).
async function loadSampleBoot() {
  if (S.sb.started || !S.index?.sampleboot) return;
  S.sb.started = true;
  const sb = S.index.sampleboot;
  try {
    const res = await fetch(sb.zip, { cache: "no-cache" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if ((await sha256(bytes)) !== sb.sha256) throw new Error("the download was damaged");
    const entries = await unzip(bytes);
    const files = new Map();
    for (const e of entries) files.set(`sb:${e.path}`, { bytes: e.bytes, sha: await sha256(e.bytes) });
    S.sb.ready = { pkg: readSampleBoot(entries, { version: sb.version }), files };
  } catch (e) {
    S.sb.error = e;
  }
  if (onStep("plan")) renderPlan();
}

const capital = (t) => t[0].toUpperCase() + t.slice(1);

// A choice as a card: a radio button, a title, a line under it.
function option(checked, onchange, title, detail) {
  return el("label", { class: checked ? "option chosen" : "option" },
    el("input", { type: "radio", name: "option", checked, onchange }),
    el("span", {}, el("b", {}, title), el("span", { class: "dim" }, detail)));
}

function renderPlan() {
  const box = $("#plan");
  const back = button("Back", () => show("connect"), "link");
  if (S.error) {
    box.replaceChildren(el("h1", {}, "The download didn't work"), note(`${S.error.message}.`, true),
      el("div", { class: "actions" }, button("Choose again", () => show("product"), "primary")));
    return;
  }
  if (!S.ready) {
    box.replaceChildren(el("h1", {}, `Downloading ${S.chosen.title}…`),
      el("div", { class: "progress" }, el("div", { id: "download-bar", style: `width:${Math.round(S.progress * 100)}%` })),
      el("div", { class: "actions" }, back));
    return;
  }
  const { pkg } = S.ready;
  const where = S.card.name || "the card";
  const base = plan(S.card, pkg, { backup: S.backup, now: S.now });
  if (base.blocked && !base.otherSystem) {
    box.replaceChildren(el("h1", {}, "That's not the card"), note(base.blocked, true),
      el("div", { class: "actions" }, button("Select again…", pickCard, "primary"), back));
    return;
  }

  // SampleBoot: offered when the card lacks it; the default when another system would otherwise
  // have to be moved aside.
  const sbInfo = S.index?.sampleboot;
  const offerSB = !S.card.sampleboot && !!sbInfo && !S.sb.error;
  const withSB = offerSB && (S.sampleboot ?? !!base.otherSystem);
  if (withSB) loadSampleBoot();
  const sbWaiting = withSB && !S.sb.ready;
  const r = withSB && S.sb.ready ? plan(S.card, pkg, { now: S.now, sampleboot: S.sb.ready.pkg }) : base;

  // What is on the card decides the words: Install, Update (newer), Install again, or an older one.
  const kind = installKind(r.installed, pkg.version);
  const had = r.installed?.version;
  const title = kind === "same" ? `${pkg.title} ${pkg.version} is already installed`
    : kind === "update" ? `Update ${pkg.title} ${had === "unknown" ? "" : had + " "}to ${pkg.version}`
    : kind === "older" ? `Go back from ${pkg.title} ${had} to ${pkg.version}`
    : `Install ${pkg.title} ${pkg.version}`;

  const parts = [el("h1", {}, title)];
  const latest = S.index?.products.find((p) => p.id === pkg.id)?.releases.filter(supports)[0];
  if (kind === "older") parts.push(note(`${pkg.version} is older than the ${had} on this card.`));
  else if (latest && kind !== "install" && installKind(r.installed, latest.version) === "update" &&
           latest.version !== pkg.version)
    parts.push(note(`${pkg.title} ${latest.version} is the newest version.`));
  const otherFound = base.otherSystem && offerSB;
  if (otherFound) {
    // Another OS at the top level: SampleBoot (both kept, chosen at power-on) or a backup of it.
    const other = base.otherSystem === "another system" ? "the other OS" : base.otherSystem;
    parts.push(el("p", {}, base.otherSystem === "another system" ? "This card already has another custom OS." : ["This card already has ", el("b", {}, base.otherSystem), "."],
      ` To keep it next to ${pkg.title}, we suggest adding SampleBoot: at power-on it lets you choose which system to start, including the stock one.`),
      el("div", { class: "options" },
        option(withSB, () => { S.sampleboot = true; S.backup = false; renderPlan(); },
          "Install SampleBoot", `${capital(other)}, ${pkg.title} and the stock OS will be in its menu.`),
        option(!withSB, () => { S.sampleboot = false; S.backup = true; renderPlan(); },
          `Back up ${other}`, el("span", {}, "It moves to ", el("code", {}, base.backupFolder), ` on the card, and ${pkg.title} takes its place.`))));
  } else if (withSB) {
    parts.push(el("p", {}, `On ${where}, with SampleBoot: a menu at power-on to choose the system. `,
      "Your samples and projects are kept."));
  } else {
    parts.push(el("p", {}, `On ${where}.`, r.mode === "sampleboot" ? " It will be in the SampleBoot menu." : "",
      " Your samples and projects are kept."));
  }

  if (otherFound) {
    // asked above
  } else if (base.otherSystem) { // (SampleBoot can't be offered: only the backup)
    parts.push(note(`${capital(base.otherSystem)} is installed here. It will be moved to a backup folder on the card; nothing is deleted.`),
      el("label", { class: "choice" },
        el("input", { type: "checkbox", checked: S.backup, onchange: (e) => { S.backup = e.target.checked; renderPlan(); } }),
        el("span", {}, `Move ${base.otherSystem} to `, el("code", {}, base.backupFolder))));
  } else if (offerSB) {
    parts.push(el("label", { class: "choice" },
      el("input", { type: "checkbox", checked: withSB, onchange: (e) => { S.sampleboot = e.target.checked; renderPlan(); } }),
      el("span", {}, el("b", {}, "Also install SampleBoot"), ": a menu at power-on to choose between systems, so other OSes can go on this card too")));
  }
  if (withSB) {
    parts.push(el("p", { class: "dim small" }, sbWaiting ? `Getting SampleBoot ${sbInfo.version}… ` : "",
      el("a", { href: sbInfo.url, target: "_blank", rel: "noopener" }, `SampleBoot ${sbInfo.version}`),
      ` by ${sbInfo.author}, ${sbInfo.license} licence.`));
  }
  if (S.sb.error && !S.card.sampleboot) parts.push(note(`SampleBoot couldn't be downloaded (${S.sb.error.message}).`, true));
  if (r.confirm) {
    parts.push(note(r.confirm),
      el("label", { class: "choice" },
        el("input", { type: "checkbox", checked: S.confirmed, onchange: (e) => { S.confirmed = e.target.checked; renderPlan(); } }),
        el("span", {}, "Yes, this is the MPC's card")));
  }
  for (const w of r.warnings) parts.push(note(w));
  if (!r.blocked) parts.push(el("p", { class: "dim small" },
    "Chrome may ask about .sh files: they are the scripts the MPC starts the system with. Allow them to finish the install."));

  const canInstall = !r.blocked && !sbWaiting && (!r.confirm || S.confirmed);
  const remove = planRemove(S.card, pkg.id, pkg);
  const files = withSB && S.sb.ready ? new Map([...S.ready.files, ...S.sb.ready.files]) : S.ready.files;
  parts.push(el("div", { class: "actions" },
    el("button", { class: "primary", disabled: !canInstall, onclick: () => run(kind === "update" ? "update" : "install", r, files, pkg) },
      kind === "same" ? "Install again" : kind === "update" ? "Update" : kind === "older" ? `Install ${pkg.version}` : "Install"),
    back,
    remove.length ? button(`Remove ${pkg.title}`, () => {
      if (confirm(`Remove ${pkg.title} from ${where}? Your samples and projects are kept.`)) run("remove", { actions: remove, mode: r.mode }, files, pkg);
    }, "link danger") : null));
  box.replaceChildren(...parts);
}

// ---- writing ----

async function run(kind, r, files, pkg) {
  $("#work-title").textContent = kind === "remove" ? `Removing ${pkg.title}…`
    : kind === "update" ? `Updating ${pkg.title}…` : `Installing ${pkg.title}…`;
  // One bar for writing and checking, nothing about files: just that it is going.
  const bar = $("#bar");
  const progress = (part) => { bar.style.width = `${part * 100}%`; };
  progress(0);
  show("work");
  let failed = null, bad = [];
  const keptDirs = []; // folders Remove left: something not ours is in them
  try {
    const written = await apply(S.root, r.actions, files, (i, n, a, outcome) => {
      progress((i / n) * (kind === "remove" ? 1 : 0.85));
      if (a.op === "remove-dir-if-empty" && outcome === "kept") keptDirs.push(a.path);
    });
    if (written.length) {
      bad = await verify(S.root, written, sha256, (i, n) => progress(0.85 + (i / n) * 0.15));
    }
  } catch (e) {
    failed = e;
  }
  if (failed || bad.length) {
    const why = failed ? (failed.name === "NotAllowedError" ? "The browser wasn't allowed to write to the card." : `${failed.message}.`)
      : "Some files didn't read back correctly. The card may be full, locked or failing.";
    $("#done").replaceChildren(el("h1", {}, "That didn't work"), note(why, true),
      el("p", {}, kind === "remove" ? "Your samples and projects are untouched. Try again: it picks up where it stopped."
        : "Nothing is deleted. If a system was being moved, it is in a SAMPLEBOOT-MOVE or OS-BACKUP folder on the card. Try again, or try another card."),
      el("div", { class: "actions" }, button("Try again", async () => { if (await rescan()) show("plan"); }, "primary")));
    show("done");
    return;
  }
  const kept = r.sampleBoot?.kept;
  $("#done").replaceChildren(
    el("h1", { class: "big-ok" }, kind === "remove" ? `${pkg.title} is removed`
      : kind === "update" ? `${pkg.title} is updated to ${pkg.version}${r.sampleBoot ? " and SampleBoot is installed" : ""}`
      : `${pkg.title} ${pkg.version}${r.sampleBoot ? " and SampleBoot are" : " is"} installed`),
    el("ol", { class: "how" },
      el("li", {}, "Eject ", el("b", {}, S.card.name || "the card"), " on this computer (Finder or File Explorer)."),
      el("li", {}, "If the MPC is connected, turn off SD Card Access on it. If you used a card reader, put the card back in the MPC."),
      // Firmware 1.4's steps, as SampQOL's install notes give them.
      kind === "remove" || !is14() ? null : el("li", {}, "If Developer Mode isn't on yet: push ", el("b", {}, "SHIFT + PAD 8"),
        " (MIDI Config), then ", el("b", {}, "B2"), " (Settings). In ", el("b", {}, "DEV ENHANCEMENTS (BETA)"), ", set ",
        el("b", {}, "Dev Enhancements (Beta)"), " to On, then ", el("b", {}, "Developer Mode"),
        " to On. Push OK at each warning. Turn off the MPC with the power button and push Yes: the MPC keeps Developer Mode only after this power off."),
      kind === "remove" ? null : is14()
        ? el("li", {}, "Turn on the MPC with the card in. It asks \"Autorun script ... Do you want to run it now?\": push ", el("b", {}, "Yes"),
          " at once, the question shows for about 1 second only. Missed it? Wait until the project is loaded, then take the card out and put it back in: the MPC asks again.",
          r.mode === "sampleboot" ? ` Then, in the SampleBoot menu, turn the encoder to ${pkg.title}${kept ? ` (or ${kept})` : ""} and push it.` : "")
        : el("li", {}, "Restart the MPC. ",
          r.mode === "sampleboot" ? `In the SampleBoot menu, turn the encoder to ${pkg.title}${kept ? ` (or ${kept})` : ""} and push it.`
          : `It asks "Start ${pkg.title}?": choose Start.`)),
    keptDirs.length ? el("p", { class: "dim small" },
      `Files on the card that weren't from ${pkg.title} are kept in `,
      el("code", {}, keptDirs.sort((a, b) => a.length - b.length)[0] + "/"), ".") : "",
    el("div", { class: "actions" }, button("Install something else", () => { S.root = S.card = null; show("firmware"); })));
  show("done", true);
}

// ---- start ----

if (!canWrite) {
  $("#unsupported").hidden = false;
} else {
  $("#steps").hidden = false;
  $("#pick").addEventListener("click", pickCard);
  document.querySelectorAll("[data-back]").forEach((b) => b.addEventListener("click", () => show(b.dataset.back)));
  setupDrop();
  renderFirmwares();
  show("firmware");
  loadIndex();
}
