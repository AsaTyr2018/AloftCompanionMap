#!/usr/bin/env python3
"""Derive a compact, relational ItemDB from the immutable wiki snapshot."""

from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import os
import re
import sqlite3
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
IMPORTER_PATH = ROOT / "scripts" / "import-itemdb.py"
SPEC = importlib.util.spec_from_file_location("aloft_itemdb_importer", IMPORTER_PATH)
IMPORTER = importlib.util.module_from_spec(SPEC)
assert SPEC.loader
SPEC.loader.exec_module(IMPORTER)

INFOBOX_TYPES = {
    "resourceinfobox": "resource",
    "foodinfobox": "food",
    "toolinfobox": "tool",
    "buildinginfobox": "building",
}
TECHNICAL_CATEGORIES = {
    "Building_Template",
    "KnowledgeTree_Subpages",
    "Pages_using_duplicate_arguments_in_template_calls",
    "Pages_with_broken_file_links",
    "Stubs",
    "Template resource alias",
}
BIOME_FIELDS = {
    "biomes_emeraldisles": "Emerald Isles",
    "biomes_fallenheights": "Fallen Heights",
    "biomes_redcliffs": "Red Cliffs",
    "biomes_leviathan": "Leviathan",
}
ATTRIBUTE_FIELDS = {
    "bonuses_atpeace", "bonuses_digesting", "bonuses_duration", "bonuses_efficient",
    "bonuses_energetic", "bonuses_enthusiastic", "bonuses_health", "bonuses_hydrated",
    "bonuses_productive", "bonuses_zippy", "canbesketched", "craftingunlocksource",
    "frescounlock", "knowledgeanchorunlock", "knowledgestoneunlock", "researchlabunlock",
    "sketchbookunlock", "stats", "stats_damage", "stats_speed",
}
STATION_NAMES = {
    "cookingplate": "Cooking Plate",
    "hidebench": "Build Menu",
    "pigmentpool": "Pigment Pool",
    "workbench": "Workbench",
}

