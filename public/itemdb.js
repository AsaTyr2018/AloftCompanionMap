import { filterItems, recipeOptions, resolveItem, wikiImageUrl } from "./itemdb-utils.js";

const elements = Object.fromEntries([
  "item-search", "type-filter", "category-filter", "clear-item-filters", "item-count", "recipe-count",
  "result-count", "item-list", "item-detail-empty", "item-detail", "itemdb-state"
].map(id => [id, document.getElementById(id)]));

let database = null;
let itemsByKey = new Map();
let recipesByKey = new Map();
let selectedItemKey = null;

function textElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.textContent = text;
  return element;
}

function humanize(value) {
  return String(value || "").replaceAll("_", " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/\b\w/g, match => match.toUpperCase());
}

function glyph(item) {
  return ({ building: "⌂", food: "◉", resource: "◆", tool: "⌁", weapon: "⚔" }[item.type] || item.name.charAt(0)).toUpperCase();
}

function wikiImage(item, className = "", onError = null) {
  const imageUrl = wikiImageUrl(item.image);
  if (!imageUrl) return null;
  const image = document.createElement("img");
  image.className = className;
  image.alt = `${item.name} inventory icon`;
  image.referrerPolicy = "no-referrer";
  image.addEventListener("error", () => {
    image.remove();
    onError?.();
  }, { once: true });
  // Register the error handler before assigning src. Firefox may complete a
  // cached MediaWiki redirect before a later load listener is attached.
  image.src = imageUrl;
  return image;
}

function itemArtwork(item) {
  const imageUrl = wikiImageUrl(item.image);
  const artwork = document.createElement(imageUrl ? "a" : "div");
  artwork.className = "item-detail-glyph";
  artwork.append(textElement("span", "item-glyph-fallback", glyph(item)));
  if (!imageUrl) return artwork;
  artwork.classList.add("remote-image");
  artwork.href = imageUrl;
  artwork.target = "_blank";
  artwork.rel = "noopener noreferrer";
  artwork.title = `Open ${item.image} on the Official Aloft Wiki`;
  const image = wikiImage(item, "", () => artwork.classList.remove("image-loaded"));
  artwork.append(image);
  artwork.classList.add("image-loaded");
  return artwork;
}

function updateUrl(values, push = false) {
  const url = new URL(location.href);
  for (const [key, value] of Object.entries(values)) {
    if (value) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
  }
  history[push ? "pushState" : "replaceState"]({}, "", `${url.pathname}${url.search}${url.hash}`);
}

function currentFilters() {
  return { query: elements["item-search"].value, type: elements["type-filter"].value, category: elements["category-filter"].value };
}

function itemEntry(item) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `item-entry${item.key === selectedItemKey ? " selected" : ""}`;
  button.dataset.itemKey = item.key;
  button.setAttribute("aria-label", `Open ${item.name}`);
  const icon = textElement("span", "item-glyph", glyph(item));
  icon.setAttribute("aria-hidden", "true");
  const copy = document.createElement("span");
  copy.className = "item-entry-copy";
  copy.append(textElement("strong", "", item.name), textElement("small", "", `${item.type} · ${item.categories?.[0] || item.quality}`));
  button.append(icon, copy, textElement("span", "item-entry-id", item.id == null ? "—" : `#${item.id}`));
  button.addEventListener("click", () => selectItem(item.key, true));
  return button;
}

function renderList() {
  const matches = filterItems(database.items, currentFilters());
  elements["result-count"].textContent = `${matches.length.toLocaleString("en-US")} RESULTS`;
  if (!matches.length) {
    elements["item-list"].replaceChildren(textElement("p", "item-list-empty", "No schema-compatible item matches these filters. Try a broader name or reset the category."));
    return;
  }
  elements["item-list"].replaceChildren(...matches.map(itemEntry));
}

function itemLink(itemKey, quantity, label = null) {
  const item = itemsByKey.get(itemKey);
  const link = document.createElement("a");
  link.className = "recipe-item-link";
  link.href = `/itemdb.html?item=${encodeURIComponent(itemKey)}`;
  link.append(textElement("span", "", label || item?.name || itemKey), textElement("strong", "", `×${quantity}`));
  link.addEventListener("click", event => { event.preventDefault(); selectItem(itemKey, true); });
  return link;
}

