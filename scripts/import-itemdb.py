#!/usr/bin/env python3
"""Build a provenance-rich Aloft knowledge database from the public wiki.gg API.

The importer intentionally stores both raw source material and conservative normalized
records. Raw pages and generic table cells allow later parser improvements without
silently losing information from the original snapshot.
"""

from __future__ import annotations

import argparse
import datetime as dt
import html
import json
import os
import re
import sqlite3
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import deque
from pathlib import Path

API_URL = "https://aloft.wiki.gg/api.php"
WIKI_BASE = "https://aloft.wiki.gg/wiki/"
USER_AGENT = "AloftCompanionMap item database importer (github.com/AsaTyr2018/AloftCompanionMap)"
LICENSE_NAME = "Creative Commons Attribution-ShareAlike 4.0 License"
LICENSE_URL = "https://creativecommons.org/licenses/by-sa/4.0/"

CATEGORIES = (
    "Resources", "Tools", "Building", "Consumables", "Cooked Food",
    "Cooking", "Crafting", "Weapons", "Seeds",
)
SEED_PAGES = (
    "Resources", "Crafting", "Cooking", "Workbench", "Build Menu", "Trinkets",
)


def utc_now() -> str:
    return dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat()


class WikiClient:
    def __init__(self, delay: float = 0.12):
        self.delay = max(0.0, delay)
        self.last_request = 0.0

    def request(self, **parameters):
        parameters["format"] = "json"
        url = API_URL + "?" + urllib.parse.urlencode(parameters)
        for attempt in range(5):
            remaining = self.delay - (time.monotonic() - self.last_request)
            if remaining > 0:
                time.sleep(remaining)
            request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            try:
                with urllib.request.urlopen(request, timeout=30) as response:
                    self.last_request = time.monotonic()
                    return json.load(response)
            except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as error:
                if attempt == 4:
                    raise RuntimeError(f"MediaWiki request failed: {url}") from error
                time.sleep(2 ** attempt)

    def category_members(self, category: str) -> list[str]:
        titles, continuation = [], {}
        while True:
            result = self.request(
                action="query", list="categorymembers", cmtitle=f"Category:{category}",
                cmnamespace="0", cmlimit="500", **continuation,
            )
            titles.extend(member["title"] for member in result["query"]["categorymembers"])
            if "continue" not in result:
                return titles
            continuation = {"cmcontinue": result["continue"]["cmcontinue"]}

    def parse_page(self, title: str) -> dict:
        result = self.request(
            action="parse", page=title,
            prop="wikitext|categories|links|templates|images|externallinks|displaytitle|revid",
        )
        parsed = result["parse"]
        return {
            "page_id": int(parsed["pageid"]),
            "revision_id": int(parsed.get("revid") or 0),
            "title": parsed["title"],
            "display_title": clean_text(parsed.get("displaytitle") or parsed["title"]),
            "url": WIKI_BASE + urllib.parse.quote(parsed["title"].replace(" ", "_"), safe=":/"),
            "wikitext": parsed.get("wikitext", {}).get("*", ""),
            "categories": sorted(value.get("*", "") for value in parsed.get("categories", [])),
            "links": sorted(value.get("*", "") for value in parsed.get("links", []) if value.get("ns") == 0),
            "templates": sorted(value.get("*", "") for value in parsed.get("templates", [])),
            "images": sorted(parsed.get("images", [])),
            "external_links": sorted(parsed.get("externallinks", [])),
        }


def split_top_level(value: str, separator: str = "|") -> list[str]:
    parts, start, braces, brackets = [], 0, 0, 0
    index = 0
    while index < len(value):
        pair = value[index:index + 2]
        if pair == "{{":
            braces += 1
            index += 2
            continue
        if pair == "}}" and braces:
            braces -= 1
            index += 2
            continue
        if pair == "[[":
            brackets += 1
            index += 2
            continue
        if pair == "]]" and brackets:
            brackets -= 1
            index += 2
            continue
        if value.startswith(separator, index) and braces == 0 and brackets == 0:
            parts.append(value[start:index])
            index += len(separator)
            start = index
            continue
        index += 1
    parts.append(value[start:])
    return parts


