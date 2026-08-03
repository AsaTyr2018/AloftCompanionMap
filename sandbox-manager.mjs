import { randomInt, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

export const SANDBOX_PRESETS = Object.freeze({
  builder: Object.freeze({
    id: "builder",
    name: "Creative Builder",
    description: "Creative tools, cheats, the starting kit, and starting knowledge.",
    configuration: Object.freeze({ creativeMode: 1, peacefulMode: 0, startCheats: 1, startKit: 1, startKnowledge: 1 })
  }),
  explorer: Object.freeze({
    id: "explorer",
    name: "Peaceful Explorer",
    description: "Peaceful exploration with the starting kit and starting knowledge.",
    configuration: Object.freeze({ creativeMode: 0, peacefulMode: 1, startCheats: 0, startKit: 1, startKnowledge: 1 })
  }),
  unrestricted: Object.freeze({
    id: "unrestricted",
    name: "Unrestricted Sandbox",
    description: "Creative mode, peaceful mode, cheats, starting kit, and starting knowledge.",
    configuration: Object.freeze({ creativeMode: 1, peacefulMode: 1, startCheats: 1, startKit: 1, startKnowledge: 1 })
  })
});

const optionNames = ["creativeMode", "peacefulMode", "startCheats", "startKit", "startKnowledge"];

export function normalizeConfiguration(selection) {
  if (!selection || !["preset", "custom"].includes(selection.mode)) {
    throw new Error("Choose either Preset or Custom mode.");
  }
  if (selection.mode === "preset") {
    if (selection.custom) throw new Error("Preset and Custom options cannot be submitted together.");
    const preset = SANDBOX_PRESETS[selection.preset];
    if (!preset) throw new Error("Unknown sandbox preset.");
    return { mode: "preset", preset: preset.id, configuration: { ...preset.configuration } };
  }
  if (selection.preset) throw new Error("Preset and Custom options cannot be submitted together.");
  const custom = selection.custom || {};
  const configuration = Object.fromEntries(optionNames.map(name => [name, custom[name] === true ? 1 : 0]));
  return { mode: "custom", preset: null, configuration };
}
export function safeSaveName(value, fallback = "Sandbox") {
  const cleaned = String(value || "")
    .normalize("NFKD")
    .replace(/[^a-zA-Z0-9 _-]+/g, "")
    .trim()
    .replace(/\s+/g, "_")
    .replace(/_+/g, "_")
    .slice(0, 48);
  return cleaned || fallback;
}

function revisionRootDefault() {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  return path.join(localAppData, "AloftCompanionMap", "sandbox-revisions");
}

async function pathExists(candidate) {
  try { await fs.access(candidate); return true; } catch { return false; }
}

function ensureWithin(candidate, parent, label) {
  const resolved = path.resolve(candidate);
  const root = path.resolve(parent);
  if (resolved === root || !resolved.startsWith(`${root}${path.sep}`)) {
    throw new Error(`${label} is outside its expected directory.`);
  }
  return resolved;
}

async function listFiles(root, relative = "") {
  const current = path.join(root, relative);
  const entries = await fs.readdir(current, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (entry.name.includes("_backup$") || entry.name.startsWith(".aloftcompanion-")) continue;
    const childRelative = path.join(relative, entry.name);
    if (entry.isDirectory()) files.push(...await listFiles(root, childRelative));
    else if (entry.isFile()) files.push(childRelative);
  }
  return files.sort();
}

async function fingerprint(root) {
  const files = await listFiles(root);
  const entries = [];
  for (const relative of files) {
    const stat = await fs.stat(path.join(root, relative));
    entries.push(`${relative}:${stat.size}:${stat.mtimeMs}`);
  }
  return entries.join("|");
}

async function copyFiltered(source, destination) {
  await fs.cp(source, destination, {
    recursive: true,
    errorOnExist: true,
    force: false,
    filter: sourcePath => {
      const name = path.basename(sourcePath);
      return !name.includes("_backup$") && !name.startsWith(".aloftcompanion-");
    }
  });
}

async function stablePairCopy(worldSource, worldDestination, characterSource, characterDestination) {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    await fs.rm(worldDestination, { recursive: true, force: true });
    await fs.rm(characterDestination, { recursive: true, force: true });
    const beforeWorld = await fingerprint(worldSource);
    const beforeCharacter = await fingerprint(characterSource);
    await copyFiltered(worldSource, worldDestination);
    await copyFiltered(characterSource, characterDestination);
    const afterWorld = await fingerprint(worldSource);
    const afterCharacter = await fingerprint(characterSource);
    if (beforeWorld === afterWorld && beforeCharacter === afterCharacter) return;
  }
  throw new Error("The world or character changed repeatedly while the sandbox pair was being copied. Wait for saving to finish and try again.");
}

