export const MAP_CENTER = 500;
export const MAP_RADIUS = 438;

export function staticMarkerScale(viewBoxSize, baseViewBoxSize = 1000) {
  return Math.max(0.001, viewBoxSize / baseViewBoxSize);
}

export function islandMarkerScale(diameter, baseScale = 2.25, referenceDiameter = 77) {
  const measuredDiameter = Number(diameter);
  if (!Number.isFinite(measuredDiameter) || measuredDiameter <= 0) return baseScale;
  const relativeScale = Math.sqrt(measuredDiameter / referenceDiameter);
  return baseScale * Math.min(1.8, Math.max(0.82, relativeScale));
}

const poiPrefixes = ["knowledge", "anchor", "atlas", "scan", "gliderpattern"];

export function islandPoiType(island) {
  for (const category of island?.pqpCategories || []) {
    const normalized = String(category).toLocaleLowerCase("en-US");
    const type = poiPrefixes.find(prefix => normalized.startsWith(`${prefix}_`));
    if (type) return type;
  }
  return null;
}

export function mergeRuntimeData(mapData, runtime) {
  if (!mapData || !runtime?.ready || !runtime.inWorld || !runtimeWorldMatchesMap(mapData, runtime)) return mapData;
  if (runtime.player?.position) {
    mapData.player ||= {};
    mapData.player.position = runtime.player.position;
    mapData.player.currentIslandGuid = runtime.player.currentIslandGuid || null;
  }

  const platforms = Array.isArray(runtime.platforms) ? runtime.platforms : [];
  if (!platforms.length) return mapData;
  const islandsByGuid = new Map((mapData.islands || []).map(island => [String(island.guid).toLowerCase(), island]));
  if (mapData.homeIsland?.guid) islandsByGuid.set(String(mapData.homeIsland.guid).toLowerCase(), mapData.homeIsland);
  const platformOffset = runtimePlatformOffset(islandsByGuid, platforms);
  for (const platform of platforms) {
    const island = islandsByGuid.get(String(platform.guid || "").toLowerCase());
    if (!island) continue;
    if (platform.position && platformOffset) {
      island.position = {
        x: Number(platform.position.x) - platformOffset.x,
        y: Number(platform.position.y) - platformOffset.y,
        z: Number(platform.position.z) - platformOffset.z
      };
    }
    if (platform.stateAvailable) {
      island.discovered = Boolean(platform.discovered);
      island.corrupted = Boolean(platform.corrupted);
      island.restored = Boolean(platform.restored);
      island.hidden = Boolean(platform.hidden);
    }
  }
  const homePlatform = runtime.homePlatform;
  if (homePlatform?.position && platformOffset && mapData.homeIsland?.guid &&
      String(homePlatform.guid || "").toLowerCase() === String(mapData.homeIsland.guid).toLowerCase()) {
    mapData.homeIsland.position = {
      x: Number(homePlatform.position.x) - platformOffset.x,
      y: Number(homePlatform.position.y) - platformOffset.y,
      z: Number(homePlatform.position.z) - platformOffset.z
    };
  }
  return mapData;
}

export function runtimeWorldMatchesMap(mapData, runtime) {
  if (runtime?.worldId == null) return true;
  if (mapData?.world?.uniqueId == null) return false;
  return String(runtime.worldId) === String(mapData.world.uniqueId);
}

export function runtimePlatformOffset(islandsByGuid, platforms) {
  const samples = [];
  for (const platform of platforms || []) {
    const island = islandsByGuid.get(String(platform.guid || "").toLowerCase());
    if (!island?.position || !platform.position) continue;
    samples.push({
      x: Number(platform.position.x) - Number(island.position.x),
      y: Number(platform.position.y) - Number(island.position.y),
      z: Number(platform.position.z) - Number(island.position.z)
    });
  }
  if (samples.length < 3) return null;
  return {
    x: median(samples.map(sample => sample.x)),
    y: median(samples.map(sample => sample.y)),
    z: median(samples.map(sample => sample.z))
  };
}