SCHEMA = """
PRAGMA foreign_keys = ON;
CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE items (
  item_key TEXT PRIMARY KEY,
  numeric_item_id INTEGER,
  name TEXT NOT NULL,
  item_type TEXT NOT NULL,
  description TEXT,
  max_stack INTEGER,
  inventory_image TEXT,
  lootable INTEGER,
  unreleased INTEGER NOT NULL DEFAULT 0,
  data_quality TEXT NOT NULL CHECK(data_quality IN ('complete','partial','provisional')),
  confidence REAL NOT NULL,
  source_page_title TEXT NOT NULL,
  source_page_url TEXT NOT NULL,
  source_revision_id INTEGER NOT NULL,
  source_infobox_template TEXT NOT NULL
);
CREATE TABLE item_categories (
  item_key TEXT NOT NULL REFERENCES items(item_key) ON DELETE CASCADE,
  category TEXT NOT NULL,
  PRIMARY KEY(item_key, category)
);
CREATE TABLE item_biomes (
  item_key TEXT NOT NULL REFERENCES items(item_key) ON DELETE CASCADE,
  biome TEXT NOT NULL,
  PRIMARY KEY(item_key, biome)
);
CREATE TABLE item_attributes (
  item_key TEXT NOT NULL REFERENCES items(item_key) ON DELETE CASCADE,
  attribute_key TEXT NOT NULL,
  attribute_value TEXT NOT NULL,
  PRIMARY KEY(item_key, attribute_key)
);
CREATE TABLE item_aliases (
  alias_key TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  item_key TEXT NOT NULL REFERENCES items(item_key) ON DELETE CASCADE,
  confidence REAL NOT NULL
);
CREATE TABLE recipes (
  recipe_key TEXT PRIMARY KEY,
  output_item_key TEXT NOT NULL REFERENCES items(item_key),
  output_quantity INTEGER NOT NULL CHECK(output_quantity > 0),
  station_key TEXT NOT NULL,
  station_name TEXT NOT NULL,
  recipe_type TEXT NOT NULL CHECK(recipe_type IN ('building','cooking','crafting')),
  source_field TEXT NOT NULL,
  confidence REAL NOT NULL,
  source_page_title TEXT NOT NULL,
  source_page_url TEXT NOT NULL,
  source_revision_id INTEGER NOT NULL
);
CREATE TABLE recipe_ingredients (
  recipe_key TEXT NOT NULL REFERENCES recipes(recipe_key) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  ingredient_item_key TEXT NOT NULL REFERENCES items(item_key),
  quantity INTEGER NOT NULL CHECK(quantity > 0),
  PRIMARY KEY(recipe_key, position)
);
CREATE INDEX recipe_output_lookup ON recipes(output_item_key);
CREATE INDEX recipe_ingredient_lookup ON recipe_ingredients(ingredient_item_key);
CREATE INDEX item_numeric_id_lookup ON items(numeric_item_id);
CREATE VIEW item_recipe_counts AS
SELECT i.item_key,
       (SELECT COUNT(*) FROM recipes r WHERE r.output_item_key=i.item_key) AS crafted_by_count,
       (SELECT COUNT(*) FROM recipe_ingredients ri WHERE ri.ingredient_item_key=i.item_key) AS used_in_count
FROM items i;
CREATE VIEW recipe_choices_by_ingredient AS
SELECT ri.ingredient_item_key, ingredient.name AS ingredient_name,
       counts.option_count, r.recipe_key, ri.quantity AS required_quantity,
       r.output_item_key, output.name AS output_name, r.output_quantity,
       r.station_key, r.station_name, r.recipe_type
FROM recipe_ingredients ri
JOIN recipes r ON r.recipe_key=ri.recipe_key
JOIN items ingredient ON ingredient.item_key=ri.ingredient_item_key
JOIN items output ON output.item_key=r.output_item_key
JOIN (
  SELECT ingredient_item_key, COUNT(*) AS option_count
  FROM recipe_ingredients GROUP BY ingredient_item_key
) counts ON counts.ingredient_item_key=ri.ingredient_item_key;
CREATE VIEW recipes_for_item AS
SELECT r.output_item_key AS item_key, 'crafted_by' AS relationship, r.recipe_key,
       r.output_item_key, output.name AS output_name, r.station_name
FROM recipes r JOIN items output ON output.item_key=r.output_item_key
UNION ALL
SELECT ri.ingredient_item_key, 'used_in', r.recipe_key,
       r.output_item_key, output.name, r.station_name
FROM recipe_ingredients ri
JOIN recipes r ON r.recipe_key=ri.recipe_key
JOIN items output ON output.item_key=r.output_item_key;
CREATE VIEW numeric_item_id_conflicts AS
SELECT i.numeric_item_id, i.item_key, i.name,
       counts.conflict_count
FROM items i
JOIN (
  SELECT numeric_item_id, COUNT(*) AS conflict_count
  FROM items WHERE numeric_item_id IS NOT NULL
  GROUP BY numeric_item_id HAVING COUNT(*) > 1
) counts ON counts.numeric_item_id=i.numeric_item_id;
"""


def truthy(value: str | None) -> bool | None:
    normalized = IMPORTER.clean_text(value or "").lower()
    if normalized in {"true", "yes", "1"}:
        return True
    if normalized in {"false", "no", "0"}:
        return False
    return None


def unique_key(base: str, used: dict[str, tuple], identity: tuple) -> str:
    if base not in used or used[base] == identity:
        used[base] = identity
        return base
    digest = hashlib.sha1(repr(identity).encode("utf-8")).hexdigest()[:8]
    candidate = f"{base}-{digest}"
    used[candidate] = identity
    return candidate


def parse_recipe(value: str):
    for raw in IMPORTER.template_invocations(value):
        name, positional, _named = IMPORTER.parse_template(raw)
        if name.lower().replace(" ", "") != "craftingrecipe" or not positional:
            continue
        station = IMPORTER.compact_key(positional[0])
        ingredients = []
        for index in range(1, len(positional), 2):
            ingredient = IMPORTER.clean_text(positional[index])
            if not ingredient:
                continue
            quantity = IMPORTER.parse_int(positional[index + 1]) if index + 1 < len(positional) else 1
            ingredients.append((ingredient, quantity or 1))
        if station and ingredients:
            return station, ingredients
    return None


def humanize(value: str) -> str:
    value = re.sub(r"(?<=[a-z0-9])(?=[A-Z])", " ", value)
    return re.sub(r"[_-]+", " ", value).strip().title()