function runPowerShell(scriptPath, argumentsList) {
  return new Promise((resolve, reject) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptPath, ...argumentsList], {
      windowsHide: true,
      cwd: path.dirname(scriptPath),
      env: process.env
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", code => {
      if (code !== 0) {
        reject(new Error(stderr.trim() || `Sandbox writer exited with code ${code}.`));
        return;
      }
      try { resolve(JSON.parse(stdout.replace(/^\uFEFF/, ""))); }
      catch (error) { reject(new Error(`Sandbox writer returned invalid data: ${error.message}`)); }
    });
  });
}

function generateWorldId(sourceWorldId) {
  let value;
  do { value = randomInt(-2147483647, 2147483647); } while (String(value) === String(sourceWorldId) || value === 0);
  return value;
}

async function loadManifests(root) {
  if (!await pathExists(root)) return [];
  const entries = await fs.readdir(root, { withFileTypes: true });
  const manifests = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      const manifest = JSON.parse(await fs.readFile(path.join(root, entry.name, "manifest.json"), "utf8"));
      manifests.push(manifest);
    } catch {
      // Ignore incomplete staging and damaged metadata; neither is a game save.
    }
  }
  return manifests.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

async function writeManifest(root, manifest) {
  const directory = path.join(root, manifest.id);
  await fs.mkdir(directory, { recursive: true });
  const temporary = path.join(directory, "manifest.json.tmp");
  await fs.writeFile(temporary, JSON.stringify(manifest, null, 2), "utf8");
  await fs.rename(temporary, path.join(directory, "manifest.json"));
}

async function snapshotRevision(root, manifest, label) {
  const number = manifest.revisions.length + 1;
  const revision = {
    id: `${String(number).padStart(4, "0")}-${Date.now()}`,
    number,
    label,
    createdAt: new Date().toISOString(),
    configuration: { ...manifest.configuration }
  };
  const payload = path.join(root, manifest.id, "revisions", revision.id);
  await fs.mkdir(payload, { recursive: true });
  await copyFiltered(manifest.worldPath, path.join(payload, "world"));
  await copyFiltered(manifest.characterPath, path.join(payload, "character"));
  manifest.revisions.push(revision);
  manifest.updatedAt = revision.createdAt;
  await writeManifest(root, manifest);
  return revision;
}

