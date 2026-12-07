import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { unzip, crc32, sha256 } from "../js/unzip.js";
import { readPackage, readSampleBoot } from "../js/plan.js";

const site = new URL("..", import.meta.url).pathname;
const index = JSON.parse(readFileSync(`${site}releases/releases.json`, "utf8"));

test("crc32 of a known string", () => {
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
});

for (const product of index.products) {
  for (const r of product.releases) {
    test(`${r.zip}: listed checksum, every file matches unzip(1), a usable package`, async () => {
      const zip = readFileSync(site + r.zip);
      assert.equal(zip.length, r.size);
      assert.equal(createHash("sha256").update(zip).digest("hex"), r.sha256);
      const entries = await unzip(zip);
      const listed = execFileSync("unzip", ["-Z1", site + r.zip], { encoding: "utf8" }).trim().split("\n").filter((n) => !n.endsWith("/"));
      assert.deepEqual(entries.map((e) => e.path).sort(), listed.sort());
      for (const e of entries) {
        const want = execFileSync("unzip", ["-p", site + r.zip, e.path], { maxBuffer: 64 << 20 });
        assert.equal(await sha256(e.bytes), createHash("sha256").update(want).digest("hex"), e.path);
      }
      const text = entries.find((e) => e.path === "autorun/sampleboot.txt");
      const pkg = readPackage(entries, { version: r.version, sampleBootTxt: new TextDecoder().decode(text.bytes) });
      assert.equal(pkg.id, product.id);
      assert.equal(pkg.title, product.title);
    });
  }
}

test("every zip in releases/ is listed", () => {
  const listed = new Set(index.products.flatMap((p) => p.releases.map((r) => r.zip)));
  if (index.sampleboot) listed.add(index.sampleboot.zip);
  for (const dir of readdirSync(`${site}releases`, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    for (const f of readdirSync(`${site}releases/${dir.name}`)) {
      if (f.endsWith(".zip")) assert.ok(listed.has(`releases/${dir.name}/${f}`), `${f} is not in releases.json`);
    }
  }
});

test("not a zip", async () => {
  await assert.rejects(unzip(new Uint8Array(100)), /not a zip/);
});

test("the hosted SampleBoot zip: checksum, card files, licence", async () => {
  const sb = index.sampleboot;
  const zip = readFileSync(site + sb.zip);
  assert.equal(createHash("sha256").update(zip).digest("hex"), sb.sha256);
  const pkg = readSampleBoot(await unzip(zip), { version: sb.version });
  const paths = pkg.files.map((f) => f.path);
  assert.ok(paths.includes("autorun.sh"));
  assert.ok(paths.includes("autorun/sampleboot/sampleboot-ui"));
  assert.ok(paths.includes("autorun/sampleboot/LICENSE.txt"));
  assert.ok(!paths.some((p) => p.startsWith("tools/") || p.endsWith("README.md")));
});
