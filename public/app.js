import {
  MAP_CENTER, MAP_RADIUS, currentClusterView, humanize, islandLabel, islandPoiType, islandStatus,
  islandMarkerScale, matchesSearch, mergeRuntimeData, projectPosition, runtimeWorldMatchesMap, sectorPath,
  staticMarkerScale, unprojectPosition, worldRadius
} from "./map-utils.js";
import { aggregateLiveContents, contentHasEntries, itemDatabaseHref } from "./content-utils.js";

const svgNs = "http://www.w3.org/2000/svg";
const markerDisplayScale = 2.25;
const elements = Object.fromEntries([
  "world-title", "live-state", "live-label", "live-detail", "loading-card", "loading-title",
  "sector-layer", "lane-layer", "island-layer", "home-layer", "player-layer", "titan-layer", "world-map",
  "search", "filters", "visible-count", "map-coordinate", "source-profile", "source-path",
  "stat-islands", "stat-explored", "stat-poi", "last-update", "inspector-empty",
  "inspector-content", "detail-status", "detail-index", "detail-title", "detail-subtitle",
  "detail-x", "detail-y", "detail-z", "detail-tags", "detail-poi", "detail-guid",
  "detail-template", "zoom-in", "zoom-out", "fit-map", "locate-player", "rescan", "reset-filters", "modifier-link"
  , "current-cluster", "current-cluster-label", "click-mark-ingame", "click-teleport-ingame", "runtime-action-state",
  "reveal-undiscovered-contents", "detail-content-status", "detail-content-sources"
].map(id => [id, document.getElementById(id)]));

let mapData = null;
let runtimeData = null;
let mapWorldRadius = 32000;
let selectedGuid = null;
let query = "";
let camera = { x: 500, y: 500, size: 1000 };
let dragging = null;
let mapPress = null;
let currentClusterMode = false;
let latestStatus = null;
let runtimeActionRunning = false;
let revealUndiscoveredContents = localStorage.getItem("aloft-reveal-undiscovered-contents") === "true";
const liveIslandDetails = new Map();
const liveIslandDetailRequests = new Map();
const activeFilters = new Set([
  "home", "discovered", "undiscovered", "corrupted", "restored", "fresco", "quest", "beacon", "heavy", "titan",
  "knowledge", "anchor", "atlas", "scan", "gliderpattern", "windlane"
]);

function svgElement(name, attributes = {}, text = null) {
  const element = document.createElementNS(svgNs, name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
  if (text !== null) element.textContent = text;
  return element;
}

function formatCoordinate(value) {
  return Number(value || 0).toLocaleString("en-US", { maximumFractionDigits: 1 });
}

function formatTime(value) {
  if (!value) return "Not synchronized yet";
  return `Synchronized ${new Date(value).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}`;
}

function setStatus(status) {
  latestStatus = status;
  const phase = status.phase || "loading";
  elements["live-state"].dataset.phase = phase;
  elements["live-state"].dataset.mode = status.mode || "savegame";
  elements["live-label"].textContent = status.worldMatch === false ? "SWITCHING" : phase === "refreshing" ? "REFRESHING" : status.mode === "runtime" ? "LIVE" : ({
    ready: "SAVE", refreshing: "REFRESHING", loading: "CONNECTING", stale: "CACHE", error: "ERROR", starting: "START"
  }[phase] || phase.toUpperCase());
  elements["live-detail"].textContent = status.message || "Local savegame reader";
  elements["loading-title"].textContent = status.error || status.message || "Analyzing savegame";
  elements["loading-card"].hidden = Boolean(mapData) || phase === "ready";
  updateRuntimeTools();
}

function updateRuntimeTools() {
  const available = latestStatus?.mode === "runtime" && latestStatus?.worldMatch !== false &&
    runtimeData?.inWorld === true && runtimeWorldMatchesMap(mapData, runtimeData);
  elements["click-mark-ingame"].disabled = !available || runtimeActionRunning;
  elements["click-teleport-ingame"].disabled = !available || runtimeActionRunning;
  if (!available) {
    elements["click-mark-ingame"].checked = false;
    elements["click-teleport-ingame"].checked = false;
    elements["runtime-action-state"].textContent = latestStatus?.mode === "runtime" ? "Load a world to enable runtime tools" : "Live plugin required";
    elements["runtime-action-state"].className = "runtime-action-state";
  }
  document.body.classList.toggle("map-action-active",
    available && (elements["click-mark-ingame"].checked || elements["click-teleport-ingame"].checked));
}

function setRuntimeActionMessage(message, type = "") {
  elements["runtime-action-state"].textContent = message;
  elements["runtime-action-state"].className = `runtime-action-state${type ? ` ${type}` : ""}`;
}

async function runRuntimeAction(island, position) {
  const teleport = elements["click-teleport-ingame"].checked;
  const mark = elements["click-mark-ingame"].checked;
  if (!teleport && !mark) return;
  if (teleport && !island) {
    setRuntimeActionMessage("Teleport requires an island marker", "error");
    return;
  }

  runtimeActionRunning = true;
  updateRuntimeTools();
  setRuntimeActionMessage(teleport ? "Sending experimental teleport …" : "Setting in-game waypoint …");
  try {
    const response = await fetch("/api/runtime/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: teleport ? "teleport" : "mark",
        guid: island?.guid || null,
        position: island ? null : position,
        acknowledgement: teleport ? "EXPERIMENTAL TELEPORT" : null
      })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.ok) throw new Error(result.error || "Runtime action failed.");
    setRuntimeActionMessage(result.message || "Runtime action accepted", "success");
  } catch (error) {
    setRuntimeActionMessage(error.message, "error");
  } finally {
    runtimeActionRunning = false;
    updateRuntimeTools();
  }
}

