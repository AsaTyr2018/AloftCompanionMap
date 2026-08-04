import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { promises as fs, watch as watchDirectory } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SandboxManager } from "./sandbox-manager.mjs";
import { forwardRuntimeAction, isTrustedLocalOrigin, mapPositionToRuntime, normalizeRuntimeAction } from "./runtime-actions.mjs";

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(rootDir, "public");
const cacheDir = path.join(rootDir, ".cache");
const cachePath = path.join(cacheDir, "map.json");
const readerPath = path.join(rootDir, "scripts", "read-save.ps1");
const sandboxWriterPath = path.join(rootDir, "scripts", "rewrite-sandbox.ps1");
const port = Number(process.env.PORT || 4173);
const host = process.env.HOST || "127.0.0.1";
const runtimeUrl = process.env.ALOFT_RUNTIME_URL || "http://127.0.0.1:52189/live";
const runtimeWorldUrl = new URL("/world", runtimeUrl).toString();

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".webp": "image/webp"
};

let state = {
  phase: "starting",
  message: "Searching for savegame …",
  data: null,
  error: null,
  updatedAt: null
};
let readerRunning = false;
let rerunRequested = false;
let debounceTimer = null;
let saveWatcher = null;
let runtimePollRunning = false;
let runtimeTimer = null;
let lastWorldMismatchScanAt = 0;
let runtimeState = {
  connected: false,
  data: null,
  lastSeenAt: null,
  lastPlatformSequence: null,
  lastWorldSequence: null
};
const eventClients = new Set();
const runtimeDetailCache = new Map();
const sandboxManager = new SandboxManager({ scriptPath: sandboxWriterPath });

function sendJson(response, statusCode, value) {
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  response.end(JSON.stringify(value));
}

async function readJsonBody(request, maximumBytes = 64 * 1024) {
  let body = "";
  for await (const chunk of request) {
    body += chunk;
    if (Buffer.byteLength(body, "utf8") > maximumBytes) throw new Error("Request body is too large.");
  }
  if (!body) return {};
  try { return JSON.parse(body); }
  catch { throw new Error("Request body must be valid JSON."); }
}

function requireDangerAcknowledgement(payload) {
  if (payload?.acknowledgement !== "I UNDERSTAND" || payload?.sourceReadOnly !== true) {
    throw new Error("The danger acknowledgement and read-only source confirmation are required.");
  }
}

function sandboxRuntimeContext() {
  return {
    ...runtimeState,
    currentWorldId: runtimeState.data?.worldId != null
      ? String(runtimeState.data.worldId)
      : state.data?.world?.uniqueId != null ? String(state.data.world.uniqueId) : null
  };
}

function runtimeWorldMatchesMap(runtime = runtimeState.data, map = state.data) {
  if (runtime?.worldId == null) return true;
  if (map?.world?.uniqueId == null) return false;
  return String(runtime.worldId) === String(map.world.uniqueId);
}

function publicState() {
  const runtimeConnected = runtimeState.connected;
  const worldMatch = runtimeWorldMatchesMap();
  const readerBusy = state.phase === "loading" || state.phase === "refreshing";
  return {
    phase: readerBusy ? state.phase : runtimeConnected && worldMatch ? "ready" : state.phase,
    mode: runtimeConnected ? "runtime" : "savegame",
    message: runtimeConnected && !worldMatch
      ? "World change detected · loading matching savegame"
      : readerBusy
        ? state.message
        : runtimeConnected
          ? (runtimeState.data?.inWorld ? "Live data directly from Aloft" : "Aloft detected · loading world")
          : state.message,
    error: state.error,
    updatedAt: state.updatedAt,
    hasData: Boolean(state.data),
    runtimeConnected,
    runtimeLastSeenAt: runtimeState.lastSeenAt,
    runtimeWorldId: runtimeState.data?.worldId ?? null,
    worldMatch
  };
}