def template_invocations(wikitext: str):
    stack = []
    index = 0
    while index < len(wikitext) - 1:
        pair = wikitext[index:index + 2]
        if pair == "{{":
            stack.append(index)
            index += 2
            continue
        if pair == "}}" and stack:
            start = stack.pop()
            yield wikitext[start + 2:index]
            index += 2
            continue
        index += 1


def parse_template(raw: str) -> tuple[str, list[str], dict[str, str]]:
    parts = split_top_level(raw)
    name = parts[0].strip().replace("_", " ") if parts else ""
    positional, named = [], {}
    for part in parts[1:]:
        assignment = split_top_level(part, "=")
        if len(assignment) > 1 and re.fullmatch(r"[\w -]+", assignment[0].strip()):
            named[assignment[0].strip().lower()] = "=".join(assignment[1:]).strip()
        else:
            positional.append(part.strip())
    return name, positional, named


def clean_text(value: str) -> str:
    value = html.unescape(str(value or ""))
    value = re.sub(r"<!--.*?-->", " ", value, flags=re.S)
    value = re.sub(r"\[\[(?:File|Image):[^\]]+\]\]", " ", value, flags=re.I)
    value = re.sub(r"\[\[[^\]|]+\|([^\]]+)\]\]", r"\1", value)
    value = re.sub(r"\[\[([^\]]+)\]\]", r"\1", value)
    value = re.sub(r"\{\{Resource\|([^|}]+).*?\}\}", r"\1", value, flags=re.I)
    value = re.sub(r"\{\{[^{}]*\}\}", " ", value)
    value = re.sub(r"<[^>]+>", " ", value)
    value = value.replace("'''", "").replace("''", "")
    value = re.sub(r"\s+", " ", value)
    return value.strip(" |-\n\t")


def key_for(name: str) -> str:
    name = re.sub(r"(?<=[a-z0-9])(?=[A-Z])", " ", clean_text(name))
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")


