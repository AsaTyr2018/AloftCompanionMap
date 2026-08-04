import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("ItemDB detail CSS cannot override the renderer hidden state", async () => {
  const css = await readFile(new URL("../public/itemdb.css", import.meta.url), "utf8");
  assert.match(css, /\.item-detail-empty\[hidden\],\s*#item-detail\[hidden\]\s*\{\s*display:\s*none\s*!important;/);
});
