#!/usr/bin/env python3
"""Validate the checked-in Aloft item knowledge snapshot."""

import argparse
import json
import sqlite3
from pathlib import Path


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("database", nargs="?", type=Path, default=Path("data/aloft-itemdb.sqlite"))
    parser.add_argument("--summary", type=Path, default=Path("data/itemdb-summary.json"))
    args = parser.parse_args()
    if not args.database.is_file():
        raise SystemExit(f"Database not found: {args.database}")
    connection = sqlite3.connect(f"file:{args.database.as_posix()}?mode=ro", uri=True)
    try:
        integrity = connection.execute("PRAGMA integrity_check").fetchone()[0]
        if integrity != "ok":
            raise SystemExit(f"SQLite integrity check failed: {integrity}")
        metadata = dict(connection.execute("SELECT key,value FROM metadata"))
        required_metadata = {"schema_version", "generated_at", "source_api", "license_name", "license_url"}
        missing = required_metadata - metadata.keys()
        if missing:
            raise SystemExit(f"Missing metadata: {', '.join(sorted(missing))}")
        counts = {
            "pages": connection.execute("SELECT COUNT(*) FROM pages").fetchone()[0],
            "items": connection.execute("SELECT COUNT(*) FROM items").fetchone()[0],
            "recipes": connection.execute("SELECT COUNT(*) FROM recipes").fetchone()[0],
            "tableCells": connection.execute("SELECT COUNT(*) FROM wiki_table_cells").fetchone()[0],
        }
        if counts["pages"] < 200 or counts["items"] < 100 or counts["tableCells"] < 1000:
            raise SystemExit(f"Snapshot coverage is unexpectedly small: {counts}")
        summary = json.loads(args.summary.read_text(encoding="utf-8"))
        for key, value in counts.items():
            if summary["counts"].get(key) != value:
                raise SystemExit(f"Summary mismatch for {key}: {summary['counts'].get(key)} != {value}")
        print(f"ItemDB OK: {counts['pages']} pages, {counts['items']} items, {counts['recipes']} recipes")
    finally:
        connection.close()


if __name__ == "__main__":
    main()
