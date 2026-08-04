export function normalizeItemTerm(value) {
  return String(value || "").normalize("NFKD").replace(/[^a-z0-9]+/gi, "").toLowerCase();
}

export function itemSearchText(item) {
  return [
    item.name, item.id, item.type, item.description,
    ...(item.categories || []), ...(item.biomes || []),
    ...(item.aliases || []).flatMap(alias => [alias.key, alias.name])
  ].filter(Boolean).join(" ").toLowerCase();
}

export function filterItems(items, { query = "", type = "all", category = "all" } = {}) {
  const words = String(query || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter(item =>
    (type === "all" || item.type === type) &&
    (category === "all" || item.categories?.includes(category)) &&
    words.every(word => itemSearchText(item).includes(word))
  );
}

export function resolveItem(items, value) {
  const normalized = normalizeItemTerm(value);
  if (!normalized) return null;
  return items.find(item => item.key === value) || items.find(item =>
    normalizeItemTerm(item.name) === normalized ||
    String(item.id ?? "") === normalized ||
    (item.aliases || []).some(alias => normalizeItemTerm(alias.key) === normalized || normalizeItemTerm(alias.name) === normalized)
  ) || null;
}

export function recipeOptions(item, recipesByKey, relationship) {
  const keys = relationship === "usedIn" ? item?.usedIn : item?.craftedBy;
  return (keys || []).map(key => recipesByKey.get(key)).filter(Boolean);
}

export function wikiImageUrl(filename) {
  const clean = String(filename || "").trim();
  return clean ? `https://aloft.wiki.gg/wiki/Special:Redirect/file/${encodeURIComponent(clean)}` : null;
}
