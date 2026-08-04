import test from "node:test";
import assert from "node:assert/strict";
import { filterItems, normalizeItemTerm, recipeOptions, resolveItem, wikiImageUrl } from "../public/itemdb-utils.js";

const items = [
  { key: "111", id: 111, name: "Carved Wood", type: "resource", categories: ["Materials"], biomes: [], aliases: [{ key: "carvedwood", name: "Carved Wood" }], craftedBy: ["make-wood"], usedIn: ["make-tool", "make-bench"] },
  { key: "501", id: 501, name: "Bone Hammer", type: "tool", categories: ["Tools"], biomes: [], aliases: [], craftedBy: ["make-tool"], usedIn: [] }
];

test("resolves ItemDB deep links through names, aliases, IDs, and keys", () => {
  assert.equal(resolveItem(items, "Carved Wood").key, "111");
  assert.equal(resolveItem(items, "carvedwood").key, "111");
  assert.equal(resolveItem(items, "501").name, "Bone Hammer");
  assert.equal(normalizeItemTerm("Bone-Hammer"), "bonehammer");
});

test("filters ItemDB results across search, type, and category", () => {
  assert.deepEqual(filterItems(items, { query: "bone", type: "tool" }).map(item => item.key), ["501"]);
  assert.deepEqual(filterItems(items, { category: "Materials" }).map(item => item.key), ["111"]);
});

test("returns every recipe option for ingredients with multiple uses", () => {
  const recipes = new Map([["make-tool", { key: "make-tool" }], ["make-bench", { key: "make-bench" }]]);
  assert.deepEqual(recipeOptions(items[0], recipes, "usedIn").map(recipe => recipe.key), ["make-tool", "make-bench"]);
});

test("builds safe official-wiki links for inventory images", () => {
  assert.equal(wikiImageUrl("Carved Wood.png"), "https://aloft.wiki.gg/wiki/Special:Redirect/file/Carved%20Wood.png");
  assert.equal(wikiImageUrl(""), null);
});
