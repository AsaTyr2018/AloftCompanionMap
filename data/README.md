# Aloft Item Knowledge Snapshot

`aloft-itemdb.sqlite` is a provenance-rich, heuristic snapshot of public Aloft Wiki content. It is the working knowledge base for a future ItemDB interface; it is not presented as an authoritative game dump.

The database stores two layers:

1. Lossless source records: page wikitext, revision IDs, categories, links, template references, image names, external links, and every detected wiki table cell.
2. Conservative normalized records: item infoboxes, numeric item IDs, categories, crafting recipes, stations, ingredients, quantities, extraction method, and confidence.

The current snapshot contains 327 source pages, 196 normalized item records, 158 numeric item IDs, 158 resource aliases, 187 structured recipes, 467 ingredient rows, and 10,253 generic table cells. One recipe ingredient remains intentionally unresolved because the source uses an alias absent from its own resource template.

Unknown pages and unresolved relations remain available in the source layer. They are never silently discarded merely because the current heuristic cannot normalize them.

## Files

- `aloft-itemdb.sqlite`: canonical source and normalized relational data.
- `itemdb-summary.json`: review-friendly coverage summary.
- `ATTRIBUTION.md`: source, licensing, and attribution requirements.

The snapshot contains wiki text and references to image filenames, but no downloaded Aloft or wiki images.

## Rebuild

Python 3.10 or newer is required only for maintaining the snapshot:

```powershell
python scripts/import-itemdb.py
python scripts/validate-itemdb.py
python test/test_itemdb_importer.py
```

The importer uses a descriptive User-Agent, throttles requests, writes to a temporary SQLite file, runs an integrity check, and atomically replaces the previous snapshot only after success.

An interrupted or partially rate-limited import can be repaired without re-fetching every successful page:

```powershell
python scripts/import-itemdb.py --reuse-existing
```

This recovery mode intentionally reuses stored revisions. Do not use it for a normal freshness update, where every current page revision should be requested again.

## Reliability model

- `0.98`: an item with a numeric ID extracted from a recognized item infobox.
- `0.82`: an item extracted from a recognized infobox without a numeric ID.
- `0.78`: an item and numeric ID inferred from a central wiki table.
- `0.92`: a recipe extracted from a `CraftingRecipe` template.
- `0.90`: a resource-template alias linked unambiguously to an existing item.
- `0.62`: a resource-template alias retained as a provisional item because no unique existing item matched.

These values express extraction confidence, not factual certainty. Wiki errors, outdated pages, unreleased content, redirects, and Early Access changes can still be present.
