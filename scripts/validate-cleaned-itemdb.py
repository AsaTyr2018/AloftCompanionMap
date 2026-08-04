#!/usr/bin/env python3
"""Validate the application-ready Aloft ItemDB derivative."""

import argparse
import json
import sqlite3
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", nargs="?", type=Path, default=Path("data/aloft-itemdb_cleaned.sqlite"))
    parser.add_argument("--summary", type=Path, default=Path("data/itemdb_cleaned-summary.json"))
    args = parser.parse_args()
    if not args.database.is_file():
        raise SystemExit(f"Database not found: {args.database}")

    connection = sqlite3.connect(f"file:{args.database.as_posix()}?mode=ro", uri=True)
    try:
        integrity = connection.execute("PRAGMA integrity_check").fetchone()[0]
        foreign_keys = connection.execute("PRAGMA foreign_key_check").fetchall()
        if integrity != "ok" or foreign_keys:
            raise SystemExit(f"Database integrity failed: integrity={integrity}, foreign_keys={foreign_keys[:3]}")
        required_tables = {"items", "item_attributes", "item_aliases", "recipes", "recipe_ingredients"}
        tables = {row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        missing = required_tables - tables
        if missing:
            raise SystemExit(f"Missing tables: {', '.join(sorted(missing))}")
        technical = connection.execute("""
          SELECT COUNT(*) FROM item_categories WHERE category IN
          ('Building Template','KnowledgeTree Subpages','Pages using duplicate arguments in template calls',
           'Pages with broken file links','Stubs','Template resource alias')
        """).fetchone()[0]
        if technical:
            raise SystemExit(f"Found {technical} technical category rows")
        broken = connection.execute("""
          SELECT COUNT(*) FROM recipe_ingredients ri
          LEFT JOIN recipes r USING(recipe_key)
          LEFT JOIN items ingredient ON ingredient.item_key=ri.ingredient_item_key
          LEFT JOIN items output ON output.item_key=r.output_item_key
          WHERE r.recipe_key IS NULL OR ingredient.item_key IS NULL OR output.item_key IS NULL
        """).fetchone()[0]
        if broken:
            raise SystemExit(f"Found {broken} broken recipe relations")
        counts = {
            "items": connection.execute("SELECT COUNT(*) FROM items").fetchone()[0],
            "itemsWithNumericId": connection.execute("SELECT COUNT(*) FROM items WHERE numeric_item_id IS NOT NULL").fetchone()[0],
            "itemAttributes": connection.execute("SELECT COUNT(*) FROM item_attributes").fetchone()[0],
            "itemBiomes": connection.execute("SELECT COUNT(*) FROM item_biomes").fetchone()[0],
            "aliases": connection.execute("SELECT COUNT(*) FROM item_aliases").fetchone()[0],
            "recipes": connection.execute("SELECT COUNT(*) FROM recipes").fetchone()[0],
            "recipeIngredients": connection.execute("SELECT COUNT(*) FROM recipe_ingredients").fetchone()[0],
            "ingredientsWithMultipleRecipes": connection.execute("SELECT COUNT(*) FROM item_recipe_counts WHERE used_in_count > 1").fetchone()[0],
            "numericItemIdConflictGroups": connection.execute("SELECT COUNT(DISTINCT numeric_item_id) FROM numeric_item_id_conflicts").fetchone()[0],
        }
        summary = json.loads(args.summary.read_text(encoding="utf-8"))
        if summary.get("counts") != counts:
            raise SystemExit(f"Summary mismatch: {summary.get('counts')} != {counts}")
        if counts["items"] < 200 or counts["recipes"] < 150 or counts["ingredientsWithMultipleRecipes"] < 20:
            raise SystemExit(f"Cleaned snapshot coverage is unexpectedly small: {counts}")
        print(
            f"Cleaned ItemDB OK: {counts['items']} items, {counts['recipes']} recipes, "
            f"{counts['ingredientsWithMultipleRecipes']} multi-recipe ingredients"
        )
    finally:
        connection.close()


if __name__ == "__main__":
    main()
