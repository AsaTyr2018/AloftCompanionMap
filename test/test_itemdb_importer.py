import importlib.util
import unittest
from pathlib import Path


SCRIPT = Path(__file__).parents[1] / "scripts" / "import-itemdb.py"
SPEC = importlib.util.spec_from_file_location("itemdb_importer", SCRIPT)
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)

CLEANER_SCRIPT = Path(__file__).parents[1] / "scripts" / "build-cleaned-itemdb.py"
CLEANER_SPEC = importlib.util.spec_from_file_location("itemdb_cleaner", CLEANER_SCRIPT)
CLEANER = importlib.util.module_from_spec(CLEANER_SPEC)
CLEANER_SPEC.loader.exec_module(CLEANER)


class ItemDbImporterTests(unittest.TestCase):
    def test_nested_templates_remain_one_top_level_argument(self):
        name, positional, named = MODULE.parse_template(
            "ToolInfoBox|Name=Field Guide|Recipe1={{CraftingRecipe|workbench|wood|1|rope|2}}"
        )
        self.assertEqual(name, "ToolInfoBox")
        self.assertEqual(named["name"], "Field Guide")
        self.assertIn("CraftingRecipe|workbench", named["recipe1"])
        self.assertEqual(positional, [])

    def test_camel_case_ids_make_stable_keys(self):
        self.assertEqual(MODULE.key_for("BrightsunFlower"), "brightsun-flower")
        self.assertEqual(MODULE.compact_key("Brightsun Flower"), "brightsunflower")

    def test_wiki_table_rows_are_preserved(self):
        tables = MODULE.parse_tables("""== Recipes ==
{| class="wikitable"
! Product !! Ingredient
|-
| Rope || Mykter Fibre
|}
""")
        self.assertEqual(tables[0]["section"], "Recipes")
        self.assertEqual(tables[0]["rows"][1]["cells"][0]["text"], "Rope")

    def test_cleaner_parses_recipe_ingredients_and_quantity(self):
        parsed = CLEANER.parse_recipe("{{CraftingRecipe|workbench|carvedwood|2|rope|1}}")
        self.assertEqual(parsed, ("workbench", [("carvedwood", 2), ("rope", 1)]))

    def test_cleaner_understands_explicit_boolean_fields(self):
        self.assertTrue(CLEANER.truthy("true"))
        self.assertFalse(CLEANER.truthy("no"))
        self.assertIsNone(CLEANER.truthy("sometimes"))


if __name__ == "__main__":
    unittest.main()