def build(source: Path, output: Path, summary_path: Path) -> dict:
    source_connection = sqlite3.connect(f"file:{source.as_posix()}?mode=ro", uri=True)
    source_connection.row_factory = sqlite3.Row
    temporary = output.with_suffix(output.suffix + ".tmp")
    if temporary.exists():
        temporary.unlink()
    output.parent.mkdir(parents=True, exist_ok=True)
    target = sqlite3.connect(temporary)
    target.row_factory = sqlite3.Row
    excluded = {"technicalCategories": 0, "recipesUnresolved": 0, "rawOnlyRecords": 0}
    try:
        target.executescript(SCHEMA)
        source_metadata = dict(source_connection.execute("SELECT key,value FROM metadata"))
        metadata = {
            "schema_version": "1",
            "generated_at": source_metadata["generated_at"],
            "derived_from": source.name,
            "source_api": source_metadata["source_api"],
            "source_site": source_metadata.get("source_site", "Official Aloft Wiki"),
            "license_name": source_metadata["license_name"],
            "license_url": source_metadata["license_url"],
            "purpose": "Application-ready item, detail, and recipe relations",
        }
        target.executemany("INSERT INTO metadata VALUES (?,?)", metadata.items())

        used_keys: dict[str, tuple] = {}
        source_item_to_clean: dict[str, str] = {}
        compact_to_clean: dict[str, str | None] = {}
        infobox_to_item: dict[int, str] = {}
        item_rows = source_connection.execute("""
          SELECT ib.*,p.title,p.url,p.revision_id,
                 GROUP_CONCAT(pc.category, char(31)) categories
          FROM infoboxes ib JOIN pages p USING(page_id)
          LEFT JOIN page_categories pc USING(page_id)
          GROUP BY ib.infobox_id ORDER BY ib.infobox_id
        """).fetchall()

        def register_lookup(candidate: str, item_key: str):
            compact = IMPORTER.compact_key(candidate)
            if compact:
                compact_to_clean[compact] = item_key if compact not in compact_to_clean else (
                    item_key if compact_to_clean[compact] == item_key else None
                )

        for row in item_rows:
            infobox_type = INFOBOX_TYPES.get(row["template_name"].lower().replace(" ", ""))
            if not infobox_type:
                continue
            raw = json.loads(row["raw_json"])
            name = IMPORTER.clean_text(row["name"] or raw.get("name") or row["title"])
            if not name:
                name = IMPORTER.clean_text(row["title"])
            identity = (row["item_id"], name.lower(), row["title"], row["infobox_id"])
            base_key = str(row["item_id"]) if row["item_id"] is not None else IMPORTER.key_for(name)
            item_key = unique_key(base_key, used_keys, identity)
            categories = set(filter(None, (row["categories"] or "").split(chr(31))))
            item_type = infobox_type
            if infobox_type == "tool" and ({"Weapons", "Combat"} & categories):
                item_type = "weapon"
            description = IMPORTER.clean_text(row["description"] or raw.get("description")) or None
            quality = "complete" if row["item_id"] is not None and description else "partial"
            lootable = truthy(raw.get("looted"))
            target.execute(
                "INSERT INTO items VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (item_key, row["item_id"], name, item_type, description, row["max_stack"],
                 IMPORTER.clean_text(row["inventory_image"]) or None,
                 None if lootable is None else int(lootable), int("Unreleased_Content" in categories),
                 quality, 0.98 if row["item_id"] is not None else 0.88,
                 row["title"], row["url"], row["revision_id"], row["template_name"]),
            )
            infobox_to_item[row["infobox_id"]] = item_key
            register_lookup(name, item_key)
            register_lookup(row["title"], item_key)
            if row["item_id"] is not None:
                register_lookup(str(row["item_id"]), item_key)
            raw_item = source_connection.execute(
                "SELECT item_key FROM items WHERE item_id=? OR lower(name)=lower(?) ORDER BY confidence DESC LIMIT 1",
                (row["item_id"], name),
            ).fetchone()
            if raw_item:
                source_item_to_clean.setdefault(raw_item[0], item_key)
            for category in sorted(categories):
                if category in TECHNICAL_CATEGORIES:
                    excluded["technicalCategories"] += 1
                else:
                    target.execute("INSERT OR IGNORE INTO item_categories VALUES (?,?)", (item_key, category.replace("_", " ")))
            biome_text = IMPORTER.clean_text(raw.get("biomes", ""))
            if biome_text and biome_text.lower() not in {"true", "false"}:
                for biome in re.split(r"[,;/]", biome_text):
                    if biome.strip():
                        target.execute("INSERT OR IGNORE INTO item_biomes VALUES (?,?)", (item_key, biome.strip()))
            for field, biome in BIOME_FIELDS.items():
                if truthy(raw.get(field)):
                    target.execute("INSERT OR IGNORE INTO item_biomes VALUES (?,?)", (item_key, biome))
            for field in sorted(ATTRIBUTE_FIELDS):
                value = IMPORTER.clean_text(raw.get(field, ""))
                if value:
                    target.execute("INSERT OR REPLACE INTO item_attributes VALUES (?,?,?)", (item_key, field, value))

        target.execute("""
          UPDATE items SET data_quality='partial', confidence=MIN(confidence,0.74)
          WHERE numeric_item_id IN (
            SELECT numeric_item_id FROM items WHERE numeric_item_id IS NOT NULL
            GROUP BY numeric_item_id HAVING COUNT(*) > 1
          )
        """)

        raw_items = source_connection.execute("SELECT item_key FROM items").fetchall()
        excluded["rawOnlyRecords"] = sum(1 for row in raw_items if row[0] not in source_item_to_clean)

        aliases = source_connection.execute("SELECT * FROM resource_aliases ORDER BY alias_key").fetchall()
        pending_aliases = []
        for alias in aliases:
            # Prefer the alias display name: the wiki currently publishes a few
            # conflicting numeric IDs, so its raw normalized item key can be ambiguous.
            clean_key = compact_to_clean.get(IMPORTER.compact_key(alias["display_name"]))
            if clean_key is None:
                clean_key = source_item_to_clean.get(alias["item_key"])
            if clean_key:
                register_lookup(alias["alias_key"], clean_key)
                register_lookup(alias["display_name"], clean_key)
                pending_aliases.append((alias, clean_key))

        recipe_candidates = []
        required_provisional: dict[str, sqlite3.Row] = {}
        for row in item_rows:
            output_key = infobox_to_item.get(row["infobox_id"])
            if not output_key:
                continue
            raw = json.loads(row["raw_json"])
            for field, value in sorted(raw.items()):
                if not re.fullmatch(r"(?:recipe|cost|craftcost)\d+", field) or "CraftingRecipe" not in value:
                    continue
                parsed = parse_recipe(value)
                if not parsed:
                    continue
                station, ingredients = parsed
                resolved = []
                unresolved = False
                for ingredient_name, quantity in ingredients:
                    compact = IMPORTER.compact_key(ingredient_name)
                    clean_key = compact_to_clean.get(compact)
                    if not clean_key:
                        alias = next((a for a in aliases if IMPORTER.compact_key(a["alias_key"]) == compact), None)
                        if alias:
                            clean_key = compact_to_clean.get(IMPORTER.compact_key(alias["display_name"]))
                            if not clean_key:
                                required_provisional[alias["item_key"]] = alias
                                clean_key = f"provisional-{IMPORTER.key_for(alias['display_name'])}"
                        else:
                            unresolved = True
                            break
                    resolved.append((clean_key, ingredient_name, quantity))
                if unresolved:
                    excluded["recipesUnresolved"] += 1
                    continue
                recipe_candidates.append((row, output_key, field, station, resolved))

        for raw_item_key, alias in required_provisional.items():
            provisional_key = f"provisional-{IMPORTER.key_for(alias['display_name'])}"
            if target.execute("SELECT 1 FROM items WHERE item_key=?", (provisional_key,)).fetchone():
                source_item_to_clean[raw_item_key] = provisional_key
                continue
            page = source_connection.execute("SELECT title,url,revision_id FROM pages WHERE page_id=?", (alias["source_page_id"],)).fetchone()
            target.execute(
                "INSERT INTO items VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (provisional_key, None, alias["display_name"], "resource", None, None, alias["image_name"],
                 None, 0, "provisional", 0.62, page["title"], page["url"], page["revision_id"], "Template:Resource"),
            )
            source_item_to_clean[raw_item_key] = provisional_key
            register_lookup(alias["alias_key"], provisional_key)
            register_lookup(alias["display_name"], provisional_key)

        for alias, clean_key in pending_aliases:
            target.execute("INSERT OR IGNORE INTO item_aliases VALUES (?,?,?,?)", (alias["alias_key"], alias["display_name"], clean_key, alias["confidence"]))
        for raw_item_key, alias in required_provisional.items():
            target.execute("INSERT OR IGNORE INTO item_aliases VALUES (?,?,?,?)", (alias["alias_key"], alias["display_name"], source_item_to_clean[raw_item_key], alias["confidence"]))

        recipe_signatures = set()
        for row, output_key, field, station, resolved in recipe_candidates:
            resolved = [(source_item_to_clean.get(key.removeprefix("provisional-"), key), name, qty) for key, name, qty in resolved]
            # Re-resolve provisional placeholders after their records were created.
            resolved = [(compact_to_clean.get(IMPORTER.compact_key(name)) or key, name, qty) for key, name, qty in resolved]
            if any(not target.execute("SELECT 1 FROM items WHERE item_key=?", (key,)).fetchone() for key, _name, _qty in resolved):
                excluded["recipesUnresolved"] += 1
                continue
            signature = (output_key, station, tuple((key, qty) for key, _name, qty in resolved))
            if signature in recipe_signatures:
                continue
            recipe_signatures.add(signature)
            digest = hashlib.sha1(repr(signature).encode("utf-8")).hexdigest()[:12]
            recipe_key = f"{output_key}-{digest}"
            recipe_type = "building" if INFOBOX_TYPES.get(row["template_name"].lower().replace(" ", "")) == "building" else (
                "cooking" if station == "cookingplate" else "crafting"
            )
            target.execute(
                "INSERT INTO recipes VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                (recipe_key, output_key, 1, station, STATION_NAMES.get(station, humanize(station)),
                 recipe_type, field, 0.96, row["title"], row["url"], row["revision_id"]),
            )
            for position, (ingredient_key, _name, quantity) in enumerate(resolved):
                target.execute("INSERT INTO recipe_ingredients VALUES (?,?,?,?)", (recipe_key, position, ingredient_key, quantity))

        target.execute("PRAGMA user_version = 1")
        target.commit()
        integrity = target.execute("PRAGMA integrity_check").fetchone()[0]
        foreign_keys = target.execute("PRAGMA foreign_key_check").fetchall()
        if integrity != "ok" or foreign_keys:
            raise RuntimeError(f"Cleaned database validation failed: integrity={integrity}, foreign_keys={foreign_keys[:3]}")
        scalar = lambda sql: target.execute(sql).fetchone()[0]
        summary = {
            "schemaVersion": 1,
            "generatedAt": metadata["generated_at"],
            "derivedFrom": source.name,
            "counts": {
                "items": scalar("SELECT COUNT(*) FROM items"),
                "itemsWithNumericId": scalar("SELECT COUNT(*) FROM items WHERE numeric_item_id IS NOT NULL"),
                "itemAttributes": scalar("SELECT COUNT(*) FROM item_attributes"),
                "itemBiomes": scalar("SELECT COUNT(*) FROM item_biomes"),
                "aliases": scalar("SELECT COUNT(*) FROM item_aliases"),
                "recipes": scalar("SELECT COUNT(*) FROM recipes"),
                "recipeIngredients": scalar("SELECT COUNT(*) FROM recipe_ingredients"),
                "ingredientsWithMultipleRecipes": scalar("SELECT COUNT(*) FROM item_recipe_counts WHERE used_in_count > 1"),
                "numericItemIdConflictGroups": scalar("SELECT COUNT(DISTINCT numeric_item_id) FROM numeric_item_id_conflicts"),
            },
            "excluded": excluded,
        }
    finally:
        target.close()
        source_connection.close()
    os.replace(temporary, output)
    summary_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=Path("data/aloft-itemdb.sqlite"))
    parser.add_argument("--output", type=Path, default=Path("data/aloft-itemdb_cleaned.sqlite"))
    parser.add_argument("--summary", type=Path, default=Path("data/itemdb_cleaned-summary.json"))
    args = parser.parse_args()
    if not args.source.is_file():
        raise SystemExit(f"Source database not found: {args.source}")
    print(json.dumps(build(args.source, args.output, args.summary), indent=2))


if __name__ == "__main__":
    main()
