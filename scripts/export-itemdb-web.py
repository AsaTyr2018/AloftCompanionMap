#!/usr/bin/env python3
"""Export the cleaned ItemDB as a compact, dependency-free web payload."""

import argparse
import json
import sqlite3
from pathlib import Path


def rows_by_key(connection, query, key_column="item_key"):
    grouped = {}
    for row in connection.execute(query):
        grouped.setdefault(row[key_column], []).append(dict(row))
    return grouped


def export(database: Path, output: Path):
    connection = sqlite3.connect(f"file:{database.as_posix()}?mode=ro", uri=True)
    connection.row_factory = sqlite3.Row
    try:
        metadata = dict(connection.execute("SELECT key,value FROM metadata"))
        categories = rows_by_key(connection, "SELECT item_key,category FROM item_categories ORDER BY category")
        biomes = rows_by_key(connection, "SELECT item_key,biome FROM item_biomes ORDER BY biome")
        attributes = rows_by_key(connection, "SELECT item_key,attribute_key,attribute_value FROM item_attributes ORDER BY attribute_key")
        crafted_by = rows_by_key(connection, "SELECT output_item_key item_key,recipe_key FROM recipes ORDER BY recipe_key")
        used_in = rows_by_key(connection, "SELECT ingredient_item_key item_key,recipe_key FROM recipe_ingredients ORDER BY recipe_key")
        aliases = rows_by_key(connection, "SELECT item_key,alias_key,display_name FROM item_aliases ORDER BY alias_key")

        items = []
        for row in connection.execute("SELECT * FROM items ORDER BY name COLLATE NOCASE,item_key"):
            key = row["item_key"]
            items.append({
                "key": key,
                "id": row["numeric_item_id"],
                "name": row["name"],
                "type": row["item_type"],
                "description": row["description"],
                "maxStack": row["max_stack"],
                "image": row["inventory_image"],
                "lootable": None if row["lootable"] is None else bool(row["lootable"]),
                "unreleased": bool(row["unreleased"]),
                "quality": row["data_quality"],
                "confidence": row["confidence"],
                "categories": [value["category"] for value in categories.get(key, [])],
                "biomes": [value["biome"] for value in biomes.get(key, [])],
                "attributes": {value["attribute_key"]: value["attribute_value"] for value in attributes.get(key, [])},
                "aliases": [{"key": value["alias_key"], "name": value["display_name"]} for value in aliases.get(key, [])],
                "craftedBy": [value["recipe_key"] for value in crafted_by.get(key, [])],
                "usedIn": [value["recipe_key"] for value in used_in.get(key, [])],
                "source": {
                    "page": row["source_page_title"],
                    "url": row["source_page_url"],
                    "revision": row["source_revision_id"],
                    "template": row["source_infobox_template"],
                },
            })

        recipes = []
        for row in connection.execute("SELECT * FROM recipes ORDER BY recipe_key"):
            ingredients = [dict(value) for value in connection.execute("""
              SELECT ri.ingredient_item_key itemKey,i.name,ri.quantity
              FROM recipe_ingredients ri JOIN items i ON i.item_key=ri.ingredient_item_key
              WHERE ri.recipe_key=? ORDER BY ri.position
            """, (row["recipe_key"],))]
            recipes.append({
                "key": row["recipe_key"],
                "outputItemKey": row["output_item_key"],
                "outputQuantity": row["output_quantity"],
                "stationKey": row["station_key"],
                "stationName": row["station_name"],
                "type": row["recipe_type"],
                "ingredients": ingredients,
                "source": {"page": row["source_page_title"], "url": row["source_page_url"], "revision": row["source_revision_id"]},
            })

        payload = {
            "schemaVersion": 1,
            "generatedAt": metadata["generated_at"],
            "source": {"name": metadata.get("source_site", "Official Aloft Wiki"), "url": "https://aloft.wiki.gg/"},
            "items": items,
            "recipes": recipes,
        }
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
        return {"items": len(items), "recipes": len(recipes), "bytes": output.stat().st_size}
    finally:
        connection.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", type=Path, default=Path("data/aloft-itemdb_cleaned.sqlite"))
    parser.add_argument("--output", type=Path, default=Path("public/data/itemdb.json"))
    args = parser.parse_args()
    if not args.database.is_file():
        raise SystemExit(f"Database not found: {args.database}")
    print(json.dumps(export(args.database, args.output), indent=2))


if __name__ == "__main__":
    main()
