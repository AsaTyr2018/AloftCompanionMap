# Aloft Item Knowledge Snapshot

`aloft-itemdb.sqlite` is a provenance-rich, heuristic snapshot of public Aloft Wiki content. It is the working knowledge base for a future ItemDB interface; it is not presented as an authoritative game dump.

The canonical database stores two layers:

1. Lossless source records: page wikitext, revision IDs, categories, links, template references, image names, external links, and every detected wiki table cell.
2. Conservative normalized records: item infoboxes, numeric item IDs, categories, crafting recipes, stations, ingredients, quantities, extraction method, and confidence.

The current snapshot contains 327 source pages, 196 normalized item records, 158 numeric item IDs, 158 resource aliases, 187 structured recipes, 467 ingredient rows, and 10,253 generic table cells. One recipe ingredient remains intentionally unresolved because the source uses an alias absent from its own resource template.

Unknown pages and unresolved relations remain available in the source layer. They are never silently discarded merely because the current heuristic cannot normalize them.

## Files

- `aloft-itemdb.sqlite`: canonical source and normalized relational data.
- `itemdb-summary.json`: review-friendly coverage summary.
- `aloft-itemdb_cleaned.sqlite`: compact, application-ready derivative. It contains only typed items and fully resolved recipes; the raw snapshot is never modified while this file is built.
- `itemdb_cleaned-summary.json`: retained, excluded, and relationship counts for the cleaned derivative.
- `ATTRIBUTION.md`: source, licensing, and attribution requirements.

The snapshot contains wiki text and references to image filenames, but no downloaded Aloft or wiki images.

## Rebuild

Python 3.10 or newer is required only for maintaining the snapshot:

```powershell
python scripts/import-itemdb.py
python scripts/build-cleaned-itemdb.py
python scripts/validate-itemdb.py
python scripts/validate-cleaned-itemdb.py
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

## Cleaned serving database

The cleaned database is regenerated locally from `aloft-itemdb.sqlite`; it does not contact the wiki. Its tables cover item identity, type, description, stack size, loot and release flags, categories, biomes, selected gameplay attributes, aliases, source provenance, recipes, stations, outputs, ingredients, and quantities.

Every recipe and ingredient row has a valid item foreign key. Technical wiki categories, raw overview/table candidates, and recipes with unresolved ingredients are excluded. Exclusion counts remain visible in `itemdb_cleaned-summary.json`. Conflicting numeric IDs published by the source are retained as documented conflicts instead of silently choosing one item.

The serving views back the generated web payload and ItemDB UI:

- `item_recipe_counts` exposes the number of recipes that create or consume each item.
- `recipe_choices_by_ingredient` returns one option per output recipe, including `option_count`; when that count is greater than one, the UI should display a recipe picker.
- `recipes_for_item` unifies the `crafted_by` and `used_in` directions for an item detail page.
- `numeric_item_id_conflicts` lists every item affected by a source-published duplicate ID; those items are downgraded to partial quality.

Source page URLs and revision IDs are carried into both item and recipe records. Image fields remain filename references only.

Generate and verify the browser payload after rebuilding the cleaned database:

```powershell
python scripts/export-itemdb-web.py
python scripts/validate-itemdb-web.py
```