async function fetchMap() {
  const response = await fetch("/api/map", { cache: "no-store" });
  if (!response.ok) return;
  mapData = await response.json();
  if (runtimeData) mergeRuntimeData(mapData, runtimeData);
  mapWorldRadius = worldRadius(mapData.islands, mapData.homeIsland, mapData.player);
  elements["loading-card"].hidden = true;
  updateHeader();
  renderMap();
}

function applyRuntimeData(update) {
  const hasPlatformUpdate = Array.isArray(update?.platforms);
  const hasHomeUpdate = Boolean(update?.homePlatform?.position);
  runtimeData = {
    ...(runtimeData || {}),
    ...update,
    platforms: hasPlatformUpdate ? update.platforms : (runtimeData?.platforms || [])
  };
  if (!mapData) return;
  if (!runtimeWorldMatchesMap(mapData, runtimeData)) {
    updateRuntimeTools();
    return;
  }
  mergeRuntimeData(mapData, runtimeData);
  if (hasPlatformUpdate) {
    updateHeader();
    renderIslands();
  }
  if (hasPlatformUpdate || hasHomeUpdate) renderHome();
  if (Array.isArray(update?.lanes)) renderLanes();
  renderPlayer();
  if (currentClusterMode) focusCurrentCluster();
  updateRuntimeTools();
  const selectedIsland = mapData.homeIsland?.guid === selectedGuid
    ? mapData.homeIsland
    : mapData.islands.find(candidate => candidate.guid === selectedGuid);
  if (selectedIsland) loadLiveIslandDetails(selectedIsland);
}

function updateHeader() {
  elements["world-title"].textContent = mapData.world.displayName || mapData.world.name;
  elements["source-profile"].textContent = `${mapData.source.profile} · ${mapData.source.world} · Aloft ${mapData.world.version}`;
  elements["source-path"].textContent = mapData.source.mapPath;
  elements["source-path"].title = mapData.source.mapPath;
  elements["last-update"].textContent = formatTime(mapData.generatedAt);

  const islands = mapData.islands.filter(island => !island.hidden);
  const explored = islands.filter(island => island.discovered).length;
  const poi = islands.reduce((sum, island) => sum + (island.pqpCategories?.length || 0), 0);
  elements["stat-islands"].textContent = islands.length.toLocaleString("en-US");
  elements["stat-explored"].textContent = `${Math.round(explored / Math.max(1, islands.length) * 100)}%`;
  elements["stat-poi"].textContent = poi.toLocaleString("en-US");

  const counters = {
    discovered: islands.filter(item => item.discovered).length,
    undiscovered: islands.filter(item => !item.discovered).length,
    corrupted: islands.filter(item => item.corrupted).length,
    restored: islands.filter(item => item.restored).length,
    fresco: islands.filter(item => item.hasFresco).length,
    quest: islands.filter(item => item.quest && item.quest !== "None").length,
    beacon: islands.filter(item => item.hasBeacon).length,
    heavy: islands.filter(item => item.tooHeavy).length,
    knowledge: islands.filter(item => islandPoiType(item) === "knowledge").length,
    anchor: islands.filter(item => islandPoiType(item) === "anchor").length,
    atlas: islands.filter(item => islandPoiType(item) === "atlas").length,
    scan: islands.filter(item => islandPoiType(item) === "scan").length,
    gliderpattern: islands.filter(item => islandPoiType(item) === "gliderpattern").length,
    titan: new Set((mapData.titans || []).map(titan => `${titan.position.x.toFixed(1)}:${titan.position.z.toFixed(1)}`)).size
  };
  for (const [name, count] of Object.entries(counters)) {
    const counter = document.getElementById(`count-${name}`);
    if (counter) counter.textContent = count;
  }
}

