// The page: choose a release (or a zip), choose the card, check the plan, install, verify.
import { unzip, sha256 } from "./unzip.js";
import { readPackage, plan, planRemove } from "./plan.js";
import { scan, apply, verify } from "./card.js";

const $ = (sel) => document.querySelector(sel);
const canWrite = "showDirectoryPicker" in window;

const S = {
  index: null, // releases/releases.json
  chosen: null, // {product, release} or {file}
  pkg: null, // readPackage() result
  files: null, // Map zip path -> {bytes, sha}
  loading: 0, // bumps on each choice, so an older download can't land late
  root: null, // the card's FileSystemDirectoryHandle
  card: null, // scan() result
  now: null, // fixed per card pick: the backup folder's name
  backup: false,
  confirmed: false,
  busy: false,
};

// ---- small DOM helpers ----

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

function status(box, kind, ...content) {
  box.hidden = false;
  box.className = `status ${kind}`;
  box.replaceChildren(...content);
}

const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;

function enable(step, on) {
  $(step).setAttribute("aria-disabled", on ? "false" : "true");
}

// ---- step 1: the release ----

async function loadIndex() {
  const box = $("#products");
  try {
    const res = await fetch("releases/releases.json", { cache: "no-cache" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    S.index = await res.json();
  } catch (e) {
    box.replaceChildren(el("p", { class: "dim" },
      `Couldn't load the list of releases (${e.message}). If you opened this page from a file, use a zip you have, below.`));
    $(".own-zip").open = true;
    return;
  }
  const tpl = $("#product-card");
  box.replaceChildren();
  for (const product of S.index.products) {
    if (!product.releases.length) continue;
    const card = tpl.content.firstElementChild.cloneNode(true);
    card.dataset.id = product.id;
    card.querySelector("img").src = product.image;
    card.querySelector("img").alt = `${product.title} on the MPC Sample's screen`;
    card.querySelector("h3").textContent = product.title;
    card.querySelector(".tagline").textContent = product.tagline;
    const select = card.querySelector(".version");
    product.releases.forEach((r, i) => select.append(el("option", { value: i }, i === 0 ? `${r.version} (latest)` : r.version)));
    const showMeta = () => {
      const r = product.releases[select.value];
      card.querySelector(".meta").textContent = `${r.date} · ${mb(r.size)}${r.notes ? " · " + r.notes : ""}`;
      card.querySelector(".download").href = r.zip;
    };
    select.addEventListener("change", () => {
      showMeta();
      if (S.chosen?.product === product) chooseRelease(product, product.releases[select.value], card);
    });
    showMeta();
    // Chrome and Edge fetch the zip in the background on Choose; the link is only for
    // browsers that can't write to the card, which copy it by hand.
    const choose = card.querySelector(".choose");
    if (!canWrite) choose.hidden = true;
    else card.querySelector(".download").hidden = true;
    choose.addEventListener("click", () => chooseRelease(product, product.releases[select.value], card));
    box.append(card);
  }
}

async function download(url, size, onProgress) {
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
    onProgress(Math.min(1, got / total));
  }
  const out = new Uint8Array(got);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

async function usePackage(token, zipBytes, meta) {
  const entries = await unzip(zipBytes);
  const text = entries.find((e) => e.path === "autorun/sampleboot.txt");
  const pkg = readPackage(entries, { ...meta, sampleBootTxt: text && new TextDecoder().decode(text.bytes) });
  const files = new Map();
  for (const e of pkg.files) files.set(e.path, { bytes: e.bytes, sha: await sha256(e.bytes) });
  if (token !== S.loading) return;
  S.pkg = pkg;
  S.files = files;
  status($("#package-status"), "ok", `${pkg.title} ${pkg.version} is ready: ${pkg.files.length} files, checked.`);
  afterPackage();
}

async function chooseRelease(product, release, cardEl) {
  if (S.busy) return;
  const token = ++S.loading;
  S.chosen = { product, release };
  S.pkg = S.files = null;
  document.querySelectorAll(".product").forEach((c) => c.classList.toggle("chosen", c === cardEl));
  const box = $("#package-status");
  afterPackage();
  try {
    status(box, "busy", `Downloading ${product.title} ${release.version}…`);
    const bytes = await download(release.zip, release.size, (f) => {
      if (token === S.loading) status(box, "busy", `Downloading ${product.title} ${release.version}… ${Math.round(f * 100)}%`);
    });
    if ((await sha256(bytes)) !== release.sha256) throw new Error("the downloaded zip doesn't match its checksum. Try again");
    await usePackage(token, bytes, { title: product.title, version: release.version });
  } catch (e) {
    if (token === S.loading) status(box, "error", `${product.title} ${release.version}: ${e.message}.`);
  }
}

async function chooseFile(file) {
  if (S.busy || !file) return;
  const token = ++S.loading;
  S.chosen = { file };
  S.pkg = S.files = null;
  document.querySelectorAll(".product").forEach((c) => c.classList.remove("chosen"));
  const box = $("#package-status");
  afterPackage();
  try {
    status(box, "busy", `Reading ${file.name}…`);
    const version = /-(\d+\.\d+\.\d+[^-]*)-sdcard\.zip$/i.exec(file.name)?.[1];
    await usePackage(token, new Uint8Array(await file.arrayBuffer()), { version });
  } catch (e) {
    if (token === S.loading) status(box, "error", `${file.name}: ${e.message}.`);
  }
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

function afterPackage() {
  $("#pick").disabled = !canWrite || !S.chosen || S.busy;
  enable("#step-card", canWrite && !!S.chosen);
  $("#step-done").hidden = true;
  renderPlan();
}

// ---- step 2: the card ----

async function pickCard() {
  try {
    S.root = await window.showDirectoryPicker({ id: "mpc-card", mode: "readwrite" });
  } catch (e) {
    if (e.name !== "AbortError") status($("#card-status"), "error", `Couldn't open that folder: ${e.message}`);
    return;
  }
  S.now = new Date();
  S.backup = S.confirmed = false;
  $("#step-done").hidden = true;
  await rescan();
}

async function rescan() {
  const box = $("#card-status");
  try {
    status(box, "busy", `Reading ${S.root.name}…`);
    S.card = await scan(S.root);
    status(box, "ok", "Card: ", el("b", {}, S.card.name),
      S.card.sampleboot ? " · SampleBoot is on it" : "", ` · ${S.card.top.length} things at the top level`);
  } catch (e) {
    S.card = null;
    status(box, "error", `Couldn't read ${S.root.name}: ${e.message}`);
  }
  renderPlan();
}

// ---- step 3: the plan ----

const TAGS = { write: ["write", "new"], "write-if-missing": ["if missing", "keep"], "write-text": ["write", "new"],
  move: ["move", "move"], remove: ["remove", "remove"] };

function fileList(actions) {
  return el("ul", { class: "files" }, actions.map((a) => {
    const [label, cls] = TAGS[a.op];
    const path = a.op === "move" ? `${a.from} → ${a.to}` : a.path;
    return el("li", {}, el("span", { class: `tag ${cls}` }, label), el("span", { class: "path" }, path));
  }));
}

function summary(r, pkg) {
  const where = r.mode === "sampleboot" ? `in SampleBoot's menu (${r.folder})` : "at the top of the card";
  if (r.installed) {
    const from = r.installed.version;
    if (from === pkg.version) return `${pkg.title} ${pkg.version} is already ${where}. This installs it again.`;
    return `${pkg.title} ${from} is ${where}. This updates it to ${pkg.version}.`;
  }
  return `This installs ${pkg.title} ${pkg.version} ${where}.`;
}

function renderPlan() {
  const box = $("#plan");
  const ready = S.pkg && S.card;
  enable("#step-plan", !!ready);
  if (!ready) {
    box.replaceChildren(el("p", { class: "dim" },
      !S.chosen ? "Choose a system and the card first." : !S.pkg ? "Waiting for the zip…" : "Now choose the card."));
    return;
  }
  const r = plan(S.card, S.pkg, { backup: S.backup, now: S.now });
  const parts = [];
  const blockedByOther = r.otherSystem && !S.backup;

  if (r.blocked && !blockedByOther) {
    parts.push(el("div", { class: "warning alert" }, r.blocked),
      el("div", { class: "actions" }, el("button", { onclick: pickCard }, "Choose another folder…")));
    box.replaceChildren(...parts);
    return;
  }
  parts.push(el("p", { class: "summary" }, blockedByOther ? r.blocked : summary(r, S.pkg)));

  if (r.otherSystem) {
    parts.push(el("label", { class: "choice" },
      el("input", { type: "checkbox", checked: S.backup, onchange: (e) => { S.backup = e.target.checked; renderPlan(); } }),
      el("span", {}, `Move ${r.otherSystem} into a backup folder `, el("code", {}, r.backupFolder || "OS-BACKUP-<date>"),
        ` at the top of the card. Nothing is deleted: to go back to it, delete `, el("code", {}, "autorun"),
        " and move its folders back out. (To keep both and choose at power-on, install ",
        el("a", { href: "https://sampleboot.com", target: "_blank", rel: "noopener" }, "SampleBoot"), " first.)")));
  }
  if (r.confirm) {
    parts.push(el("div", { class: "warning" }, r.confirm),
      el("label", { class: "choice" },
        el("input", { type: "checkbox", checked: S.confirmed, onchange: (e) => { S.confirmed = e.target.checked; renderPlan(); } }),
        el("span", {}, "Yes, this is the MPC's SD card.")));
  }
  for (const w of r.warnings) parts.push(el("div", { class: "warning" }, w));

  if (!blockedByOther) {
    const data = S.pkg.id.toUpperCase();
    parts.push(el("p", { class: "dim" }, "Your own files stay as they are: ", el("code", {}, `${data}/`),
      " (samples, projects, settings) is never replaced, and its read-me files are only added if missing."));
    parts.push(fileList(r.actions));
  }
  const canInstall = !r.blocked && (!r.confirm || S.confirmed) && !S.busy;
  const remove = planRemove(S.card, S.pkg.id);
  parts.push(el("div", { class: "actions" },
    el("button", { class: "primary", disabled: !canInstall, onclick: () => run("install", r.actions) },
      r.installed ? (r.installed.version === S.pkg.version ? "Install again" : "Update") : "Install"),
    el("button", { onclick: pickCard, disabled: S.busy }, "Choose another card…"),
    remove.length ? el("button", { class: "danger", disabled: S.busy, onclick: () => {
      if (confirm(`Remove ${S.pkg.title} from ${S.card.name}? Its program folder goes; ${S.pkg.id.toUpperCase()}/ (your samples and projects) stays.`)) run("remove", remove);
    } }, `Remove ${S.pkg.title}…`) : null));
  parts.push(el("div", { id: "run" }));
  box.replaceChildren(...parts);
}

// ---- step 4: writing ----

async function run(kind, actions) {
  S.busy = true;
  renderPlan();
  $("#pick").disabled = true;
  const out = $("#run");
  const bar = el("div");
  const progress = el("div", { class: "progress" }, bar);
  const line = el("p", { class: "dim" });
  out.replaceChildren(progress, line);
  let failed = null, bad = [];
  try {
    const written = await apply(S.root, actions, S.files, (i, n, a, outcome) => {
      bar.style.width = `${(i / n) * 100}%`;
      line.textContent = `${outcome === "kept" ? "Kept" : a.op === "remove" ? "Removed" : a.op === "move" ? "Moved" : "Wrote"} ${a.path || a.from} (${i} of ${n})`;
    });
    if (written.length) {
      progress.classList.add("verify");
      bad = await verify(S.root, written, sha256, (i, n, path) => {
        bar.style.width = `${(i / n) * 100}%`;
        line.textContent = `Checked ${path} (${i} of ${n})`;
      });
    }
  } catch (e) {
    failed = e;
  }
  S.busy = false;
  $("#pick").disabled = false;
  if (failed || bad.length) {
    const why = failed ? `${failed.name === "NotAllowedError" ? "The browser was not allowed to write to the card" : failed.message}.`
      : `These files don't read back as written: ${bad.join(", ")}. The card may be full, locked or failing.`;
    await rescan();
    $("#run").replaceChildren(el("div", { class: "warning alert" },
      `Something went wrong: ${why} Nothing you had is lost: files are only replaced whole. Try again, or try another card.`));
    return;
  }
  await rescan();
  showDone(kind);
}

function showDone(kind) {
  const pkg = S.pkg;
  const done = $("#done");
  const sb = S.card?.sampleboot;
  done.replaceChildren(
    el("p", { class: "summary" }, kind === "remove"
      ? `${pkg.title} is off the card. Your ${pkg.id.toUpperCase()}/ folder is still there.`
      : `${pkg.title} ${pkg.version} is on the card, and every file was read back and checked.`),
    el("p", {}, el("b", {}, "Eject the card before you take it out: "),
      "on a Mac, the eject button next to it in the Finder; on Windows, right-click it in File Explorer and choose Eject."),
    kind === "remove" ? null : el("p", {}, "Put it in the MPC and switch on. ", sb
      ? `${pkg.title} is in SampleBoot's menu: turn the encoder to it and push.`
      : "On firmware 1.3.0.12 it starts by itself; on 1.4 (Developer Mode on) the MPC asks first: answer Start."),
  );
  $("#step-done").hidden = false;
  $("#step-done").scrollIntoView({ behavior: "smooth", block: "start" });
}

// ---- start ----

if (!canWrite) $("#unsupported").hidden = false;
$("#pick").addEventListener("click", pickCard);
setupDrop();
loadIndex();
