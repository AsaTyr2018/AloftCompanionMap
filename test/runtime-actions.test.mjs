import test from "node:test";
import assert from "node:assert/strict";
import { isTrustedLocalOrigin, mapPositionToRuntime, normalizeRuntimeAction } from "../runtime-actions.mjs";

const islandGuid = "db5df9d9-241d-44c4-8f87-3914cc103786";

test("accepts native waypoint targets by island or map position", () => {
  assert.deepEqual(normalizeRuntimeAction({ action: "mark", guid: islandGuid }), {
    action: "mark", guid: islandGuid, position: null
  });
  assert.deepEqual(normalizeRuntimeAction({ action: "mark", position: { x: 123.5, z: -90 } }), {
    action: "mark", guid: null, position: { x: 123.5, z: -90 }
  });
});

test("requires a free map position and explicit acknowledgement for teleport", () => {
  assert.throws(() => normalizeRuntimeAction({ action: "teleport", guid: islandGuid }), /map position/i);
  assert.throws(() => normalizeRuntimeAction({
    action: "teleport", guid: islandGuid, position: { x: 1, z: 2 }, acknowledgement: "EXPERIMENTAL TELEPORT"
  }), /cannot target an island/i);
  assert.throws(() => normalizeRuntimeAction({ action: "teleport", position: { x: 1, z: 2 } }), /acknowledgement/i);
  assert.deepEqual(normalizeRuntimeAction({
    action: "teleport", position: { x: 1, z: 2 }, acknowledgement: "EXPERIMENTAL TELEPORT"
  }), { action: "teleport", guid: null, position: { x: 1, z: 2 } });
});

test("requires an island GUID for targeted live inspection", () => {
  assert.throws(() => normalizeRuntimeAction({ action: "inspect" }), /island marker/i);
  assert.equal(normalizeRuntimeAction({ action: "inspect", guid: islandGuid }).action, "inspect");
});

test("accepts only the matching loopback browser origin", () => {
  assert.equal(isTrustedLocalOrigin("http://127.0.0.1:4173", "127.0.0.1:4173"), true);
  assert.equal(isTrustedLocalOrigin("http://localhost:4173", "localhost:4173"), true);
  assert.equal(isTrustedLocalOrigin("https://example.test", "127.0.0.1:4173"), false);
  assert.equal(isTrustedLocalOrigin("http://127.0.0.1:9999", "127.0.0.1:4173"), false);
});

test("converts a clicked save-map position into the current floating-origin space", () => {
  const saved = [{ guid: islandGuid, position: { x: 100, z: 200 } }];
  const runtime = [{ guid: islandGuid, position: { x: 125, z: 160 } }];
  assert.deepEqual(mapPositionToRuntime({ x: 10, z: 20 }, saved, runtime), { x: 35, z: -20 });
});