function renderMap() {
  renderSectors();
  renderLanes();
  renderTitans();
  renderIslands();
  renderHome();
  renderPlayer();
  if (currentClusterMode) focusCurrentCluster();
  else applyCamera();
}

function renderLanes() {
  elements["lane-layer"].replaceChildren();
  if (!activeFilters.has("windlane")) return;
  const clusters = new Map((mapData?.clusters || []).map(cluster => [Number(cluster.index), cluster]));
  const fragment = document.createDocumentFragment();
  for (const lane of runtimeData?.lanes || []) {
    const from = clusters.get(Number(lane.from));
    const to = clusters.get(Number(lane.to));
    if (!from?.position || !to?.position) continue;
    const start = projectPosition(from.position, mapWorldRadius);
    const end = projectPosition(to.position, mapWorldRadius);
    const dx = end.x - start.x, dy = end.y - start.y;
    const length = Math.max(1, Math.hypot(dx, dy));
    const bend = Math.min(18, length * .08);
    const controlX = (start.x + end.x) / 2 - dy / length * bend;
    const controlY = (start.y + end.y) / 2 + dx / length * bend;
    const path = svgElement("path", {
      class: `wind-lane${lane.active ? " active" : ""}${lane.restored ? " restored" : ""}`,
      d: `M ${start.x} ${start.y} Q ${controlX} ${controlY} ${end.x} ${end.y}`
    });
    path.append(svgElement("title", {}, `Wind lane · Cluster ${lane.from} ↔ ${lane.to}`));
    fragment.append(path);
  }
  elements["lane-layer"].append(fragment);
}

function renderSectors() {
  elements["sector-layer"].replaceChildren();
  const sectors = mapData.sectors || [];
  const maximumRing = Math.max(3, ...sectors.map(sector => sector.ring));
  const innerMapRadius = 120;
  const bandWidth = (MAP_RADIUS - innerMapRadius) / maximumRing;
  for (const sector of sectors) {
    const ring = Math.max(1, sector.ring);
    const inner = innerMapRadius + (ring - 1) * bandWidth;
    const outer = innerMapRadius + ring * bandWidth;
    const path = svgElement("path", {
      class: `sector ${String(sector.biome || "none").toLowerCase()}`,
      d: sectorPath(inner, outer, sector.angleStart + 180, sector.angleEnd + 180)
    });
    path.append(svgElement("title", {}, `Ring ${sector.ring} · Sector ${sector.index} · ${sector.biome}`));
    elements["sector-layer"].append(path);
  }
}

function renderTitans() {
  elements["titan-layer"].replaceChildren();
  if (!activeFilters.has("titan")) return;
  const unique = new Map();
  for (const titan of mapData.titans || []) {
    const key = `${titan.position.x.toFixed(1)}:${titan.position.z.toFixed(1)}`;
    unique.set(key, titan);
  }
  for (const titan of unique.values()) {
    const point = projectPosition(titan.position, mapWorldRadius);
    const group = svgElement("g", staticMarkerAttributes(point, 1));
    group.append(svgElement("path", { class: "titan-body", d: "M-20 4 C-14-8-2-9 7-5 15-2 20 2 22 7 12 4 5 7-3 8-11 9-17 7-20 4Z", transform: "rotate(-22)" }));
    group.append(svgElement("circle", { class: "titan-node", cx: -12, cy: 3, r: 3 }));
    group.append(svgElement("circle", { class: "titan-node", cx: -3, cy: 0, r: 3.5 }));
    group.append(svgElement("circle", { class: "titan-node", cx: 7, cy: 1, r: 3 }));
    group.append(svgElement("circle", { class: "titan-node", cx: 15, cy: 4, r: 2.4 }));
    group.append(svgElement("title", {}, `Leviathan / Titan · X ${formatCoordinate(titan.position.x)} · Z ${formatCoordinate(titan.position.z)}`));
    elements["titan-layer"].append(group);
  }
}