async function replacePair(manifest, stagedWorld, stagedCharacter) {
  ensureWithin(manifest.worldPath, manifest.savesRoot, "Sandbox world target");
  ensureWithin(manifest.characterPath, manifest.characterRoot, "Sandbox character target");
  ensureWithin(stagedWorld, path.dirname(stagedWorld), "Staged world");
  ensureWithin(stagedCharacter, path.dirname(stagedCharacter), "Staged character");
  const rollbackWorld = path.join(manifest.savesRoot, `.aloftcompanion-rollback-${randomUUID()}`);
  const rollbackCharacter = path.join(manifest.characterRoot, `.aloftcompanion-rollback-${randomUUID()}`);
  let worldBackedUp = false;
  let characterBackedUp = false;
  let worldInstalled = false;
  let characterInstalled = false;
  try {
    await fs.rename(manifest.worldPath, rollbackWorld);
    worldBackedUp = true;
    await fs.rename(manifest.characterPath, rollbackCharacter);
    characterBackedUp = true;
    await fs.rename(stagedWorld, manifest.worldPath);
    worldInstalled = true;
    await fs.rename(stagedCharacter, manifest.characterPath);
    characterInstalled = true;
  } catch (error) {
    if (worldInstalled) await fs.rm(manifest.worldPath, { recursive: true, force: true });
    if (characterInstalled) await fs.rm(manifest.characterPath, { recursive: true, force: true });
    if (characterBackedUp && await pathExists(rollbackCharacter)) await fs.rename(rollbackCharacter, manifest.characterPath);
    if (worldBackedUp && await pathExists(rollbackWorld)) await fs.rename(rollbackWorld, manifest.worldPath);
    throw error;
  }
  // Cleanup is intentionally outside the transaction. If Windows temporarily
  // locks a rollback directory, the installed pair remains valid and the
  // recoverable rollback is preferable to deleting the new save.
  await fs.rm(rollbackWorld, { recursive: true, force: true }).catch(() => {});
  await fs.rm(rollbackCharacter, { recursive: true, force: true }).catch(() => {});
}

export class SandboxManager {
  constructor({ scriptPath, revisionRoot = revisionRootDefault() }) {
    this.scriptPath = scriptPath;
    this.revisionRoot = revisionRoot;
    this.operationRunning = false;
  }

  async status(mapData, runtimeData = null) {
    const manifests = await loadManifests(this.revisionRoot);
    const sourceWorldId = String(mapData?.world?.uniqueId ?? "");
    const linked = manifests.filter(manifest =>
      String(manifest.sourceWorldId) === sourceWorldId || String(manifest.targetWorldId) === sourceWorldId
    );
    return {
      available: Boolean(mapData?.source?.worldPath && mapData?.source?.characterPath && mapData?.source?.managedPath),
      operationRunning: this.operationRunning,
      runtimeConnected: Boolean(runtimeData?.connected),
      inWorld: Boolean(runtimeData?.data?.inWorld),
      current: mapData ? {
        worldName: mapData.world?.displayName || mapData.world?.name,
        worldId: sourceWorldId,
        profile: mapData.source?.profile,
        isSandbox: manifests.some(manifest => String(manifest.targetWorldId) === sourceWorldId)
      } : null,
      presets: Object.values(SANDBOX_PRESETS).map(({ configuration, ...preset }) => preset),
      sandboxes: linked.map(manifest => ({
        id: manifest.id,
        name: manifest.name,
        sourceWorldId: manifest.sourceWorldId,
        targetWorldId: manifest.targetWorldId,
        worldFolderName: manifest.worldFolderName,
        characterFolderName: manifest.characterFolderName,
        configuration: manifest.configuration,
        mode: manifest.mode,
        preset: manifest.preset,
        createdAt: manifest.createdAt,
        updatedAt: manifest.updatedAt,
        revisions: manifest.revisions
      }))
    };
  }