function broadcast(type, payload = publicState()) {
  const message = `event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of eventClients) client.write(message);
}

function setState(patch, event = "status") {
  state = { ...state, ...patch };
  broadcast(event);
}

async function loadCache() {
  try {
    const cached = JSON.parse(await fs.readFile(cachePath, "utf8"));
    state = {
      phase: "ready",
      message: "Cached map loaded",
      data: cached,
      error: null,
      updatedAt: cached.generatedAt || null
    };
  } catch {
    // A cache is optional on first start.
  }
}

function readerArguments() {
  const args = ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", readerPath];
  if (process.env.ALOFT_SAVE_ROOT) args.push("-SaveRoot", process.env.ALOFT_SAVE_ROOT);
  if (process.env.ALOFT_MANAGED_DIR) args.push("-ManagedPath", process.env.ALOFT_MANAGED_DIR);
  if (process.env.ALOFT_PROFILE) args.push("-Profile", process.env.ALOFT_PROFILE);
  if (process.env.ALOFT_WORLD) args.push("-World", process.env.ALOFT_WORLD);
  return args;
}

function configureWatcher(saveRoot) {
  if (!saveRoot || saveWatcher?.root === saveRoot) return;
  saveWatcher?.close();
  try {
    const watcher = watchDirectory(saveRoot, { recursive: true }, (_event, filename) => {
      if (!filename || /(_map\.map|_character\.json|_overview\.json|_settings\.json|HomeIslands)/i.test(filename)) {
        scheduleRead("Savegame change detected …", 1200);
      }
    });
    watcher.on("error", () => {
      setState({ message: "Live watcher interrupted; manual scan remains available" });
    });
    watcher.root = saveRoot;
    saveWatcher = watcher;
  } catch {
    setState({ message: "Live watcher could not be started" });
  }
}

async function runReader(reason = "Analyzing savegame …") {
  if (readerRunning) {
    rerunRequested = true;
    return;
  }

  readerRunning = true;
  setState({ phase: state.data ? "refreshing" : "loading", message: reason, error: null });

  const child = spawn("powershell.exe", readerArguments(), {
    cwd: rootDir,
    windowsHide: true,
    env: process.env
  });

  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", chunk => { stdout += chunk; });
  child.stderr.on("data", chunk => { stderr += chunk; });

  child.on("error", error => {
    readerRunning = false;
    setState({
      phase: state.data ? "stale" : "error",
      message: "Savegame reader could not be started",
      error: error.message
    });
  });

  child.on("close", async code => {
    readerRunning = false;
    if (code !== 0) {
      setState({
        phase: state.data ? "stale" : "error",
        message: "Savegame could not be read",
        error: stderr.trim() || `Reader beendet mit Code ${code}`
      });
    } else {
      try {
        const data = JSON.parse(stdout.replace(/^\uFEFF/, ""));
        await fs.mkdir(cacheDir, { recursive: true });
        await fs.writeFile(cachePath, JSON.stringify(data), "utf8");
        state = {
          phase: "ready",
          message: "Savegame up to date · runtime fallback ready",
          data,
          error: null,
          updatedAt: data.generatedAt
        };
        configureWatcher(data.source?.saveRoot);
        broadcast("map-updated", publicState());
      } catch (error) {
        setState({
          phase: state.data ? "stale" : "error",
          message: "Reader returned invalid map data",
          error: error.message
        });
      }
    }

    if (rerunRequested) {
      rerunRequested = false;
      scheduleRead("Reading another savegame change …", 250);
    }
  });
}

function scheduleRead(reason, delay = 400) {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    runReader(reason);
  }, delay);
}

async function pollRuntime() {
  if (runtimePollRunning) return;
  runtimePollRunning = true;
  try {
    const liveUrl = new URL(runtimeUrl);
    const homeGuid = state.data?.homeIsland?.guid;
    if (homeGuid) liveUrl.searchParams.set("homeGuid", homeGuid);
    const response = await fetch(liveUrl, { signal: AbortSignal.timeout(700), cache: "no-store" });
    if (!response.ok) throw new Error(`Runtime bridge returned ${response.status}`);
    let data = await response.json();
    if (!data?.ready) throw new Error("Runtime bridge is not ready");
    const worldChanged = data.worldSequence !== runtimeState.lastWorldSequence;
    if (worldChanged) {
      runtimeDetailCache.clear();
      const worldResponse = await fetch(runtimeWorldUrl, { signal: AbortSignal.timeout(1200), cache: "no-store" });
      if (!worldResponse.ok) throw new Error(`Runtime world bridge returned ${worldResponse.status}`);
      const worldData = await worldResponse.json();
      if (!worldData?.ready || worldData.worldSequence !== data.worldSequence) {
        throw new Error("Runtime world snapshot is not ready");
      }
      data = { ...(runtimeState.data || {}), ...worldData, ...data };
    } else {
      data = { ...(runtimeState.data || {}), ...data };
    }
    const position = data.player?.position;
    const hasWorldPosition = position &&
      Math.abs(Number(position.x || 0)) + Math.abs(Number(position.y || 0)) + Math.abs(Number(position.z || 0)) > 1;
    data.inWorld = Boolean(data.inWorld && hasWorldPosition && ((data.platforms?.length || 0) > 0 || data.cluster));

    const wasConnected = runtimeState.connected;
    const platformChanged = data.platformSequence !== runtimeState.lastPlatformSequence;
    runtimeState = {
      connected: true,
      data,
      lastSeenAt: new Date().toISOString(),
      lastPlatformSequence: data.platformSequence,
      lastWorldSequence: data.worldSequence
    };

    if (!runtimeWorldMatchesMap(data, state.data) &&
        !readerRunning && !debounceTimer &&
        Date.now() - lastWorldMismatchScanAt >= 3000) {
      lastWorldMismatchScanAt = Date.now();
      scheduleRead("Loaded world changed · reading matching savegame …", 50);
    }

    const payload = platformChanged || worldChanged
      ? data
      : { ...data, platforms: undefined, lanes: undefined };
    broadcast("runtime-updated", payload);
    if (!wasConnected) broadcast("status", publicState());
  } catch {
    if (runtimeState.connected) {
      runtimeState = {
        connected: false,
        data: null,
        lastSeenAt: runtimeState.lastSeenAt,
        lastPlatformSequence: null,
        lastWorldSequence: null
      };
      broadcast("runtime-disconnected", publicState());
      broadcast("status", publicState());
    }
  } finally {
    runtimePollRunning = false;
  }
}

async function serveStatic(requestPath, response) {
  const relative = requestPath === "/" ? "index.html" : requestPath.slice(1);
  const candidate = path.resolve(publicDir, relative);
  if (!candidate.startsWith(`${path.resolve(publicDir)}${path.sep}`) && candidate !== path.join(publicDir, "index.html")) {
    sendJson(response, 403, { error: "Forbidden" });
    return;
  }
  try {
    const body = await fs.readFile(candidate);
    response.writeHead(200, {
      "Content-Type": mimeTypes[path.extname(candidate).toLowerCase()] || "application/octet-stream",
      "Cache-Control": "no-cache"
    });
    response.end(body);
  } catch {
    sendJson(response, 404, { error: "Not found" });
  }
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host || `${host}:${port}`}`);

  if (url.pathname === "/api/map" && request.method === "GET") {
    if (!state.data) {
      sendJson(response, 503, { status: publicState() });
      return;
    }
    sendJson(response, 200, state.data);
    return;
  }

  if (url.pathname === "/api/status" && request.method === "GET") {
    sendJson(response, 200, publicState());
    return;
  }

  if (url.pathname === "/api/runtime" && request.method === "GET") {
    if (!runtimeState.connected || !runtimeState.data) {
      sendJson(response, 503, { status: publicState() });
      return;
    }
    sendJson(response, 200, runtimeState.data);
    return;
  }

  if (url.pathname === "/api/runtime/island-details" && request.method === "GET") {
    try {
      if (!runtimeState.connected || !runtimeState.data?.inWorld) {
        sendJson(response, 503, { error: "Live island details require Aloft to be running in a loaded world." });
        return;
      }
      if (!runtimeWorldMatchesMap()) {
        sendJson(response, 503, { error: "The loaded world is still being matched to its savegame." });
        return;
      }
      const action = normalizeRuntimeAction({ action: "inspect", guid: url.searchParams.get("guid") });
      const knownTargets = [...(state.data?.islands || []), state.data?.homeIsland].filter(Boolean);
      if (!knownTargets.some(island => String(island.guid || "").toLowerCase() === action.guid)) {
        throw new Error("The selected island is not part of the active map.");
      }
      const cached = runtimeDetailCache.get(action.guid);
      if (cached && Date.now() - cached.createdAt < 10_000) {
        sendJson(response, 200, cached.data);
        return;
      }
      const result = await forwardRuntimeAction(runtimeUrl, action);
      runtimeDetailCache.set(action.guid, { createdAt: Date.now(), data: result });
      sendJson(response, 200, result);
    } catch (error) {
      sendJson(response, 400, { error: error.message });
    }
    return;
  }

  if (url.pathname === "/api/runtime/action" && request.method === "POST") {
    try {
      if (!isTrustedLocalOrigin(request.headers.origin, request.headers.host)) {
        sendJson(response, 403, { error: "Runtime actions are accepted only from this local Companion Map." });
        return;
      }
      if (!runtimeState.connected || !runtimeState.data?.inWorld) {
        sendJson(response, 503, { error: "Aloft must be running in a loaded world with the runtime bridge connected." });
        return;
      }
      if (!runtimeWorldMatchesMap()) {
        sendJson(response, 503, { error: "The loaded world is still being matched to its savegame." });
        return;
      }
      const action = normalizeRuntimeAction(await readJsonBody(request, 8 * 1024));
      if (action.guid) {
        const knownTargets = [...(state.data?.islands || []), state.data?.homeIsland].filter(Boolean);
        if (!knownTargets.some(island => String(island.guid || "").toLowerCase() === action.guid)) {
          throw new Error("The selected island is not part of the active map.");
        }
      } else if (action.position) {
        action.position = mapPositionToRuntime(
          action.position,
          [...(state.data?.islands || []), state.data?.homeIsland].filter(Boolean),
          runtimeState.data.platforms
        );
      }
      sendJson(response, 200, await forwardRuntimeAction(runtimeUrl, action));
    } catch (error) {
      sendJson(response, 400, { error: error.message });
    }
    return;
  }

  if (url.pathname === "/api/rescan" && request.method === "POST") {
    scheduleRead("Manual scan in progress …", 50);
    sendJson(response, 202, publicState());
    return;
  }

  if (url.pathname === "/api/modifier/status" && request.method === "GET") {
    try {
      sendJson(response, 200, await sandboxManager.status(state.data, runtimeState));
    } catch (error) {
      sendJson(response, 500, { error: error.message });
    }
    return;
  }

  if (url.pathname === "/api/modifier/create" && request.method === "POST") {
    try {
      const payload = await readJsonBody(request);
      requireDangerAcknowledgement(payload);
      const result = await sandboxManager.create(state.data, payload.selection, payload.name);
      scheduleRead("Sandbox save created; refreshing map …", 350);
      sendJson(response, 201, { ok: true, sandboxId: result.manifest.id, result: result.result });
    } catch (error) {
      sendJson(response, 400, { error: error.message });
    }
    return;
  }

  if (url.pathname === "/api/modifier/apply" && request.method === "POST") {
    try {
      const payload = await readJsonBody(request);
      requireDangerAcknowledgement(payload);
      const result = await sandboxManager.apply(payload.sandboxId, payload.selection, sandboxRuntimeContext());
      scheduleRead("Sandbox revision applied; refreshing map …", 350);
      sendJson(response, 200, { ok: true, sandboxId: result.id });
    } catch (error) {
      sendJson(response, 400, { error: error.message });
    }
    return;
  }

  if (url.pathname === "/api/modifier/restore" && request.method === "POST") {
    try {
      const payload = await readJsonBody(request);
      requireDangerAcknowledgement(payload);
      const result = await sandboxManager.restore(payload.sandboxId, payload.revisionId, sandboxRuntimeContext());
      scheduleRead("Sandbox revision restored; refreshing map …", 350);
      sendJson(response, 200, { ok: true, sandboxId: result.id });
    } catch (error) {
      sendJson(response, 400, { error: error.message });
    }
    return;
  }

  if (url.pathname === "/events" && request.method === "GET") {
    response.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive"
    });
    response.write(`event: status\ndata: ${JSON.stringify(publicState())}\n\n`);
    eventClients.add(response);
    request.on("close", () => eventClients.delete(response));
    return;
  }

  await serveStatic(url.pathname, response);
});

await loadCache();
pollRuntime();
runtimeTimer = setInterval(pollRuntime, 250);
server.listen(port, host, () => {
  console.log(`Aloft Companion Map: http://${host}:${port}`);
  scheduleRead("Analyzing Aloft savegame …", 100);
});

function shutdown() {
  clearTimeout(debounceTimer);
  clearInterval(runtimeTimer);
  saveWatcher?.close();
  for (const client of eventClients) client.end();
  server.close(() => process.exit(0));
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