function baseFilterFor(island) {
  if (island.restored) return "restored";
  if (island.corrupted) return "corrupted";
  return island.discovered ? "discovered" : "undiscovered";
}

function islandVisible(island) {
  return !island.hidden && activeFilters.has(baseFilterFor(island)) && matchesSearch(island, query);
}

function markerFor(island) {
  const point = projectPosition(island.position, mapWorldRadius);
  const status = activeFilters.has("fresco") ? islandStatus(island) : baseFilterFor(island);
  const displayScale = islandMarkerScale(island.size?.diameter, markerDisplayScale);
  const group = svgElement("g", {
    class: `marker ${status}${selectedGuid === island.guid ? " selected" : ""}`,
    ...staticMarkerAttributes(point, displayScale),
    tabindex: "0",
    role: "button",
    "aria-label": islandLabel(island),
    "data-guid": island.guid
  });

  group.append(svgElement("circle", { class: "hit", r: 13 }));
  group.append(svgElement("circle", { class: "ring", r: 8 }));

  if (status.startsWith("fresco")) {
    group.append(svgElement("rect", { class: "core", x: -5, y: -5, width: 10, height: 10, rx: 2 }));
    group.append(svgElement("text", { class: "glyph", x: 0, y: .4 }, island.discovered ? "F" : "?"));
  } else {
    group.append(svgElement("circle", { class: "core", r: island.discovered ? 4.8 : 3.8 }));
    if (!island.discovered) group.append(svgElement("text", { class: "glyph", x: 0, y: .4 }, "?"));
  }

  if (activeFilters.has("quest") && island.quest && island.quest !== "None") {
    group.append(svgElement("circle", { class: "quest-ring", r: 8.5 }));
  }
  if (activeFilters.has("beacon") && island.hasBeacon) {
    group.append(svgElement("rect", { class: "beacon-ring", x: -6.5, y: -6.5, width: 13, height: 13 }));
  }
  if (activeFilters.has("heavy") && island.tooHeavy) {
    group.append(svgElement("rect", { class: "heavy-ring", x: -8, y: -8, width: 16, height: 16, rx: 2 }));
  }

  const poiType = islandPoiType(island);
  if (poiType && activeFilters.has(poiType)) {
    const glyphs = { knowledge: "W", anchor: "⚓", atlas: "A", scan: "S", gliderpattern: "G" };
    const badge = svgElement("g", { class: `poi-badge ${poiType}`, transform: "translate(7 -7)", "aria-hidden": "true" });
    badge.append(svgElement("circle", { r: 4.2 }));
    badge.append(svgElement("text", { x: 0, y: .3 }, glyphs[poiType]));
    group.append(badge);
  }

  const sizeLabel = island.size?.diameter ? ` · Size ${formatCoordinate(island.size.diameter)}` : "";
  group.append(svgElement("title", {}, `${islandLabel(island)} · X ${formatCoordinate(island.position.x)} · Z ${formatCoordinate(island.position.z)}${sizeLabel}`));
  group.addEventListener("pointerdown", event => event.stopPropagation());
  group.addEventListener("keydown", event => {
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); selectIsland(island); }
  });
  return group;
}

function renderIslands() {
  elements["island-layer"].replaceChildren();
  const visible = mapData.islands.filter(islandVisible);
  visible.sort((a, b) => Number(a.discovered) - Number(b.discovered) || a.index - b.index);
  const fragment = document.createDocumentFragment();
  for (const island of visible) fragment.append(markerFor(island));
  elements["island-layer"].append(fragment);
  elements["visible-count"].textContent = `${visible.length.toLocaleString("en-US")} MARKERS`;
}

