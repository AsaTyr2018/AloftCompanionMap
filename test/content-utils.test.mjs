import test from "node:test";
import assert from "node:assert/strict";
import { aggregateLiveContents, contentHasEntries, itemDatabaseHref } from "../public/content-utils.js";

test("groups live population IDs into readable island contents", () => {
  const result = aggregateLiveContents({
    populations: [
      { id: "Stone01", count: 4 },
      { id: "Biome03StonePile02", count: 2 },
      { id: "TreeFir01", count: 3 },
      { id: "PodGoat", count: 1 },
      { id: "Workbench", count: 9 }
    ],
    npcs: [{ id: "AnimalGoatAdultFemale", count: 2 }]
  });
  assert.deepEqual(result.resources[0], { name: "Stone", count: 6, ids: ["Stone01", "Biome03StonePile02"] });
  assert.equal(result.flora[0].name, "Fir Tree");
  assert.equal(result.fauna.find(item => item.name === "Goat").count, 3);
  assert.equal(contentHasEntries(result), true);
});

test("ignores constructions and unrelated population IDs", () => {
  assert.equal(contentHasEntries(aggregateLiveContents({ populations: [{ id: "Workbench", count: 5 }] })), false);
});

test("links island content names into the ItemDB search", () => {
  assert.equal(itemDatabaseHref("Whistling Stone"), "/itemdb.html?q=Whistling%20Stone");
});