  async create(mapData, selection, name) {
    if (this.operationRunning) throw new Error("Another sandbox operation is already running.");
    if (!mapData?.source?.worldPath || !mapData?.source?.characterPath || !mapData?.source?.managedPath) {
      throw new Error("No complete Aloft save is currently available.");
    }
    const normalized = normalizeConfiguration(selection);
    const existingManifests = await loadManifests(this.revisionRoot);
    if (existingManifests.some(manifest => String(manifest.targetWorldId) === String(mapData.world?.uniqueId))) {
      throw new Error("The selected source is already a managed sandbox. Select its original world to create another sandbox.");
    }
    const sandboxName = safeSaveName(name, `${mapData.world?.displayName || "World"}_Sandbox`);
    const id = randomUUID();
    const sourceWorldId = String(mapData.world.uniqueId);
    const targetWorldId = generateWorldId(sourceWorldId);
    const savesRoot = path.dirname(mapData.source.worldPath);
    const characterRoot = path.dirname(path.dirname(mapData.source.characterPath));
    const worldFolderName = `w_${sandboxName}`;
    const originalCharacterFolder = path.basename(path.dirname(mapData.source.characterPath)).replace(/^c_/, "");
    const characterFolderName = `c_${safeSaveName(`${originalCharacterFolder}_Sandbox_${sandboxName}`, "Sandbox_Character")}`;
    const worldPath = ensureWithin(path.join(savesRoot, worldFolderName), savesRoot, "Sandbox world");
    const characterPath = ensureWithin(path.join(characterRoot, characterFolderName), characterRoot, "Sandbox character");
    if (await pathExists(worldPath) || await pathExists(characterPath)) {
      throw new Error("A save with the selected sandbox name already exists.");
    }

    const sandboxRoot = path.join(this.revisionRoot, id);
    const staging = path.join(sandboxRoot, "staging-create");
    const stagedWorld = path.join(staging, "world");
    const stagedCharacter = path.join(staging, "character");
    let targetsCommitted = false;
    this.operationRunning = true;
    try {
      await fs.mkdir(staging, { recursive: true });
      await stablePairCopy(mapData.source.worldPath, stagedWorld, path.dirname(mapData.source.characterPath), stagedCharacter);
      const configurationBase64 = Buffer.from(JSON.stringify(normalized.configuration), "utf8").toString("base64");
      const result = await runPowerShell(this.scriptPath, [
        "-ManagedPath", mapData.source.managedPath,
        "-WorldPath", stagedWorld,
        "-CharacterPath", stagedCharacter,
        "-SourceWorldId", sourceWorldId,
        "-TargetWorldId", String(targetWorldId),
        "-WorldFolderName", worldFolderName,
        "-CharacterFolderName", characterFolderName,
        "-SandboxName", sandboxName,
        "-ConfigurationBase64", configurationBase64,
        "-RewriteIdentity"
      ]);

      await fs.rename(stagedWorld, worldPath);
      try { await fs.rename(stagedCharacter, characterPath); }
      catch (error) {
        await fs.rm(worldPath, { recursive: true, force: true });
        throw error;
      }
      targetsCommitted = true;

      const now = new Date().toISOString();
      const manifest = {
        schemaVersion: 1,
        id,
        name: sandboxName.replaceAll("_", " "),
        sourceWorldId,
        targetWorldId: String(targetWorldId),
        sourceWorldPath: mapData.source.worldPath,
        sourceCharacterPath: mapData.source.characterPath,
        worldPath,
        characterPath,
        savesRoot,
        characterRoot,
        managedPath: mapData.source.managedPath,
        worldFolderName,
        characterFolderName,
        homeIslandGuid: result.homeIslandGuid,
        mode: normalized.mode,
        preset: normalized.preset,
        configuration: normalized.configuration,
        createdAt: now,
        updatedAt: now,
        revisions: []
      };
      await writeManifest(this.revisionRoot, manifest);
      await snapshotRevision(this.revisionRoot, manifest, "Sandbox created");
      await fs.rm(staging, { recursive: true, force: true });
      return { manifest, result };
    } catch (error) {
      if (targetsCommitted) {
        await fs.rm(worldPath, { recursive: true, force: true });
        await fs.rm(characterPath, { recursive: true, force: true });
      }
      await fs.rm(staging, { recursive: true, force: true });
      throw error;
    } finally {
      this.operationRunning = false;
    }
  }