function renderHome() {
  elements["home-layer"].replaceChildren();
  if (!mapData.homeIsland || !activeFilters.has("home") || !matchesSearch(mapData.homeIsland, query)) return;
  const island = mapData.homeIsland;
  const point = projectPosition(island.position, mapWorldRadius);
  const displayScale = islandMarkerScale(island.size?.diameter, markerDisplayScale);
  const group = svgElement("g", {
    class: `marker home${selectedGuid === island.guid ? " selected" : ""}`,
    ...staticMarkerAttributes(point, displayScale), tabindex: "0", role: "button", "aria-label": islandLabel(island), "data-guid": island.guid
  });
  group.append(svgElement("circle", { class: "hit", r: 18 }));
  group.append(svgElement("circle", { class: "ring", r: 11 }));
  group.append(svgElement("circle", { class: "core", r: 8 }));
  group.append(svgElement("path", { d: "M-5 0 0-5 5 0V6H1V2H-1V6H-5Z", fill: "#102022", "pointer-events": "none" }));
  group.append(svgElement("title", {}, `${islandLabel(island)} · Home Island`));
  group.addEventListener("pointerdown", event => event.stopPropagation());
  group.addEventListener("keydown", event => { if (event.key === "Enter") selectIsland(island); });
  elements["home-layer"].append(group);
}

function renderPlayer() {
  elements["player-layer"].replaceChildren();
  if (!mapData.player?.position || !activeFilters.has("home")) return;
  const point = projectPosition(mapData.player.position, mapWorldRadius);
  const group = svgElement("g", { class: "player-marker", ...staticMarkerAttributes(point) });
  group.append(svgElement("circle", { r: 9 }));
  group.append(svgElement("path", { d: "M0-7 5 6 0 3-5 6Z" }));
  group.append(svgElement("title", {}, `${mapData.player.character} · current position`));
  elements["player-layer"].append(group);
}

function selectIsland(island) {
  selectedGuid = island.guid;
  elements["inspector-empty"].hidden = true;
  elements["inspector-content"].hidden = false;
  document.querySelector(".inspector").classList.add("has-selection");
  const status = islandStatus(island);
  const statusLabels = {
    home: "HOME ISLAND", restored: "RESTORED", "fresco-restored": "FRESCO · RESTORED",
    corrupted: "CORRUPTED", undiscovered: "UNDISCOVERED", "fresco-undiscovered": "FRESCO · UNDISCOVERED",
    fresco: "FRESCO", discovered: "DISCOVERED"
  };
  elements["detail-status"].textContent = statusLabels[status] || status.toUpperCase();
  elements["detail-index"].textContent = `#${String(island.index).padStart(3, "0")}`;
  elements["detail-title"].textContent = islandLabel(island);
  elements["detail-subtitle"].textContent = `${humanize(island.biome)} · ${humanize(island.context)}`;
  elements["detail-x"].textContent = formatCoordinate(island.position?.x);
  elements["detail-y"].textContent = formatCoordinate(island.position?.y);
  elements["detail-z"].textContent = formatCoordinate(island.position?.z);
  elements["detail-guid"].textContent = island.guid;
  elements["detail-template"].textContent = island.template || "Private Home Island";

  const tags = [
    island.discovered && "Discovered", island.spawned && "Loaded", island.corrupted && "Corrupted",
    island.restored && "Restored", island.tooHeavy && "Too heavy", island.hasFresco && "Fresco",
    island.hasBeacon && "Beacon", island.hasLifeTree && "Life Tree", island.hasLifeSapling && "Life Sapling",
    island.quest && island.quest !== "None" && humanize(island.quest)
  ].filter(Boolean);
  elements["detail-tags"].replaceChildren(...tags.map(value => tag(value)));
  elements["detail-poi"].replaceChildren(...(island.pqpCategories || []).map(value => tag(humanize(value))));
  renderIslandContents(island);
  loadLiveIslandDetails(island);
  renderIslands();
  renderHome();
}

function contentEntry(entry) {
  const row = document.createElement("li");
  const name = document.createElement("a");
  const count = document.createElement("strong");
  name.textContent = entry.name;
  name.href = itemDatabaseHref(entry.name);
  name.title = `Open ${entry.name} in the Item Database`;
  count.textContent = `×${Number(entry.count || 0).toLocaleString("en-US")}`;
  row.append(name, count);
  if (entry.ids?.length) row.title = `IDs: ${entry.ids.join(", ")}`;
  return row;
}

function contentSource(label, note, contents, kind) {
  const card = document.createElement("section");
  card.className = `content-source ${kind}`;
  const heading = document.createElement("div");
  heading.className = "content-source-heading";
  const title = document.createElement("strong");
  title.textContent = label;
  const description = document.createElement("small");
  description.textContent = note;
  heading.append(title, description);
  card.append(heading);

  for (const [category, categoryLabel] of [["resources", "Resources"], ["flora", "Flora"], ["fauna", "Fauna"]]) {
    const group = document.createElement("div");
    group.className = "content-category";
    const name = document.createElement("span");
    name.textContent = categoryLabel;
    const list = document.createElement("ul");
    const entries = contents?.[category] || [];
    if (entries.length) list.append(...entries.map(contentEntry));
    else {
      const empty = document.createElement("li");
      empty.className = "content-empty";
      empty.textContent = "None detected";
      list.append(empty);
    }
    group.append(name, list);
    card.append(group);
  }
  return card;
}

