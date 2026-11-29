"""Print the best meaning-based (vector) scores for sensible and nonsense queries, to set the relevance floor.

Usage (on the VPS): /srv/rizzoma-search/venv/bin/python calibrate_meaning.py
Read-only: embeds each query through the embedding service and runs a vector search; prints the top 5 scores and
the first words of the best hit. OpenSearch cosinesimil scores are (1 + cosine) / 2.
"""
import json
import urllib.request

OS = "http://127.0.0.1:9201/rizzoma_blips/_search"
ML = "http://127.0.0.1:8791/embed"
QUERIES = {
    "nonsense": ["qqqqnotfoundqqqq", "xyzzy plugh", "asdfgh jkl", "zzzz", "kumquat orbital tuba"],
    "sensible": ["toolbar overflow", "kanban board gadget", "follow the green unread", "drone strikes Ukraine",
                 "how to invite a colleague", "мобілізація", "poll vote", "fractal showcase"],
}


def post(url, body):
    req = urllib.request.Request(url, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(req, timeout=60))


for group, qs in QUERIES.items():
    for q in qs:
        v = post(ML, {"texts": [q]})["vectors"][0]
        hits = post(OS, {"size": 5, "_source": ["text"], "query": {"nested": {"path": "passages", "score_mode": "max",
                    "query": {"knn": {"passages.vec": {"vector": v, "k": 50}}}}}})["hits"]["hits"]
        scores = [round(h["_score"], 3) for h in hits]
        top = (hits[0]["_source"].get("text") or "").replace("\n", " ")[:60] if hits else ""
        print("%-9s %-28s %s | %s" % (group, q, scores, top))
