# Item Database Research

## Purpose

The ItemDB knowledge base supports a future companion page for searching Aloft items, categories, acquisition sources, crafting stations, ingredients, outputs, cooking effects, and reverse recipe relationships.

The application exposes the cleaned snapshot through an offline ItemDB page. The canonical and cleaned SQLite files remain maintenance artifacts; a compact generated JSON payload keeps the distributed application dependency-free.

## Source strategy

The public Official Aloft Wiki is the primary content source because it publishes item IDs and structured item and recipe templates through a MediaWiki API. The wiki is community-maintained and Aloft is in Early Access, so the importer preserves provenance and uncertainty instead of treating the source as infallible.

Steam guides and announcements may be used later for manual comparison, but they are not imported into this snapshot. A future optional local verifier may compare normalized IDs and recipes with the user's installed Aloft version without copying or redistributing game assemblies or assets.

## Schema overview

- `metadata`: schema, generation time, source API, license, category coverage, and importer identity.
- `pages`: lossless page source with stable page and revision IDs.
- `page_*`: source categories, links, templates, image names, and external links.
- `infoboxes`: recognized infobox fields plus their complete named-argument JSON.
- `items` and `item_categories`: normalized item records and extraction confidence.
- `resource_aliases`: the wiki's own compact recipe/resource identifiers mapped to display names, image references, and normalized items.
- `recipes` and `recipe_ingredients`: recipes represented by structured wiki templates.
- `wiki_tables`, `wiki_table_rows`, and `wiki_table_cells`: generic preservation of tables that are not safe to interpret automatically yet, including large crafting, cooking, and building tables.
- `import_warnings`: pages or source records requiring future review.

This division lets later tooling improve normalization without re-downloading historical source text or losing facts the first parser did not understand.

## Application-ready derivative

`aloft-itemdb_cleaned.sqlite` is built from the canonical snapshot without changing it. The cleaner creates one record per recognized item infobox, including separate building objects when a single wiki page defines several of them. Only schema-compatible details are retained: identity, type, description, stack size, inventory-image reference, loot/release flags, categories, biomes, supported stats and bonuses, aliases, and revision provenance.

Recipes are reconstructed from each infobox's recipe or build-cost field. A recipe enters the cleaned database only when its output and every ingredient resolve to an item. `recipes` and `recipe_ingredients` form the normalized many-to-many model. `recipe_choices_by_ingredient` is the direct UI query for selecting among multiple recipes that consume the same ingredient; `recipes_for_item` supplies both recipe directions on detail pages.

The cleaner deliberately excludes technical wiki categories, overview/table-only candidates that lack a recognized item infobox, and unresolved recipes. Counts are written to `itemdb_cleaned-summary.json`. It retains source-published numeric-ID collisions as conflicts because guessing which wiki entry is correct would be less reliable than exposing nullable/ambiguous lookup results.

## Update process

1. Run the importer manually; the application never crawls the wiki at runtime.
2. Review `itemdb-summary.json` for unexpected coverage changes.
3. Generate `aloft-itemdb_cleaned.sqlite` with `python scripts/build-cleaned-itemdb.py`.
4. Review `itemdb_cleaned-summary.json`, then run both database validators and the parser unit tests.
5. Inspect new warnings, revision changes, duplicate IDs, and unresolved ingredients.
6. Review the database diff semantically with SQL reports before publishing a new snapshot.
7. Record the Aloft version used for any future local verification separately from the wiki revision.

## Known limitations

- Some category members are overview pages, redirects, stubs, or incomplete articles rather than items.
- A numeric wiki ID can be missing even when an item exists in the game.
- Generic cooking combinations and complex wiki tables are retained losslessly but are not all normalized as recipes yet.
- Wiki template aliases may use internal compact names that require item-key resolution.
- Building pieces and unlock trees use several specialized templates and need a dedicated normalization pass.
- Image licensing must be reviewed per file before any image is bundled or cached.
- Extraction confidence measures parser certainty, not correctness of the underlying community-authored statement.

## Initial snapshot

The 2026-08-04 snapshot contains:

- 278 content pages and 49 supporting template pages;
- 196 normalized item candidates, including 158 numeric item IDs;
- 158 aliases recovered from the wiki's resource template;
- 187 structured recipes with 467 ingredient positions;
- 597 generic wiki tables containing 10,253 retained cells;
- one unresolved recipe ingredient alias (`injuredsportoxsample`), retained verbatim for review;
- 126 category pages without a recognized item infobox, retained as raw sources rather than discarded;
- one unavailable helper template (`Template:Reflist`), which does not contain game data.

## Serving model

`scripts/export-itemdb-web.py` generates `public/data/itemdb.json` from `aloft-itemdb_cleaned.sqlite`. The ItemDB page consumes that local payload, never exposes raw Wikitext, and performs no live wiki requests. Every detail page retains its source page and revision provenance. Island-content labels link to exact item records where possible and otherwise preserve the label as a catalog search.