function renderIslandContents(island) {
  elements["detail-content-sources"].replaceChildren();
  if (!island.discovered && !revealUndiscoveredContents) {
    elements["detail-content-status"].textContent = "Undiscovered island contents are hidden to avoid spoilers.";
    return;
  }

  const sources = [];
  const live = liveIslandDetails.get(island.guid);
  if (live && contentHasEntries(live)) sources.push(contentSource("LIVE", "Currently loaded runtime objects", live, "live"));
  if (island.contents?.savedAvailable && contentHasEntries(island.contents.saved)) {
    sources.push(contentSource("SAVED", "Persistent objects recorded in the savegame", island.contents.saved, "saved"));
  }
  if (contentHasEntries(island.contents?.expected)) {
    sources.push(contentSource("EXPECTED", "Natural contents defined by the island template", island.contents.expected, "expected"));
  }

  if (!island.contents) {
    elements["detail-content-status"].textContent = "Rescan the savegame to analyze island contents.";
  } else if (!sources.length) {
    elements["detail-content-status"].textContent = "No recognized resources, flora, or fauna were found.";
  } else {
    elements["detail-content-status"].textContent = live
      ? "Live and save-derived data are shown separately. Hover an entry to see its raw IDs."
      : "Save-derived data is available. Live objects appear when this island is loaded in Aloft.";
    elements["detail-content-sources"].append(...sources);
  }
}

async function loadLiveIslandDetails(island) {
  if (latestStatus?.mode !== "runtime" || runtimeData?.inWorld !== true) return;
  if (!island.discovered && !revealUndiscoveredContents) return;
  const lastRequest = liveIslandDetailRequests.get(island.guid) || 0;
  if (Date.now() - lastRequest < 60_000) return;
  liveIslandDetailRequests.set(island.guid, Date.now());
  try {
    const response = await fetch(`/api/runtime/island-details?guid=${encodeURIComponent(island.guid)}`, { cache: "no-store" });
    const details = await response.json().catch(() => ({}));
    if (!response.ok || !details.ok) return;
    liveIslandDetails.set(island.guid, aggregateLiveContents(details));
    if (selectedGuid === island.guid) renderIslandContents(island);
  } catch {
    // Save-derived contents remain available when the runtime bridge cannot inspect this island.
  }
}

function tag(text) {
  const element = document.createElement("span");
  element.textContent = text;
  return element;
}

function staticMarkerAttributes(point, displayScale = markerDisplayScale) {
  const scale = staticMarkerScale(camera.size) * displayScale;
  return {
    transform: `translate(${point.x} ${point.y}) scale(${scale})`,
    "data-static-marker": "",
    "data-map-x": point.x,
    "data-map-y": point.y,
    "data-marker-scale": displayScale
  };
}

function applyStaticMarkerScale() {
  for (const marker of elements["world-map"].querySelectorAll("[data-static-marker]")) {
    const scale = staticMarkerScale(camera.size) * Number(marker.dataset.markerScale || 1);
    marker.setAttribute("transform", `translate(${marker.dataset.mapX} ${marker.dataset.mapY}) scale(${scale})`);
  }
}

function applyCamera() {
  const half = camera.size / 2;
  elements["world-map"].setAttribute("viewBox", `${camera.x - half} ${camera.y - half} ${camera.size} ${camera.size}`);
  applyStaticMarkerScale();
}

function zoom(factor, anchor = { x: camera.x, y: camera.y }) {
  const nextSize = Math.min(1000, Math.max(40, camera.size * factor));
  const ratio = nextSize / camera.size;
  camera.x = anchor.x + (camera.x - anchor.x) * ratio;
  camera.y = anchor.y + (camera.y - anchor.y) * ratio;
  camera.size = nextSize;
  applyCamera();
}

function fitMap() { camera = { x: 500, y: 500, size: 1000 }; applyCamera(); }

