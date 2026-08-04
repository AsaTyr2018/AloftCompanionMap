const GUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const RUNTIME_ACTIONS = new Set(["mark", "teleport", "inspect"]);

export function normalizeRuntimeAction(payload) {
  const action = String(payload?.action || "").toLowerCase();
  if (!RUNTIME_ACTIONS.has(action)) throw new Error("Unknown runtime action.");

  const guid = payload?.guid == null ? null : String(payload.guid).trim().toLowerCase();
  if (guid && !GUID_PATTERN.test(guid)) throw new Error("The selected island GUID is invalid.");

  let position = null;
  if (payload?.position != null) {
    const x = Number(payload.position.x);
    const z = Number(payload.position.z);
    if (!Number.isFinite(x) || !Number.isFinite(z) || Math.abs(x) > 1_000_000 || Math.abs(z) > 1_000_000) {
      throw new Error("The selected map position is invalid.");
    }
    position = { x, z };
  }

  if (action === "mark" && !guid && !position) throw new Error("Select an island or map position to mark.");
  if (action === "inspect" && !guid) throw new Error("Live island details require an island marker.");
  if (action === "teleport" && !position) throw new Error("Experimental teleport requires a map position.");
  if (action === "teleport" && guid) throw new Error("Experimental teleport cannot target an island marker by GUID.");
  if (action === "teleport" && payload?.acknowledgement !== "EXPERIMENTAL TELEPORT") {
    throw new Error("Experimental teleport acknowledgement is required.");
  }

  return { action, guid, position };
}

export function isTrustedLocalOrigin(origin, hostHeader) {
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    return parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname) && parsed.host === hostHeader;
  } catch {
    return false;
  }
}

export function mapPositionToRuntime(position, savedIslands, runtimePlatforms) {
  const savedByGuid = new Map((savedIslands || []).map(island => [String(island.guid || "").toLowerCase(), island]));
  const offsets = [];
  for (const platform of runtimePlatforms || []) {
    const saved = savedByGuid.get(String(platform.guid || "").toLowerCase());
    if (!saved?.position || !platform?.position) continue;
    offsets.push({
      x: Number(platform.position.x) - Number(saved.position.x),
      z: Number(platform.position.z) - Number(saved.position.z)
    });
  }
  if (!offsets.length) throw new Error("Live platform coordinates are not ready yet.");
  const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
  return {
    x: position.x + median(offsets.map(offset => offset.x)),
    z: position.z + median(offsets.map(offset => offset.z))
  };
}

export async function forwardRuntimeAction(runtimeUrl, action, fetchImpl = fetch) {
  const healthUrl = new URL("/health", runtimeUrl);
  const healthResponse = await fetchImpl(healthUrl, { signal: AbortSignal.timeout(1000), cache: "no-store" });
  if (!healthResponse.ok) throw new Error(`Runtime bridge health check returned ${healthResponse.status}.`);
  const health = await healthResponse.json();
  if (!health?.commandToken) throw new Error("The installed runtime bridge does not support map actions. Reinstall the latest plugin.");

  const commandUrl = new URL("/command", runtimeUrl);
  const body = new URLSearchParams({ action: action.action });
  if (action.guid) body.set("guid", action.guid);
  if (action.position) {
    body.set("x", String(action.position.x));
    body.set("z", String(action.position.z));
  }
  const response = await fetchImpl(commandUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
      "X-Aloft-Companion-Token": health.commandToken
    },
    body,
    signal: AbortSignal.timeout(3500)
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result?.ok) throw new Error(result.error || `Runtime command returned ${response.status}.`);
  return result;
}
