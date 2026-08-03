import test from "node:test";
import assert from "node:assert/strict";
import { normalizeConfiguration, safeSaveName, SANDBOX_PRESETS } from "../sandbox-manager.mjs";

test("preset mode returns exactly one curated configuration", () => {
  const selection = normalizeConfiguration({ mode: "preset", preset: "builder" });
  assert.equal(selection.mode, "preset");
  assert.deepEqual(selection.configuration, SANDBOX_PRESETS.builder.configuration);
});
test("preset and custom submissions are mutually exclusive", () => {
  assert.throws(
    () => normalizeConfiguration({ mode: "preset", preset: "builder", custom: { creativeMode: true } }),
    /cannot be submitted together/
  );
  assert.throws(
    () => normalizeConfiguration({ mode: "custom", preset: "builder", custom: {} }),
    /cannot be submitted together/
  );
});

test("custom mode maps only explicit booleans to save flags", () => {
  const selection = normalizeConfiguration({
    mode: "custom",
    custom: { creativeMode: true, peacefulMode: false, startKit: "true" }
  });
  assert.deepEqual(selection.configuration, {
    creativeMode: 1,
    peacefulMode: 0,
    startCheats: 0,
    startKit: 0,
    startKnowledge: 0
  });
});

test("save names remove filesystem control characters", () => {
  assert.equal(safeSaveName("  My: World / Sandbox  "), "My_World_Sandbox");
  assert.equal(safeSaveName("***", "Sandbox"), "Sandbox");
});