function locatePlayer() {
  if (!mapData?.player?.position) return;
  const point = projectPosition(mapData.player.position, mapWorldRadius);
  camera = { x: point.x, y: point.y, size: 260 };
  applyCamera();
}

function focusCurrentCluster() {
  const reference = mapData?.player?.position || mapData?.homeIsland?.position;
  const view = currentClusterView(mapData?.islands || [], mapData?.clusters || [], reference);
  if (!view.cluster) {
    elements["current-cluster-label"].textContent = "No cluster data available";
    return;
  }

  const focusPositions = view.islands.map(island => island.position).filter(Boolean);
  if (mapData.homeIsland?.position) {
    const homeCluster = currentClusterView([mapData.homeIsland], mapData.clusters, mapData.homeIsland.position).cluster;
    if (homeCluster?.id === view.cluster.id) focusPositions.push(mapData.homeIsland.position);
  }
  if (mapData.player?.position) focusPositions.push(mapData.player.position);
  focusPositions.push(view.cluster.position);

  const points = focusPositions.map(position => projectPosition(position, mapWorldRadius));
  const xs = points.map(point => point.x);
  const ys = points.map(point => point.y);
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  const minY = Math.min(...ys), maxY = Math.max(...ys);
  const span = Math.max(maxX - minX, maxY - minY);
  camera = {
    x: (minX + maxX) / 2,
    y: (minY + maxY) / 2,
    // Frame the active cluster tightly. The small fixed margin keeps the
    // outermost markers clickable without pulling neighbouring clusters in.
    size: Math.min(260, Math.max(50, span * 1.18 + 10))
  };
  elements["current-cluster-label"].textContent = `Cluster ${view.cluster.index} · ${view.islands.length} islands`;
  applyCamera();
}

function svgPointFromEvent(event) {
  const point = elements["world-map"].createSVGPoint();
  point.x = event.clientX; point.y = event.clientY;
  return point.matrixTransform(elements["world-map"].getScreenCTM().inverse());
}

elements.search.addEventListener("input", event => { query = event.target.value.trim(); if (mapData) { renderIslands(); renderHome(); } });
elements.filters.addEventListener("change", event => {
  if (!(event.target instanceof HTMLInputElement)) return;
  event.target.checked ? activeFilters.add(event.target.value) : activeFilters.delete(event.target.value);
  if (mapData) { renderIslands(); renderHome(); renderPlayer(); renderTitans(); renderLanes(); }
});
elements["reset-filters"].addEventListener("click", () => {
  for (const input of elements.filters.querySelectorAll("input")) { input.checked = true; activeFilters.add(input.value); }
  elements.search.value = ""; query = "";
  currentClusterMode = false;
  elements["current-cluster"].checked = false;
  elements["current-cluster-label"].textContent = "Automatic close-up";
  if (mapData) renderMap();
});
elements["current-cluster"].addEventListener("change", event => {
  currentClusterMode = event.target.checked;
  if (!mapData) return;
  if (currentClusterMode) focusCurrentCluster();
  else {
    elements["current-cluster-label"].textContent = "Automatic close-up";
    fitMap();
  }
});
elements["zoom-in"].addEventListener("click", () => zoom(.72));
elements["zoom-out"].addEventListener("click", () => zoom(1.38));
elements["fit-map"].addEventListener("click", fitMap);
elements["locate-player"].addEventListener("click", locatePlayer);
elements.rescan.addEventListener("click", async () => {
  setStatus({ phase: "refreshing", message: "Manual scan in progress …" });
  await fetch("/api/rescan", { method: "POST" });
});
elements["modifier-link"].addEventListener("click", event => {
  const proceed = window.confirm(
    "DANGER · MIGHT BREAK YOUR GAME\n\nThe Sandbox Save Modifier is experimental. It creates a separate save pair, but malformed or incompatible changes may still break the sandbox or game progression.\n\nOpen the modifier?"
  );
  if (!proceed) event.preventDefault();
});
elements["click-mark-ingame"].addEventListener("change", event => {
  if (event.target.checked) elements["click-teleport-ingame"].checked = false;
  setRuntimeActionMessage(event.target.checked ? "Click an island or empty map position" : "Runtime tool inactive");
  updateRuntimeTools();
});
elements["click-teleport-ingame"].addEventListener("change", event => {
  if (event.target.checked) {
    const accepted = window.confirm(
      "EXPERIMENTAL TELEPORT\n\nThis runtime feature moves your player through Aloft's native island teleport system. It may still cause broken physics, loading issues, or lost progress.\n\nOnly use it in a world you are prepared to recover. Enable click-to-teleport?"
    );
    if (!accepted) event.target.checked = false;
    else elements["click-mark-ingame"].checked = false;
  }
  setRuntimeActionMessage(event.target.checked ? "Click an island marker to teleport" : "Runtime tool inactive");
  updateRuntimeTools();
});
elements["reveal-undiscovered-contents"].checked = revealUndiscoveredContents;
elements["reveal-undiscovered-contents"].addEventListener("change", event => {
  revealUndiscoveredContents = event.target.checked;
  localStorage.setItem("aloft-reveal-undiscovered-contents", String(revealUndiscoveredContents));
  const island = mapData?.homeIsland?.guid === selectedGuid
    ? mapData.homeIsland
    : mapData?.islands.find(candidate => candidate.guid === selectedGuid);
  if (island) {
    renderIslandContents(island);
    if (revealUndiscoveredContents) loadLiveIslandDetails(island);
  }
});

