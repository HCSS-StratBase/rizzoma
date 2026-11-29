"""Unit tests for the search indexer and masking (no network): python3 -m unittest services/search/test_search_services.py"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import indexer  # noqa: E402
from masking import MASK, find_secrets, mask_secrets  # noqa: E402


class FakeDocs:
    def __init__(self, docs):
        self.d = docs

    def get(self, i):
        return self.d.get(i)


class TestMasking(unittest.TestCase):
    def test_connection_string(self):
        s = "postgresql+psycopg2://postgres:S3cret@138.201.62.161:5432/integrum"
        self.assertNotIn("S3cret", mask_secrets(s))
        self.assertIn("postgres:" + MASK + "@138.201.62.161", mask_secrets(s))
        kinds = list(find_secrets(s))
        self.assertEqual(kinds, [("url-credentials", "postgresql+psycopg2://postgres@138.201.62.161:5432/integrum")])

    def test_inventory_never_yields_the_value(self):
        for kind, hint in find_secrets("password: hunter22 and token=AbCdEf0123456789XyZ"):
            self.assertNotIn("hunter22", hint)
            self.assertNotIn("AbCdEf0123456789XyZ", hint)

    def test_prose_untouched(self):
        p = "the token count and the risk-assessment framework"
        self.assertEqual(mask_secrets(p), p)


class TestExtractAndBuild(unittest.TestCase):
    def test_visible_text_and_facts(self):
        html = ('<ul><li>See <a href="https://x.org">the <span style="font-weight: bold;">struck</span> site</a></li>'
                '<li><span data-type="mention" data-id="u7">@Liliia</span> <span data-tag="Ukraine">#Ukraine</span></li>'
                '<li><img src="a.png"> <span data-task-widget="1">task</span></li></ul>')
        ex = indexer.extract(html)
        self.assertIn("See the struck site", ex.text())
        self.assertEqual(ex.links, 1)
        self.assertEqual(ex.images, 1)
        self.assertEqual(ex.tasks, 1)
        self.assertEqual(ex.mentions, {"u7"})
        self.assertEqual(ex.tags, {"ukraine"})

    def test_blip_doc_masked_with_path(self):
        topic = {"_id": "t1", "type": "topic", "title": "Integrum"}
        parent = {"_id": "t1:b1", "type": "blip", "waveId": "t1", "content": "<ul><li>Scraping notes</li></ul>"}
        blip = {"_id": "t1:b2", "type": "blip", "waveId": "t1", "parentId": "t1:b1", "authorName": "Hryhorii",
                "content": "<ul><li>db postgresql://postgres:pw12345@h:5432/x</li></ul>", "updatedAt": 5}
        sd = indexer.build_doc(blip, FakeDocs({"t1": topic, "t1:b1": parent}))
        self.assertEqual(sd["topic_id"], "t1")
        self.assertEqual(sd["path"], "Scraping notes")
        self.assertNotIn("pw12345", sd["text"])
        self.assertEqual(sd["author"], "Hryhorii")

    def test_deleted_or_orphan_blips_are_not_indexed(self):
        topic = {"_id": "t1", "type": "topic", "title": "T"}
        self.assertIsNone(indexer.build_doc({"_id": "t1:b", "type": "blip", "waveId": "t1", "deleted": True}, FakeDocs({"t1": topic})))
        self.assertIsNone(indexer.build_doc({"_id": "t9:b", "type": "blip", "waveId": "t9"}, FakeDocs({})))
        self.assertIsNone(indexer.build_doc({"_id": "t1:b", "type": "blip", "waveId": "t1"},
                                            FakeDocs({"t1": {"_id": "t1", "type": "topic", "deleted": True}})))

    def test_topic_root_drops_the_title_heading(self):
        sd = indexer.build_doc({"_id": "t1", "type": "topic", "title": "Help!",
                                "content": "<h1>Help!</h1><ul><li>Progress</li></ul>"}, FakeDocs({}))
        self.assertEqual(sd["doc_kind"], "topic_root")
        self.assertEqual(sd["text"], "Progress")


class TestPassages(unittest.TestCase):
    def test_every_word_lands_in_a_passage(self):
        orig = indexer.http
        indexer.http = lambda *a, **k: (_ for _ in ()).throw(OSError("offline"))
        try:
            words = ["w%d" % i for i in range(1000)]
            ps = indexer.passages_for("Title", "path", " ".join(words))
        finally:
            indexer.http = orig
        got = [w for p in ps for w in p.split("\n", 1)[1].split()]
        self.assertEqual(got, words)
        self.assertTrue(all(p.startswith("Title / path\n") for p in ps))


if __name__ == "__main__":
    unittest.main()