function recipeCard(recipe, relationship) {
  const output = itemsByKey.get(recipe.outputItemKey);
  const card = document.createElement("div");
  card.className = "recipe-card";
  const header = document.createElement("div");
  header.className = "recipe-card-header";
  header.append(textElement("strong", "", relationship === "usedIn" ? `CREATES ${output?.name || recipe.outputItemKey}` : recipe.stationName),
    textElement("span", "", relationship === "usedIn" ? recipe.stationName : recipe.type.toUpperCase()));
  const list = document.createElement("ul");
  list.className = "recipe-items";
  if (relationship === "usedIn") {
    const outputRow = document.createElement("li");
    outputRow.append(itemLink(recipe.outputItemKey, recipe.outputQuantity, `Output · ${output?.name || recipe.outputItemKey}`));
    list.append(outputRow);
  }
  for (const ingredient of recipe.ingredients) {
    const row = document.createElement("li");
    row.append(itemLink(ingredient.itemKey, ingredient.quantity));
    list.append(row);
  }
  const source = document.createElement("a");
  source.className = "recipe-source";
  source.href = recipe.source.url;
  source.target = "_blank";
  source.rel = "noopener noreferrer";
  source.textContent = `SOURCE · ${recipe.source.page} · REV ${recipe.source.revision}`;
  card.append(header, list, source);
  return card;
}

function recipeSection(item, relationship, label) {
  const recipes = recipeOptions(item, recipesByKey, relationship);
  const section = document.createElement("section");
  section.className = "item-detail-section";
  const heading = document.createElement("div");
  heading.className = "recipe-section-heading";
  heading.append(textElement("span", "eyebrow", label), textElement("span", "recipe-count", `${recipes.length} ${recipes.length === 1 ? "RECIPE" : "RECIPES"}`));
  section.append(heading);
  if (!recipes.length) {
    section.append(textElement("p", "content-status", relationship === "craftedBy" ? "No normalized crafting recipe is available." : "This item is not used by a normalized recipe."));
    return section;
  }
  const host = document.createElement("div");
  const renderChoice = recipe => host.replaceChildren(recipeCard(recipe, relationship));
  if (recipes.length > 1) {
    const select = document.createElement("select");
    select.className = "recipe-picker";
    select.setAttribute("aria-label", `${label} recipe selection`);
    for (const recipe of recipes) {
      const output = itemsByKey.get(recipe.outputItemKey);
      const option = document.createElement("option");
      option.value = recipe.key;
      option.textContent = relationship === "usedIn" ? `${output?.name || recipe.outputItemKey} · ${recipe.stationName}` : `${recipe.stationName} · ${recipe.ingredients.length} ingredients`;
      select.append(option);
    }
    select.addEventListener("change", () => renderChoice(recipesByKey.get(select.value)));
    section.append(select);
  }
  renderChoice(recipes[0]);
  section.append(host);
  return section;
}

function chipSection(label, values) {
  if (!values?.length) return null;
  const section = document.createElement("section");
  section.className = "item-detail-section";
  const chips = document.createElement("div");
  chips.className = "detail-chip-list";
  chips.append(...values.map(value => textElement("span", "", value)));
  section.append(textElement("span", "eyebrow", label), chips);
  return section;
}