elements["world-map"].addEventListener("wheel", event => {
  event.preventDefault();
  zoom(event.deltaY > 0 ? 1.14 : .86, svgPointFromEvent(event));
}, { passive: false });
elements["world-map"].addEventListener("pointerdown", event => {
  if (event.button !== 0) return;
  mapPress = { x: event.clientX, y: event.clientY };
}, { capture: true });
elements["world-map"].addEventListener("click", event => {
  if (!mapPress || Math.hypot(event.clientX - mapPress.x, event.clientY - mapPress.y) > 6) {
    mapPress = null;
    return;
  }
  const marker = event.target.closest?.("[data-guid]");
  if (!mapData) return;
  const island = !marker ? null : marker.dataset.guid === mapData.homeIsland?.guid
    ? mapData.homeIsland
    : mapData.islands.find(candidate => candidate.guid === marker.dataset.guid);
  if (island) selectIsland(island);
  const mapPoint = svgPointFromEvent(event);
  const worldPosition = unprojectPosition(mapPoint, mapWorldRadius);
  runRuntimeAction(island, worldPosition);
  mapPress = null;
});
elements["world-map"].addEventListener("pointerdown", event => {
  if (event.button !== 0) return;
  if (event.target.closest?.(".marker")) return;
  dragging = { x: event.clientX, y: event.clientY, cameraX: camera.x, cameraY: camera.y };
  elements["world-map"].setPointerCapture(event.pointerId);
  elements["world-map"].classList.add("dragging");
});
elements["world-map"].addEventListener("pointermove", event => {
  if (dragging) {
    const rect = elements["world-map"].getBoundingClientRect();
    const scale = camera.size / Math.max(1, Math.min(rect.width, rect.height));
    camera.x = dragging.cameraX - (event.clientX - dragging.x) * scale;
    camera.y = dragging.cameraY - (event.clientY - dragging.y) * scale;
    applyCamera();
  }
  if (mapData) {
    const point = svgPointFromEvent(event);
    const world = unprojectPosition(point, mapWorldRadius);
    elements["map-coordinate"].textContent = `X ${formatCoordinate(world.x)} · Z ${formatCoordinate(world.z)}`;
  }
});
elements["world-map"].addEventListener("pointerup", event => {
  dragging = null;
  if (elements["world-map"].hasPointerCapture(event.pointerId)) elements["world-map"].releasePointerCapture(event.pointerId);
  elements["world-map"].classList.remove("dragging");
});
elements["world-map"].addEventListener("pointercancel", () => {
  dragging = null;
  mapPress = null;
  elements["world-map"].classList.remove("dragging");
});

const events = new EventSource("/events");
events.addEventListener("status", event => setStatus(JSON.parse(event.data)));
events.addEventListener("map-updated", async event => { setStatus(JSON.parse(event.data)); await fetchMap(); });
events.addEventListener("runtime-updated", event => applyRuntimeData(JSON.parse(event.data)));
events.addEventListener("runtime-disconnected", async event => {
  runtimeData = null;
  liveIslandDetails.clear();
  liveIslandDetailRequests.clear();
  setStatus(JSON.parse(event.data));
  updateRuntimeTools();
  await fetchMap();
});
events.onerror = () => setStatus({ phase: mapData ? "stale" : "error", message: "Restoring live connection …" });

fetch("/api/status").then(response => response.json()).then(setStatus).catch(() => {});
fetchMap().catch(() => {});
