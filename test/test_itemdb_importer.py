import importlib.util
import unittest
from pathlib import Path


SCRIPT = Path(__file__).parents[1] / "scripts" / "import-itemdb.py"
SPEC = importlib.util.spec_from_file_location("itemdb_importer", SCRIPT)
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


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


if __name__ == "__main__":
    unittest.main()