def compact_key(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", clean_text(name).lower())


def parse_int(value: str):
    match = re.search(r"(?<!\d)(\d{1,9})(?!\d)", clean_text(value))
    return int(match.group(1)) if match else None


def parse_tables(wikitext: str) -> list[dict]:
    tables, current, row, section = [], None, None, ""
    for line in wikitext.splitlines():
        heading = re.match(r"^(={2,6})\s*(.*?)\s*\1\s*$", line)
        if heading and current is None:
            section = clean_text(heading.group(2))
        if line.lstrip().startswith("{|" ):
            current = {"section": section, "raw": [line], "rows": []}
            row = {"cells": []}
            continue
        if current is None:
            continue
        current["raw"].append(line)
        stripped = line.lstrip()
        if stripped.startswith("|}"):
            if row and row["cells"]:
                current["rows"].append(row)
            current["raw"] = "\n".join(current["raw"])
            tables.append(current)
            current, row = None, None
        elif stripped.startswith("|-"):
            if row and row["cells"]:
                current["rows"].append(row)
            row = {"cells": []}
        elif stripped.startswith("!") or (stripped.startswith("|") and not stripped.startswith("|+")):
            header = stripped.startswith("!")
            content = stripped[1:]
            separator = "!!" if header else "||"
            for cell in split_top_level(content, separator):
                # Drop table-cell attributes such as style=...| while preserving its value.
                attr_split = split_top_level(cell, "|")
                if len(attr_split) > 1 and "=" in attr_split[0]:
                    cell = "|".join(attr_split[1:])
                row["cells"].append({"header": header, "raw": cell.strip(), "text": clean_text(cell)})
    return tables


SCHEMA = """
PRAGMA foreign_keys = ON;
CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE pages (
  page_id INTEGER PRIMARY KEY, revision_id INTEGER NOT NULL, title TEXT NOT NULL UNIQUE,
  display_title TEXT NOT NULL, url TEXT NOT NULL, page_kind TEXT NOT NULL,
  wikitext TEXT NOT NULL, fetched_at TEXT NOT NULL
);
CREATE TABLE page_categories (page_id INTEGER NOT NULL REFERENCES pages(page_id), category TEXT NOT NULL, PRIMARY KEY(page_id, category));
CREATE TABLE page_links (page_id INTEGER NOT NULL REFERENCES pages(page_id), target_title TEXT NOT NULL, PRIMARY KEY(page_id, target_title));
CREATE TABLE page_templates (page_id INTEGER NOT NULL REFERENCES pages(page_id), template_title TEXT NOT NULL, PRIMARY KEY(page_id, template_title));
CREATE TABLE page_images (page_id INTEGER NOT NULL REFERENCES pages(page_id), image_name TEXT NOT NULL, PRIMARY KEY(page_id, image_name));
CREATE TABLE page_external_links (page_id INTEGER NOT NULL REFERENCES pages(page_id), url TEXT NOT NULL, PRIMARY KEY(page_id, url));
CREATE TABLE infoboxes (
  infobox_id INTEGER PRIMARY KEY, page_id INTEGER NOT NULL REFERENCES pages(page_id), template_name TEXT NOT NULL,
  item_id INTEGER, name TEXT, description TEXT, max_stack INTEGER, inventory_image TEXT, raw_json TEXT NOT NULL
);
CREATE TABLE items (
  item_key TEXT PRIMARY KEY, item_id INTEGER, name TEXT NOT NULL, description TEXT,
  max_stack INTEGER, inventory_image TEXT, source_page_id INTEGER NOT NULL REFERENCES pages(page_id),
  confidence REAL NOT NULL, extraction_method TEXT NOT NULL
);
CREATE UNIQUE INDEX item_numeric_id ON items(item_id) WHERE item_id IS NOT NULL;
CREATE TABLE item_categories (item_key TEXT NOT NULL REFERENCES items(item_key), category TEXT NOT NULL, PRIMARY KEY(item_key, category));
CREATE TABLE resource_aliases (
  alias_key TEXT PRIMARY KEY, display_name TEXT NOT NULL, image_name TEXT,
  item_key TEXT NOT NULL REFERENCES items(item_key), source_page_id INTEGER NOT NULL REFERENCES pages(page_id),
  confidence REAL NOT NULL
);
CREATE TABLE recipes (
  recipe_id INTEGER PRIMARY KEY, page_id INTEGER NOT NULL REFERENCES pages(page_id), output_item_key TEXT,
  output_name TEXT NOT NULL, output_quantity INTEGER, station TEXT, recipe_type TEXT NOT NULL,
  source_context TEXT, confidence REAL NOT NULL, raw_wikitext TEXT NOT NULL
);
CREATE TABLE recipe_ingredients (
  recipe_id INTEGER NOT NULL REFERENCES recipes(recipe_id), position INTEGER NOT NULL,
  ingredient_key TEXT, ingredient_name TEXT NOT NULL, quantity INTEGER, raw_value TEXT NOT NULL,
  PRIMARY KEY(recipe_id, position)
);
CREATE TABLE wiki_tables (
  table_id INTEGER PRIMARY KEY, page_id INTEGER NOT NULL REFERENCES pages(page_id),
  table_index INTEGER NOT NULL, section TEXT, raw_wikitext TEXT NOT NULL, UNIQUE(page_id, table_index)
);
CREATE TABLE wiki_table_rows (
  row_id INTEGER PRIMARY KEY, table_id INTEGER NOT NULL REFERENCES wiki_tables(table_id), row_index INTEGER NOT NULL,
  UNIQUE(table_id, row_index)
);
CREATE TABLE wiki_table_cells (
  row_id INTEGER NOT NULL REFERENCES wiki_table_rows(row_id), cell_index INTEGER NOT NULL,
  is_header INTEGER NOT NULL, raw_wikitext TEXT NOT NULL, plain_text TEXT NOT NULL,
  PRIMARY KEY(row_id, cell_index)
);
CREATE TABLE import_warnings (
  warning_id INTEGER PRIMARY KEY, page_id INTEGER REFERENCES pages(page_id), code TEXT NOT NULL,
  message TEXT NOT NULL, context TEXT
);
"""


def insert_page(connection: sqlite3.Connection, page: dict, fetched_at: str):
    kind = "template" if page["title"].startswith("Template:") else "content"
    connection.execute(
        "INSERT INTO pages VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        (page["page_id"], page["revision_id"], page["title"], page["display_title"], page["url"], kind, page["wikitext"], fetched_at),
    )
    for category in page["categories"]:
        connection.execute("INSERT OR IGNORE INTO page_categories VALUES (?, ?)", (page["page_id"], category))
    for target in page["links"]:
        connection.execute("INSERT OR IGNORE INTO page_links VALUES (?, ?)", (page["page_id"], target))
    for template in page["templates"]:
        connection.execute("INSERT OR IGNORE INTO page_templates VALUES (?, ?)", (page["page_id"], template))
    for image in page["images"]:
        connection.execute("INSERT OR IGNORE INTO page_images VALUES (?, ?)", (page["page_id"], image))
    for url in page["external_links"]:
        connection.execute("INSERT OR IGNORE INTO page_external_links VALUES (?, ?)", (page["page_id"], url))


def upsert_item(connection, *, name, item_id, description, max_stack, image, page_id, confidence, method, categories):
    name = clean_text(name)
    if not name:
        return None
    item_key = str(item_id) if item_id is not None else key_for(name)
    if not item_key:
        return None
    existing = connection.execute("SELECT item_key, confidence FROM items WHERE item_key=? OR (? IS NOT NULL AND item_id=?)", (item_key, item_id, item_id)).fetchone()
    if existing and float(existing[1]) > confidence:
        item_key = existing[0]
    else:
        if existing:
            item_key = existing[0]
        connection.execute(
            "INSERT INTO items VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(item_key) DO UPDATE SET "
            "item_id=COALESCE(excluded.item_id,items.item_id), name=excluded.name, "
            "description=COALESCE(excluded.description,items.description), max_stack=COALESCE(excluded.max_stack,items.max_stack), "
            "inventory_image=COALESCE(excluded.inventory_image,items.inventory_image), source_page_id=excluded.source_page_id, "
            "confidence=MAX(excluded.confidence,items.confidence), extraction_method=excluded.extraction_method",
            (item_key, item_id, name, clean_text(description) or None, max_stack, clean_text(image) or None, page_id, confidence, method),
        )
    for category in categories:
        connection.execute("INSERT OR IGNORE INTO item_categories VALUES (?, ?)", (item_key, category))
    return item_key


def normalize_page(connection: sqlite3.Connection, page: dict):
    page_id, title, text = page["page_id"], page["title"], page["wikitext"]
    categories = page["categories"]
    item_key = None
    parsed_templates = []
    for raw in template_invocations(text):
        name, positional, named = parse_template(raw)
        parsed_templates.append((name, positional, named, raw))
        if "infobox" not in name.lower():
            continue
        item_id = parse_int(named.get("itemid", ""))
        item_name = named.get("name") or title
        connection.execute(
            "INSERT INTO infoboxes(page_id,template_name,item_id,name,description,max_stack,inventory_image,raw_json) VALUES(?,?,?,?,?,?,?,?)",
            (page_id, name, item_id, clean_text(item_name), clean_text(named.get("description", "")) or None,
             parse_int(named.get("maxstack", "")), clean_text(named.get("inventoryimage", "")) or None,
             json.dumps(named, ensure_ascii=False, sort_keys=True)),
        )
        item_key = upsert_item(
            connection, name=item_name, item_id=item_id, description=named.get("description"),
            max_stack=parse_int(named.get("maxstack", "")), image=named.get("inventoryimage"),
            page_id=page_id, confidence=0.98 if item_id is not None else 0.82,
            method=f"{name} template", categories=categories,
        )

    tables = parse_tables(text)
    for table_index, table in enumerate(tables):
        cursor = connection.execute(
            "INSERT INTO wiki_tables(page_id,table_index,section,raw_wikitext) VALUES(?,?,?,?)",
            (page_id, table_index, table["section"], table["raw"]),
        )
        table_id = cursor.lastrowid
        for row_index, row in enumerate(table["rows"]):
            row_id = connection.execute("INSERT INTO wiki_table_rows(table_id,row_index) VALUES(?,?)", (table_id, row_index)).lastrowid
            for cell_index, cell in enumerate(row["cells"]):
                connection.execute(
                    "INSERT INTO wiki_table_cells VALUES(?,?,?,?,?)",
                    (row_id, cell_index, int(cell["header"]), cell["raw"], cell["text"]),
                )
            cells = [cell["text"] for cell in row["cells"] if not cell["header"]]
            if len(cells) >= 3:
                numeric_id = parse_int(cells[-1]) if re.fullmatch(r"\s*\d+\s*", cells[-1]) else None
                if numeric_id is not None:
                    candidate = next((cell for cell in cells[:3] if cell and not cell.isdigit()), "")
                    upsert_item(
                        connection, name=candidate, item_id=numeric_id, description=None, max_stack=None,
                        image=None, page_id=page_id, confidence=0.78, method="numeric wiki table row",
                        categories=categories + ([table["section"]] if table["section"] else []),
                    )

    recipe_signatures = set()
    for name, positional, _named, raw in parsed_templates:
        if name.lower().replace(" ", "") != "craftingrecipe" or not positional:
            continue
        station = clean_text(positional[0])
        ingredients = []
        values = positional[1:]
        for index in range(0, len(values), 2):
            ingredient = clean_text(values[index])
            if not ingredient:
                continue
            quantity = parse_int(values[index + 1]) if index + 1 < len(values) else None
            ingredients.append((ingredient, quantity, values[index]))
        signature = (station.lower(), tuple((name.lower(), qty) for name, qty, _ in ingredients))
        if not ingredients or signature in recipe_signatures:
            continue
        recipe_signatures.add(signature)
        output_name = clean_text(title)
        output_key = item_key or key_for(output_name)
        recipe_id = connection.execute(
            "INSERT INTO recipes(page_id,output_item_key,output_name,output_quantity,station,recipe_type,source_context,confidence,raw_wikitext) VALUES(?,?,?,?,?,?,?,?,?)",
            (page_id, output_key if connection.execute("SELECT 1 FROM items WHERE item_key=?", (output_key,)).fetchone() else None,
             output_name, 1, station, "crafting", "CraftingRecipe template", 0.92, "{{" + raw + "}}"),
        ).lastrowid
        for position, (ingredient, quantity, raw_value) in enumerate(ingredients):
            connection.execute(
                "INSERT INTO recipe_ingredients VALUES(?,?,?,?,?,?)",
                (recipe_id, position, key_for(ingredient), ingredient, quantity, raw_value),
            )

    if title not in SEED_PAGES and not title.startswith("Template:") and not item_key:
        connection.execute(
            "INSERT INTO import_warnings(page_id,code,message,context) VALUES(?,?,?,?)",
            (page_id, "NO_ITEM_INFOBOX", "Category member has no recognized item infobox.", title),
        )


def create_summary(connection: sqlite3.Connection, fetched_at: str) -> dict:
    scalar = lambda query: connection.execute(query).fetchone()[0]
    by_category = dict(connection.execute(
        "SELECT category,COUNT(*) FROM item_categories GROUP BY category ORDER BY category"
    ).fetchall())
    return {
        "schemaVersion": 1,
        "generatedAt": fetched_at,
        "source": API_URL,
        "license": {"name": LICENSE_NAME, "url": LICENSE_URL},
        "counts": {
            "pages": scalar("SELECT COUNT(*) FROM pages"),
            "contentPages": scalar("SELECT COUNT(*) FROM pages WHERE page_kind='content'"),
            "templatePages": scalar("SELECT COUNT(*) FROM pages WHERE page_kind='template'"),
            "items": scalar("SELECT COUNT(*) FROM items"),
            "itemsWithNumericId": scalar("SELECT COUNT(*) FROM items WHERE item_id IS NOT NULL"),
            "recipes": scalar("SELECT COUNT(*) FROM recipes"),
            "recipeIngredients": scalar("SELECT COUNT(*) FROM recipe_ingredients"),
            "unresolvedRecipeIngredients": scalar("SELECT COUNT(*) FROM recipe_ingredients WHERE ingredient_key IS NULL"),
            "resourceAliases": scalar("SELECT COUNT(*) FROM resource_aliases"),
            "tables": scalar("SELECT COUNT(*) FROM wiki_tables"),
            "tableCells": scalar("SELECT COUNT(*) FROM wiki_table_cells"),
            "warnings": scalar("SELECT COUNT(*) FROM import_warnings"),
        },
        "itemsByCategory": by_category,
    }


def ingest_resource_aliases(connection: sqlite3.Connection, pages: list[dict]):
    page = next((candidate for candidate in pages if candidate["title"] == "Template:Resource"), None)
    if not page:
        return
    names, images = {}, {}
    for line in page["wikitext"].splitlines():
        match = re.match(r"^\|\s*([^=|{}]+?)\s*=\s*([^{}]+?)\s*$", line)
        if not match:
            continue
        alias, value = compact_key(match.group(1)), clean_text(match.group(2))
        if not alias or alias == "default" or not value:
            continue
        if re.search(r"\.(?:png|jpe?g|webp)$", value, flags=re.I):
            images.setdefault(alias, value)
        else:
            names.setdefault(alias, value)

    def item_lookup():
        return [(item_key, compact_key(name)) for item_key, name in connection.execute("SELECT item_key,name FROM items")]

    for alias in sorted(set(names) | set(images)):
        display_name = names.get(alias) or alias
        candidates = item_lookup()
        display_key = compact_key(display_name)
        exact = [item_key for item_key, compact in candidates if compact == display_key]
        singular = [item_key for item_key, compact in candidates if compact.rstrip("s") == display_key.rstrip("s")]
        suffix = [item_key for item_key, compact in candidates if compact.endswith(display_key) or display_key.endswith(compact)]
        matches = exact or singular or suffix
        if len(matches) == 1:
            item_key, confidence = matches[0], 0.90
        else:
            item_key = upsert_item(
                connection, name=display_name, item_id=None, description=None, max_stack=None,
                image=images.get(alias), page_id=page["page_id"], confidence=0.62,
                method="Template:Resource alias", categories=["Template resource alias"],
            )
            confidence = 0.62
        connection.execute(
            "INSERT OR REPLACE INTO resource_aliases VALUES(?,?,?,?,?,?)",
            (alias, display_name, images.get(alias), item_key, page["page_id"], confidence),
        )


def resolve_ingredient_keys(connection: sqlite3.Connection):
    aliases = {}
    for item_key, item_id, name in connection.execute("SELECT item_key,item_id,name FROM items"):
        for candidate in (item_key, name, str(item_id) if item_id is not None else ""):
            compact = compact_key(candidate)
            if compact:
                aliases.setdefault(compact, item_key)
    for alias, item_key in connection.execute("SELECT alias_key,item_key FROM resource_aliases"):
        aliases[compact_key(alias)] = item_key
    for recipe_id, position, ingredient_name in connection.execute(
        "SELECT recipe_id,position,ingredient_name FROM recipe_ingredients"
    ).fetchall():
        resolved = aliases.get(compact_key(ingredient_name))
        connection.execute(
            "UPDATE recipe_ingredients SET ingredient_key=? WHERE recipe_id=? AND position=?",
            (resolved, recipe_id, position),
        )


def load_cached_pages(database: Path) -> dict[str, dict]:
    if not database.is_file():
        return {}
    connection = sqlite3.connect(f"file:{database.as_posix()}?mode=ro", uri=True)
    connection.row_factory = sqlite3.Row
    try:
        pages = {}
        for row in connection.execute("SELECT * FROM pages"):
            page_id = row["page_id"]
            child_values = lambda table, column: [
                value[0] for value in connection.execute(
                    f"SELECT {column} FROM {table} WHERE page_id=? ORDER BY {column}", (page_id,)
                )
            ]
            pages[row["title"]] = {
                "page_id": page_id, "revision_id": row["revision_id"], "title": row["title"],
                "display_title": row["display_title"], "url": row["url"], "wikitext": row["wikitext"],
                "categories": child_values("page_categories", "category"),
                "links": child_values("page_links", "target_title"),
                "templates": child_values("page_templates", "template_title"),
                "images": child_values("page_images", "image_name"),
                "external_links": child_values("page_external_links", "url"),
            }
        return pages
    finally:
        connection.close()


def build_database(output: Path, summary_path: Path, delay: float, max_pages: int | None, reuse_existing: bool = False):
    client, fetched_at = WikiClient(delay), utc_now()
    cached_pages = load_cached_pages(output) if reuse_existing else {}
    site = client.request(action="query", meta="siteinfo", siprop="general|rightsinfo")
    rights = site.get("query", {}).get("rightsinfo", {})
    titles = set(SEED_PAGES)
    category_counts = {}
    for category in CATEGORIES:
        members = client.category_members(category)
        category_counts[category] = len(members)
        titles.update(members)
    content_titles = sorted(titles)
    if max_pages:
        content_titles = content_titles[:max_pages]

    pages, template_titles, failures = [], set(), []
    failed_content = []
    for index, title in enumerate(content_titles, 1):
        print(f"[{index}/{len(content_titles)}] {title}", file=sys.stderr)
        if title in cached_pages:
            page = cached_pages[title]
            pages.append(page)
            template_titles.update(value for value in page["templates"] if value.startswith("Template:"))
            continue
        try:
            page = client.parse_page(title)
            pages.append(page)
            template_titles.update(value for value in page["templates"] if value.startswith("Template:"))
        except Exception as error:
            print(f"warning: {title}: {error}", file=sys.stderr)
            failed_content.append(title)
    if failed_content:
        print(f"Retrying {len(failed_content)} content page(s) after cooldown ...", file=sys.stderr)
        time.sleep(3)
        for title in failed_content:
            try:
                page = client.parse_page(title)
                pages.append(page)
                template_titles.update(value for value in page["templates"] if value.startswith("Template:"))
            except Exception as error:
                message = str(error)
                failures.append(("PAGE_FETCH_FAILED", message, title))
                print(f"warning: final failure for {title}: {message}", file=sys.stderr)
    for index, title in enumerate(sorted(template_titles), 1):
        print(f"[template {index}/{len(template_titles)}] {title}", file=sys.stderr)
        if title in cached_pages:
            pages.append(cached_pages[title])
            continue
        try:
            pages.append(client.parse_page(title))
        except Exception as error:
            message = str(error)
            failures.append(("TEMPLATE_FETCH_FAILED", message, title))
            print(f"warning: {title}: {message}", file=sys.stderr)

    output.parent.mkdir(parents=True, exist_ok=True)
    temporary = output.with_suffix(output.suffix + ".tmp")
    if temporary.exists():
        temporary.unlink()
    connection = sqlite3.connect(temporary)
    try:
        connection.executescript(SCHEMA)
        metadata = {
            "schema_version": "1", "generated_at": fetched_at, "source_api": API_URL,
            "source_site": site.get("query", {}).get("general", {}).get("sitename", "Aloft Wiki"),
            "source_generator": site.get("query", {}).get("general", {}).get("generator", "MediaWiki"),
            "license_name": rights.get("text") or LICENSE_NAME,
            "license_url": rights.get("url") or LICENSE_URL,
            "user_agent": USER_AGENT,
            "categories": json.dumps(category_counts, sort_keys=True),
        }
        connection.executemany("INSERT INTO metadata VALUES (?, ?)", metadata.items())
        for page in pages:
            insert_page(connection, page, fetched_at)
        for page in pages:
            if not page["title"].startswith("Template:"):
                normalize_page(connection, page)
        ingest_resource_aliases(connection, pages)
        resolve_ingredient_keys(connection)
        for code, message, context in failures:
            connection.execute(
                "INSERT INTO import_warnings(page_id,code,message,context) VALUES(NULL,?,?,?)",
                (code, message, context),
            )
        connection.execute("PRAGMA user_version = 1")
        connection.commit()
        summary = create_summary(connection, fetched_at)
        integrity = connection.execute("PRAGMA integrity_check").fetchone()[0]
        if integrity != "ok":
            raise RuntimeError(f"SQLite integrity check failed: {integrity}")
    finally:
        connection.close()
    os.replace(temporary, output)
    summary_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=Path("data/aloft-itemdb.sqlite"))
    parser.add_argument("--summary", type=Path, default=Path("data/itemdb-summary.json"))
    parser.add_argument("--delay", type=float, default=0.12, help="Minimum delay between API requests")
    parser.add_argument("--max-pages", type=int, help="Limit content pages for parser smoke tests")
    parser.add_argument(
        "--reuse-existing", action="store_true",
        help="Reuse raw pages already in the output DB and fetch only missing pages; intended for interrupted-import recovery",
    )
    args = parser.parse_args()
    summary = build_database(args.output, args.summary, args.delay, args.max_pages, args.reuse_existing)
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
