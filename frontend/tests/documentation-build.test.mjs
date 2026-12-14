// Run after `npm run build`: node --test tests/documentation-build.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";

test("production docs have a physical entry for static-only hosts", async () => {
  const root = new URL("../dist/", import.meta.url);
  const index = await readFile(new URL("index.html", root), "utf8");
  const docIndex = await readFile(new URL("doc/index.html", root), "utf8");
  assert.equal(docIndex, index, "The docs entry must use the current build, not stale bundle URLs");
  const assets = [...docIndex.matchAll(/(?:src|href)="(\/assets\/[^"?#]+)"/g)];
  assert.ok(assets.length > 0, "The docs entry must reference the built app");
  for (const [, asset] of assets) {
    assert.ok((await stat(new URL(asset.slice(1), root))).isFile(), `Missing asset: ${asset}`);
  }
  assert.doesNotMatch(docIndex, /(?:src|href)="\.\/assets\//, "Nested /doc must load assets from the site root");
});