function median(values) {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function worldRadius(islands = [], homeIsland = null, player = null) {
  const points = islands.map(island => island.position).filter(Boolean);
  if (homeIsland?.position) points.push(homeIsland.position);
  if (player?.position) points.push(player.position);
  const maximum = Math.max(1, ...points.map(point => Math.hypot(point.x, point.z)));
  return Math.ceil(maximum / 1000) * 1000;
}

export function projectPosition(position, radius) {
  if (!position) return { x: MAP_CENTER, y: MAP_CENTER };
  const scale = MAP_RADIUS / Math.max(1, radius);
  return {
    x: MAP_CENTER - position.x * scale,
    y: MAP_CENTER + position.z * scale
  };
}

export function unprojectPosition(point, radius) {
  const scale = Math.max(1, radius) / MAP_RADIUS;
  return {
    x: -(point.x - MAP_CENTER) * scale,
    z: (point.y - MAP_CENTER) * scale
  };
}

export function islandStatus(island) {
  if (island.isHome) return "home";
  if (island.hidden) return "hidden";
  if (island.restored) return island.hasFresco ? "fresco-restored" : "restored";
  if (island.corrupted) return "corrupted";
  if (!island.discovered) return island.hasFresco ? "fresco-undiscovered" : "undiscovered";
  if (island.hasFresco) return "fresco";
  return "discovered";
}

export function islandLabel(island) {
  if (island.isHome) return island.name || "Home Island";
  if (island.name) return island.name;
  if (island.context && island.context !== "Default") return humanize(island.context);
  if (island.quest && island.quest !== "None") return humanize(island.quest);
  return `Island ${island.index}`;
}

export function humanize(value = "") {
  return String(value)
    .replaceAll("_", " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .trim();
}

export function sectorPath(innerRadius, outerRadius, startDegrees, endDegrees) {
  const start = polarPoint(outerRadius, startDegrees);
  const end = polarPoint(outerRadius, endDegrees);
  const innerEnd = polarPoint(innerRadius, endDegrees);
  const innerStart = polarPoint(innerRadius, startDegrees);
  const span = ((endDegrees - startDegrees) % 360 + 360) % 360;
  const largeArc = span > 180 ? 1 : 0;
  return [
    `M ${start.x} ${start.y}`,
    `A ${outerRadius} ${outerRadius} 0 ${largeArc} 0 ${end.x} ${end.y}`,
    `L ${innerEnd.x} ${innerEnd.y}`,
    `A ${innerRadius} ${innerRadius} 0 ${largeArc} 1 ${innerStart.x} ${innerStart.y}`,
    "Z"
  ].join(" ");
}

function polarPoint(radius, degrees) {
  const radians = (degrees - 90) * Math.PI / 180;
  return {
    x: MAP_CENTER + radius * Math.cos(radians),
    y: MAP_CENTER + radius * Math.sin(radians)
  };
}

export function matchesSearch(island, query) {
  if (!query) return true;
  const needle = query.toLocaleLowerCase("en-US");
  return [
    islandLabel(island), island.guid, island.biome, island.context,
    island.quest, island.template, ...(island.pqpCategories || [])
  ].some(value => String(value || "").toLocaleLowerCase("en-US").includes(needle));
}

export function nearestCluster(clusters = [], position = null) {
  if (!position || !clusters.length) return null;
  return clusters.reduce((nearest, cluster) => {
    const distance = distanceSquared(cluster.position, position);
    return !nearest || distance < nearest.distance ? { cluster, distance } : nearest;
  }, null)?.cluster || null;
}

export function currentClusterView(islands = [], clusters = [], position = null) {
  const cluster = nearestCluster(clusters.filter(item => !item.hidden), position);
  if (!cluster) return { cluster: null, islands: [] };
  const activeClusters = clusters.filter(item => !item.hidden);
  const members = islands.filter(island => {
    if (island.hidden || !island.position) return false;
    return nearestCluster(activeClusters, island.position)?.id === cluster.id;
  });
  return { cluster, islands: members };
}

function distanceSquared(left, right) {
  const x = Number(left?.x || 0) - Number(right?.x || 0);
  const z = Number(left?.z || 0) - Number(right?.z || 0);
  return x * x + z * z;
}