function renderDetail(item) {
  elements["item-detail-empty"].hidden = true;
  elements["item-detail"].hidden = false;
  const hero = document.createElement("header");
  hero.className = "item-detail-hero";
  const icon = itemArtwork(item);
  const title = document.createElement("div");
  title.className = "item-detail-title";
  const badges = document.createElement("div");
  badges.className = "item-detail-badges";
  badges.append(textElement("span", `quality-${item.quality}`, item.quality), textElement("span", "", item.type));
  if (item.unreleased) badges.append(textElement("span", "quality-provisional", "unreleased"));
  title.append(badges, textElement("h2", "", item.name), textElement("p", "", item.id == null ? `KEY ${item.key}` : `ITEM ID ${item.id} · KEY ${item.key}`));
  hero.append(icon, title);

  const description = textElement("p", "item-description", item.description || "No detailed description is available in the normalized source snapshot.");
  const factsSection = document.createElement("section");
  factsSection.className = "item-detail-section";
  const facts = document.createElement("dl");
  facts.className = "item-facts";
  const factValues = [["MAX STACK", item.maxStack ?? "—"], ["LOOTABLE", item.lootable == null ? "Unknown" : item.lootable ? "Yes" : "No"]];
  for (const [name, value] of factValues) { const wrapper = document.createElement("div"); wrapper.append(textElement("dt", "", name), textElement("dd", "", String(value))); facts.append(wrapper); }
  const imageFact = document.createElement("div");
  imageFact.append(textElement("dt", "", "WIKI IMAGE"));
  const imageValue = document.createElement("dd");
  const imageUrl = wikiImageUrl(item.image);
  if (imageUrl) {
    const imageLink = document.createElement("a");
    imageLink.className = "wiki-image-reference";
    imageLink.href = imageUrl;
    imageLink.target = "_blank";
    imageLink.rel = "noopener noreferrer";
    const thumbnail = wikiImage(item, "wiki-image-thumbnail");
    if (thumbnail) imageLink.append(thumbnail);
    imageLink.append(textElement("span", "", item.image));
    imageValue.append(imageLink);
  } else imageValue.textContent = "Not available";
  imageFact.append(imageValue);
  facts.append(imageFact);
  factsSection.append(textElement("span", "eyebrow", "PROPERTIES"), facts);

  const attributesSection = document.createElement("section");
  const attributeEntries = Object.entries(item.attributes || {});
  if (attributeEntries.length) {
    attributesSection.className = "item-detail-section";
    const grid = document.createElement("dl");
    grid.className = "attribute-grid";
    for (const [key, value] of attributeEntries) { const wrapper = document.createElement("div"); wrapper.append(textElement("dt", "", humanize(key.replace(/^bonuses_/, ""))), textElement("dd", "", value)); grid.append(wrapper); }
    attributesSection.append(textElement("span", "eyebrow", "GAMEPLAY DETAILS"), grid);
  }

  const sourceSection = document.createElement("section");
  sourceSection.className = "item-detail-section";
  const source = document.createElement("a");
  source.className = "item-source-link";
  source.href = item.source.url;
  source.target = "_blank";
  source.rel = "noopener noreferrer";
  source.textContent = `${item.source.page} · revision ${item.source.revision} · ${item.source.template}`;
  sourceSection.append(textElement("span", "eyebrow", "SOURCE REFERENCE"), source);

  const sections = [
    hero, description, factsSection, chipSection("CATEGORIES", item.categories), chipSection("BIOMES", item.biomes),
    attributeEntries.length ? attributesSection : null,
    recipeSection(item, "craftedBy", "CRAFTED BY"), recipeSection(item, "usedIn", "USED IN"), sourceSection
  ].filter(Boolean);
  elements["item-detail"].replaceChildren(...sections);
}

function selectItem(itemKey, push = false) {
  const item = itemsByKey.get(itemKey);
  if (!item) return;
  selectedItemKey = item.key;
  updateUrl({ item: item.key, q: null }, push);
  renderList();
  renderDetail(item);
  document.title = `${item.name} · Aloft Item Database`;
}

function applySearch() {
  selectedItemKey = null;
  elements["item-detail"].hidden = true;
  elements["item-detail-empty"].hidden = false;
  updateUrl({ item: null, q: elements["item-search"].value || null });
  renderList();
  document.title = "Item Database · Aloft Companion Map";
}

function populateFilters() {
  const types = [...new Set(database.items.map(item => item.type))].sort();
  const categories = [...new Set(database.items.flatMap(item => item.categories || []))].sort();
  for (const value of types) { const option = document.createElement("option"); option.value = value; option.textContent = humanize(value); elements["type-filter"].append(option); }
  for (const value of categories) { const option = document.createElement("option"); option.value = value; option.textContent = value; elements["category-filter"].append(option); }
}

async function initialize() {
  try {
    const response = await fetch("/data/itemdb.json", { cache: "no-store" });
    if (!response.ok) throw new Error(`ItemDB payload returned ${response.status}`);
    database = await response.json();
    itemsByKey = new Map(database.items.map(item => [item.key, item]));
    recipesByKey = new Map(database.recipes.map(recipe => [recipe.key, recipe]));
    populateFilters();
    elements["item-count"].textContent = database.items.length.toLocaleString("en-US");
    elements["recipe-count"].textContent = database.recipes.length.toLocaleString("en-US");
    elements["itemdb-state"].textContent = `OFFLINE SNAPSHOT · ${database.items.length} ITEMS · ${database.recipes.length} RECIPES`;
    const params = new URLSearchParams(location.search);
    const requested = params.get("item") || params.get("q");
    const exact = resolveItem(database.items, requested);
    if (exact) selectItem(exact.key);
    else {
      elements["item-search"].value = params.get("q") || "";
      renderList();
    }
  } catch (error) {
    elements["itemdb-state"].textContent = "ITEMDB UNAVAILABLE";
    elements["item-list"].replaceChildren(textElement("p", "item-list-empty", error.message));
  }
}

elements["item-search"].addEventListener("input", applySearch);
elements["type-filter"].addEventListener("change", renderList);
elements["category-filter"].addEventListener("change", renderList);
elements["clear-item-filters"].addEventListener("click", () => {
  elements["item-search"].value = "";
  elements["type-filter"].value = "all";
  elements["category-filter"].value = "all";
  applySearch();
});
window.addEventListener("popstate", () => location.reload());

initialize();
