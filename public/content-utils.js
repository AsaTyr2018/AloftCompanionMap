function contentClassification(id) {
  const value = String(id || "");
  const pod = value.match(/^Pod(Alpaca|Goat|Sheep|Pheasant)$/);
  if (pod) return { category: "fauna", name: pod[1] };
  if (/^CritterHabitat/.test(value)) return { category: "fauna", name: "Critter habitat" };
  if (/^(Coal|Salt|Windstone|Biome02Firestone|Biome03WhistlingStone|WindstoneGem)/.test(value)) {
    return { category: "resources", name: value.includes("Firestone") ? "Firestone" : value.includes("WhistlingStone") ? "Whistling Stone" : value.includes("Windstone") ? "Windstone" : value.startsWith("Coal") ? "Coal" : "Salt" };
  }
  if (/^(Clay01|Biome03ClayDeposit|ClayRubble)/.test(value)) return { category: "resources", name: "Clay" };
  if (/^IronStump/.test(value)) return { category: "resources", name: "Ironwood" };
  if (/^HardStone/.test(value)) return { category: "resources", name: "Hardstone" };
  if (/^(Stone\d|Biome0[123]Stone|Biome03StonePile|RockPile|Bones)/.test(value)) return { category: "resources", name: value.startsWith("Bones") ? "Bones" : "Stone" };
  if (/^(FallenLog|Stump)/.test(value)) return { category: "resources", name: "Wood" };
  const crop = value.match(/^Veggie(.+)$/);
  if (crop) return { category: "flora", name: crop[1].replace(/([a-z])([A-Z])/g, "$1 $2") };
  if (/^(TreeFir|FirElder)/.test(value)) return { category: "flora", name: "Fir Tree" };
  if (/^(Tree\d|BalancingTree)/.test(value)) return { category: "flora", name: "Tree" };
  if (/Cactus/.test(value)) return { category: "flora", name: "Cactus" };
  if (/^AloeVera/.test(value)) return { category: "flora", name: "Aloe Vera" };
  if (/^(FlaxGroup|FlaxBreak)/.test(value)) return { category: "flora", name: "Flax" };
  if (/Sunflower/.test(value)) return { category: "flora", name: "Sunflower" };
  if (/BerryBush/.test(value)) return { category: "flora", name: "Berry Bush" };
  if (/Fern/.test(value)) return { category: "flora", name: "Fern" };
  if (/Vines|Vine/.test(value)) return { category: "flora", name: "Vines" };
  if (/Flower|Crystanthemeum/.test(value)) return { category: "flora", name: "Flowers" };
  if (/Bush/.test(value)) return { category: "flora", name: "Bushes" };
  if (/^(Plant|DeadPlant|SickPlant)/.test(value)) return { category: "flora", name: "Plants" };
  return null;
}

function faunaName(id) {
  const match = String(id || "").match(/^Animal(Sheep|Alpacas?|Goat|Pheasant)/);
  if (!match) return null;
  return match[1] === "Alpacas" ? "Alpaca" : match[1];
}

export function aggregateLiveContents(details) {
  const buckets = { resources: new Map(), flora: new Map(), fauna: new Map() };
  const add = (category, name, count, id) => {
    const existing = buckets[category].get(name) || { name, count: 0, ids: [] };
    existing.count += Number(count || 0);
    if (id && !existing.ids.includes(id)) existing.ids.push(id);
    buckets[category].set(name, existing);
  };
  for (const population of details?.populations || []) {
    const classification = contentClassification(population.id);
    if (classification) add(classification.category, classification.name, population.count, population.id);
  }
  for (const npc of details?.npcs || []) {
    const name = faunaName(npc.id);
    if (name) add("fauna", name, npc.count, npc.id);
  }
  return Object.fromEntries(Object.entries(buckets).map(([category, values]) => [
    category, [...values.values()].sort((a, b) => a.name.localeCompare(b.name))
  ]));
}

export function contentHasEntries(contents) {
  return ["resources", "flora", "fauna"].some(category => (contents?.[category]?.length || 0) > 0);
}

export function itemDatabaseHref(name) {
  return `/itemdb.html?q=${encodeURIComponent(String(name || "").trim())}`;
}
