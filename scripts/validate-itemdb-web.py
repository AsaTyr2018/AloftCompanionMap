#!/usr/bin/env python3
"""Validate that the checked-in web payload matches the cleaned ItemDB."""

import argparse
import json
import sqlite3
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", type=Path, default=Path("data/aloft-itemdb_cleaned.sqlite"))
    parser.add_argument("--payload", type=Path, default=Path("public/data/itemdb.json"))
    args = parser.parse_args()
    payload = json.loads(args.payload.read_text(encoding="utf-8"))
    connection = sqlite3.connect(f"file:{args.database.as_posix()}?mode=ro", uri=True)
    try:
        expected_items = {row[0] for row in connection.execute("SELECT item_key FROM items")}
        expected_recipes = {row[0] for row in connection.execute("SELECT recipe_key FROM recipes")}
    finally:
        connection.close()
    item_keys = {item["key"] for item in payload["items"]}
    recipe_keys = {recipe["key"] for recipe in payload["recipes"]}
    if item_keys != expected_items or recipe_keys != expected_recipes:
        raise SystemExit("Web payload keys do not match the cleaned database")
    for item in payload["items"]:
        if not set(item["craftedBy"] + item["usedIn"]).issubset(recipe_keys):
            raise SystemExit(f"Broken recipe reference on item {item['key']}")
    for recipe in payload["recipes"]:
        linked = {recipe["outputItemKey"], *(ingredient["itemKey"] for ingredient in recipe["ingredients"])}
        if not linked.issubset(item_keys):
            raise SystemExit(f"Broken item reference in recipe {recipe['key']}")
    print(f"ItemDB web payload OK: {len(item_keys)} items, {len(recipe_keys)} recipes")


if __name__ == "__main__":
    main()
