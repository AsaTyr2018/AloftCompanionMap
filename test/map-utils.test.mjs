import test from "node:test";
import assert from "node:assert/strict";
import { currentClusterView, islandMarkerScale, islandPoiType, islandStatus, matchesSearch, mergeRuntimeData, nearestCluster, projectPosition, runtimePlatformOffset, runtimeWorldMatchesMap, sectorPath, staticMarkerScale, unprojectPosition, worldRadius } from "../public/map-utils.js";

test("projects the world origin to the center of the map", () => {
  assert.deepEqual(projectPosition({ x: 0, y: 100, z: 0 }, 32000), { x: 500, y: 500 });
});

test("rotates saved world coordinates to match the ingame table", () => {
  const point = projectPosition({ x: 32000, y: 0, z: 32000 }, 32000);
  assert.equal(point.x, 62);
  assert.equal(point.y, 938);
});

test("converts map positions back to savegame coordinates", () => {
  const mapPoint = projectPosition({ x: 1234, z: -5678 }, 32000);
  const worldPoint = unprojectPosition(mapPoint, 32000);
  assert.ok(Math.abs(worldPoint.x - 1234) < 0.000001);
  assert.ok(Math.abs(worldPoint.z + 5678) < 0.000001);
});

test("rounds world radius up to a stable kilometre boundary", () => {
  assert.equal(worldRadius([{ position: { x: 3022, z: 25941 } }]), 27000);
});

test("prioritizes restored and corrupted states", () => {
  assert.equal(islandStatus({ restored: true, corrupted: true }), "restored");
  assert.equal(islandStatus({ restored: false, corrupted: true }), "corrupted");
  assert.equal(islandStatus({ restored: false, corrupted: false, discovered: false, hasFresco: true }), "fresco-undiscovered");
});

test("searches labels and POI categories", () => {
  const island = { index: 21, context: "FrescoAlchemy", pqpCategories: ["Atlas_Other_EI"] };
  assert.equal(matchesSearch(island, "alchemy"), true);
  assert.equal(matchesSearch(island, "atlas"), true);
  assert.equal(matchesSearch(island, "titan"), false);
});

test("creates closed SVG sector paths", () => {
  const path = sectorPath(120, 230, 0, 45);
  assert.match(path, /^M /);
  assert.match(path, / Z$/);
  assert.match(path, /A 230 230/);
});

test("counter-scales markers to keep a constant screen size", () => {
  assert.equal(staticMarkerScale(1000), 1);
  assert.equal(staticMarkerScale(500), 0.5);
  assert.equal(staticMarkerScale(150), 0.15);
});

test("scales island markers by measured footprint with safe limits", () => {
  assert.equal(islandMarkerScale(77), 2.25);
  assert.equal(islandMarkerScale(null), 2.25);
  assert.equal(islandMarkerScale(1), 2.25 * 0.82);
  assert.equal(islandMarkerScale(1000), 2.25 * 1.8);
  assert.ok(islandMarkerScale(151) > islandMarkerScale(39));
});

test("classifies saved special-object categories", () => {
  assert.equal(islandPoiType({ pqpCategories: ["Knowledge_Vestige_EI"] }), "knowledge");
  assert.equal(islandPoiType({ pqpCategories: ["Anchor_Other_RC"] }), "anchor");
  assert.equal(islandPoiType({ pqpCategories: ["GliderPattern_FH"] }), "gliderpattern");
  assert.equal(islandPoiType({ pqpCategories: [] }), null);
});