  async apply(id, selection, runtimeState) {
    if (this.operationRunning) throw new Error("Another sandbox operation is already running.");
    const normalized = normalizeConfiguration(selection);
    const manifest = (await loadManifests(this.revisionRoot)).find(candidate => candidate.id === id);
    if (!manifest) throw new Error("Sandbox metadata was not found.");
    if (runtimeState?.connected && runtimeState.data?.inWorld &&
        String(runtimeState.currentWorldId || "") === String(manifest.targetWorldId)) {
      throw new Error("This sandbox is currently loaded in Aloft. Return to the menu or load another world first.");
    }
    if (!await pathExists(manifest.worldPath) || !await pathExists(manifest.characterPath)) {
      throw new Error("The sandbox save is missing from Aloft's save directory.");
    }

    const staging = path.join(this.revisionRoot, id, `staging-apply-${randomUUID()}`);
    const stagedWorld = path.join(staging, "world");
    const stagedCharacter = path.join(staging, "character");
    this.operationRunning = true;
    try {
      await copyFiltered(manifest.worldPath, stagedWorld);
      await copyFiltered(manifest.characterPath, stagedCharacter);
      const configurationBase64 = Buffer.from(JSON.stringify(normalized.configuration), "utf8").toString("base64");
      await runPowerShell(this.scriptPath, [
        "-ManagedPath", manifest.managedPath,
        "-WorldPath", stagedWorld,
        "-CharacterPath", stagedCharacter,
        "-SourceWorldId", manifest.targetWorldId,
        "-TargetWorldId", manifest.targetWorldId,
        "-WorldFolderName", manifest.worldFolderName,
        "-CharacterFolderName", manifest.characterFolderName,
        "-SandboxName", manifest.name,
        "-ConfigurationBase64", configurationBase64
      ]);
      await replacePair(manifest, stagedWorld, stagedCharacter);
      manifest.mode = normalized.mode;
      manifest.preset = normalized.preset;
      manifest.configuration = normalized.configuration;
      await snapshotRevision(this.revisionRoot, manifest, normalized.mode === "preset" ? `Applied ${normalized.preset} preset` : "Applied custom configuration");
      await fs.rm(staging, { recursive: true, force: true });
      return manifest;
    } finally {
      await fs.rm(staging, { recursive: true, force: true });
      this.operationRunning = false;
    }
  }

  async restore(id, revisionId, runtimeState) {
    if (this.operationRunning) throw new Error("Another sandbox operation is already running.");
    const manifest = (await loadManifests(this.revisionRoot)).find(candidate => candidate.id === id);
    if (!manifest) throw new Error("Sandbox metadata was not found.");
    if (runtimeState?.connected && runtimeState.data?.inWorld &&
        String(runtimeState.currentWorldId || "") === String(manifest.targetWorldId)) {
      throw new Error("This sandbox is currently loaded in Aloft. Return to the menu or load another world first.");
    }
    const revision = manifest.revisions.find(candidate => candidate.id === revisionId);
    if (!revision) throw new Error("The selected revision does not exist.");
    const payload = path.join(this.revisionRoot, id, "revisions", revision.id);
    const staging = path.join(this.revisionRoot, id, `staging-restore-${randomUUID()}`);
    const stagedWorld = path.join(staging, "world");
    const stagedCharacter = path.join(staging, "character");
    this.operationRunning = true;
    try {
      await copyFiltered(path.join(payload, "world"), stagedWorld);
      await copyFiltered(path.join(payload, "character"), stagedCharacter);
      await replacePair(manifest, stagedWorld, stagedCharacter);
      manifest.configuration = { ...revision.configuration };
      manifest.mode = "revision";
      manifest.preset = null;
      await snapshotRevision(this.revisionRoot, manifest, `Restored revision ${revision.number}`);
      await fs.rm(staging, { recursive: true, force: true });
      return manifest;
    } finally {
      await fs.rm(staging, { recursive: true, force: true });
      this.operationRunning = false;
    }
  }
}
