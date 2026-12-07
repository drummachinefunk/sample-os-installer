// The page, one step at a time: product -> connect -> plan -> work -> done.
// The zip downloads in the background from the moment a product is chosen.
import { unzip, sha256 } from "./unzip.js?v=113c049106";
import { readPackage, plan, planRemove } from "./plan.js?v=113c049106";
import { scan, apply, verify } from "./card.js?v=113c049106";

const $ = (sel) => document.querySelector(sel);
const canWrite = "showDirectoryPicker" in window;

const S = {
  index: null, // releases/releases.json
  chosen: null, // {title}: what step 1 picked
  loading: 0, // bumps on each choice, so an older download can't land late
  progress: 0, // download progress, 0..1
  ready: null, // {pkg, files} once the chosen zip is downloaded and unpacked
  error: null, // or why it couldn't be
  root: null, // the card's FileSystemDirectoryHandle
  card: null, // scan() result
  now: null, // fixed per card pick: the backup folder's name
  backup: false,
  confirmed: false,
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

function show(step) {
  document.querySelectorAll("main > [data-step]").forEach((s) => { s.hidden = s.dataset.step !== step; });
  const at = ["product", "connect", "plan"].indexOf(step === "work" || step === "done" ? "plan" : step);
  document.querySelectorAll("#steps li").forEach((li, i) => {
    li.classList.toggle("now", i === at);
    li.classList.toggle("past", i < at);
  });
  window.scrollTo({ top: 0 });
}

// ---- step 1: what to install ----

async function loadIndex() {
  const box = $("#products");
  try {
    const res = await fetch("releases/releases.json", { cache: "no-cache" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    S.index = await res.json();
  } catch (e) {
    box.replaceChildren(note(`Couldn't load the list of releases (${e.message}). Reload the page to try again.`, true));
    return;
  }
  const tpl = $("#product-card");
  const older = [];
  box.replaceChildren();
  for (const product of S.index.products) {
    const latest = product.releases[0];
    if (!latest) continue;
    const card = tpl.content.firstElementChild.cloneNode(true);
    card.querySelector("img").src = product.image;
    card.querySelector(".title").textContent = product.title;
    card.querySelector(".tagline").textContent = product.tagline;
    card.querySelector(".meta").textContent = `Version ${latest.version}`;
    card.addEventListener("click", () => chooseRelease(product, latest));
    box.append(card);
    for (const r of product.releases.slice(1)) older.push([product, r]);
  }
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
  const text = entries.find((e) => e.path === "autorun/sampleboot.txt");
  const pkg = readPackage(entries, { ...meta, sampleBootTxt: text && new TextDecoder().decode(text.bytes) });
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
  const version = /-(\d+\.\d+\.\d+[^-]*)-sdcard\.zip$/i.exec(file.name)?.[1];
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
  const r = plan(S.card, pkg, { backup: S.backup, now: S.now });
  const where = S.card.name || "the card";

  if (r.blocked && !r.otherSystem) {
    box.replaceChildren(el("h1", {}, "That's not the card"), note(r.blocked, true),
      el("div", { class: "actions" }, button("Select again…", pickCard, "primary"), back));
    return;
  }

  let title;
  if (r.installed?.version === pkg.version) title = `${pkg.title} ${pkg.version} is already installed`;
  else if (r.installed) title = `Update ${pkg.title} ${r.installed.version === "unknown" ? "" : r.installed.version + " "}to ${pkg.version}`;
  else title = `Install ${pkg.title} ${pkg.version}`;

  const parts = [el("h1", {}, title),
    el("p", {}, `On ${where}.`, r.mode === "sampleboot" ? " It will be in the SampleBoot menu." : "",
      " Your samples and projects are kept.")];

  if (r.otherSystem) {
    parts.push(note(`${r.otherSystem[0].toUpperCase() + r.otherSystem.slice(1)} is installed here. It will be moved to a backup folder on the card; nothing is deleted.`),
      el("label", { class: "choice" },
        el("input", { type: "checkbox", checked: S.backup, onchange: (e) => { S.backup = e.target.checked; renderPlan(); } }),
        el("span", {}, `Move ${r.otherSystem} to `, el("code", {}, r.backupFolder))));
  }
  if (r.confirm) {
    parts.push(note(r.confirm),
      el("label", { class: "choice" },
        el("input", { type: "checkbox", checked: S.confirmed, onchange: (e) => { S.confirmed = e.target.checked; renderPlan(); } }),
        el("span", {}, "Yes, this is the MPC's card")));
  }
  for (const w of r.warnings) parts.push(note(w));

  if (r.actions.length) {
    parts.push(el("details", { class: "files-box" }, el("summary", {}, `Show the ${r.actions.length} files`),
      el("ul", { class: "files" }, r.actions.map((a) => el("li", {},
        el("span", { class: "tag" }, { "write-if-missing": "if missing", "write-text": "write" }[a.op] || a.op),
        el("span", { class: "path" }, a.op === "move" ? `${a.from} → ${a.to}` : a.path))))));
  }
  const canInstall = !r.blocked && (!r.confirm || S.confirmed);
  const remove = planRemove(S.card, pkg.id);
  parts.push(el("div", { class: "actions" },
    el("button", { class: "primary", disabled: !canInstall, onclick: () => run("install", r.actions, pkg) },
      r.installed?.version === pkg.version ? "Install again" : r.installed ? "Update" : "Install"),
    back,
    remove.length ? button(`Remove ${pkg.title}`, () => {
      if (confirm(`Remove ${pkg.title} from ${where}? Your samples and projects are kept.`)) run("remove", remove, pkg);
    }, "link danger") : null));
  box.replaceChildren(...parts);
}

// ---- writing ----

async function run(kind, actions, pkg) {
  $("#work-title").textContent = kind === "remove" ? `Removing ${pkg.title}…` : `Installing ${pkg.title}…`;
  const bar = $("#bar"), line = $("#work-line");
  bar.parentElement.classList.remove("verify");
  bar.style.width = "0";
  line.textContent = "";
  show("work");
  let failed = null, bad = [];
  try {
    const written = await apply(S.root, actions, S.ready.files, (i, n, a) => {
      bar.style.width = `${(i / n) * 100}%`;
      line.textContent = a.path || a.from;
    });
    if (written.length) {
      $("#work-title").textContent = "Checking…";
      bar.parentElement.classList.add("verify");
      bad = await verify(S.root, written, sha256, (i, n, path) => {
        bar.style.width = `${(i / n) * 100}%`;
        line.textContent = path;
      });
    }
  } catch (e) {
    failed = e;
  }
  if (failed || bad.length) {
    const why = failed ? (failed.name === "NotAllowedError" ? "The browser wasn't allowed to write to the card." : `${failed.message}.`)
      : "Some files didn't read back correctly. The card may be full, locked or failing.";
    $("#done").replaceChildren(el("h1", {}, "That didn't work"), note(why, true),
      el("p", {}, "Nothing you had is lost. Try again, or try another card."),
      el("div", { class: "actions" }, button("Try again", async () => { if (await rescan()) show("plan"); }, "primary")));
    show("done");
    return;
  }
  $("#done").replaceChildren(
    el("h1", { class: "big-ok" }, kind === "remove" ? `${pkg.title} is removed` : `${pkg.title} ${pkg.version} is installed`),
    el("ol", { class: "how" },
      el("li", {}, "Eject ", el("b", {}, S.card.name || "the card"), " on this computer (Finder or File Explorer)."),
      el("li", {}, "If the MPC is connected, turn off SD Card Access on it. If you used a card reader, put the card back in the MPC."),
      kind === "remove" ? null : el("li", {}, "Restart the MPC. ", S.card.sampleboot
        ? `Choose ${pkg.title} in the SampleBoot menu.`
        : "On firmware 1.4, Developer Mode has to be on, and the MPC asks before starting it.")),
    el("div", { class: "actions" }, button("Done", () => { S.root = S.card = null; show("product"); }, "link")));
  show("done");
}

// ---- start ----

if (!canWrite) {
  $("#unsupported").hidden = false;
} else {
  $("#steps").hidden = false;
  $("#pick").addEventListener("click", pickCard);
  document.querySelectorAll("[data-back]").forEach((b) => b.addEventListener("click", () => show(b.dataset.back)));
  setupDrop();
  show("product");
  loadIndex();
}