test("merges live player and platform state into savegame data", () => {
  const map = {
    player: { position: { x: 0, y: 0, z: 0 } },
    islands: [{ guid: "ABC", discovered: false, corrupted: true, position: { x: 1, y: 2, z: 3 } }]
  };
  mergeRuntimeData(map, {
    ready: true,
    inWorld: true,
    player: { position: { x: 9, y: 8, z: 7 }, currentIslandGuid: "ABC" },
    platforms: [{ guid: "abc", stateAvailable: true, discovered: true, corrupted: false, restored: true, hidden: false, position: { x: 4, y: 5, z: 6 } }]
  });
  assert.deepEqual(map.player.position, { x: 9, y: 8, z: 7 });
  assert.equal(map.player.currentIslandGuid, "ABC");
  assert.deepEqual(map.islands[0].position, { x: 1, y: 2, z: 3 });
  assert.equal(map.islands[0].discovered, true);
  assert.equal(map.islands[0].restored, true);
});

test("rejects live overlays from a different loaded world", () => {
  assert.equal(runtimeWorldMatchesMap({ world: { uniqueId: 1 } }, { worldId: 2 }), false);
  assert.equal(runtimeWorldMatchesMap({ world: { uniqueId: -168 } }, { worldId: -168 }), true);
  assert.equal(runtimeWorldMatchesMap({ world: { uniqueId: 1 } }, {}), true);

  const map = { world: { uniqueId: 1 }, player: { position: { x: 1, y: 2, z: 3 } }, islands: [] };
  mergeRuntimeData(map, {
    ready: true,
    inWorld: true,
    worldId: 2,
    player: { position: { x: 9, y: 9, z: 9 } }
  });
  assert.deepEqual(map.player.position, { x: 1, y: 2, z: 3 });
});

test("removes the shared floating-origin offset from live platform positions", () => {
  const islands = [
    { guid: "a", position: { x: 100, y: 10, z: 200 } },
    { guid: "b", position: { x: 300, y: 20, z: 400 } },
    { guid: "c", position: { x: 500, y: 30, z: 600 } }
  ];
  const byGuid = new Map(islands.map(island => [island.guid, island]));
  const platforms = islands.map(island => ({
    guid: island.guid,
    position: { x: island.position.x - 23000, y: island.position.y - 470, z: island.position.z - 3800 }
  }));
  assert.deepEqual(runtimePlatformOffset(byGuid, platforms), { x: -23000, y: -470, z: -3800 });
});

test("tracks the cached home platform independently from the full island snapshot", () => {
  const map = {
    player: {},
    islands: [
      { guid: "a", position: { x: 100, y: 10, z: 200 } },
      { guid: "b", position: { x: 300, y: 20, z: 400 } },
      { guid: "c", position: { x: 500, y: 30, z: 600 } }
    ],
    homeIsland: { guid: "home", position: { x: 700, y: 40, z: 800 } }
  };
  const platforms = [...map.islands, map.homeIsland].map(island => ({
    guid: island.guid,
    position: { x: island.position.x - 1000, y: island.position.y - 100, z: island.position.z - 2000 }
  }));
  mergeRuntimeData(map, {
    ready: true,
    inWorld: true,
    platforms,
    homePlatform: { guid: "home", position: { x: -250, y: -60, z: -1150 } }
  });
  assert.deepEqual(map.homeIsland.position, { x: 750, y: 40, z: 850 });
});

test("finds the cluster nearest to the current player", () => {
  const clusters = [
    { id: "a", position: { x: 0, z: 0 } },
    { id: "b", position: { x: 1000, z: 1000 } }
  ];
  assert.equal(nearestCluster(clusters, { x: 900, z: 850 }).id, "b");
});

test("groups islands by their nearest saved cluster center", () => {
  const clusters = [
    { id: "a", position: { x: 0, z: 0 }, hidden: false },
    { id: "b", position: { x: 1000, z: 1000 }, hidden: false }
  ];
  const islands = [
    { guid: "1", position: { x: 50, z: 30 } },
    { guid: "2", position: { x: 920, z: 870 } },
    { guid: "3", position: { x: 1100, z: 980 } }
  ];
  const view = currentClusterView(islands, clusters, { x: 950, z: 900 });
  assert.equal(view.cluster.id, "b");
  assert.deepEqual(view.islands.map(island => island.guid), ["2", "3"]);
});
