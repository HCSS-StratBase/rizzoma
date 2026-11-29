"""Print the best meaning-based (vector) scores for sensible and nonsense queries, to set the relevance floor.

Usage (on the VPS): /srv/rizzoma-search/venv/bin/python calibrate_meaning.py
Read-only: embeds each query through the embedding service and runs a vector search; prints the top 5 scores and
the first words of the best hit. OpenSearch cosinesimil scores are (1 + cosine) / 2.
"""
import json
import urllib.request

OS = "http://127.0.0.1:9201/rizzoma_blips/_search"
ML = "http://127.0.0.1:8791/embed"
RR = "http://127.0.0.1:8791/rerank"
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
        hits = post(OS, {"size": 12, "_source": ["text", "topic_title", "path"], "query": {"bool": {
            "must": [{"nested": {"path": "passages", "score_mode": "max",
                                 "query": {"knn": {"passages.vec": {"vector": v, "k": 50}}}}}],
            "filter": [{"range": {"text_chars": {"gt": 0}}}]}}})["hits"]["hits"]
        scores = [round(h["_score"], 3) for h in hits[:5]]
        docs = ["%s\n%s\n%s" % (h["_source"].get("topic_title", ""), h["_source"].get("path", ""), h["_source"].get("text", ""))
                for h in hits]
        rr = post(RR, {"query": q, "docs": docs})["scores"] if docs else []
        best = max(range(len(rr)), key=lambda i: rr[i]) if rr else None
        top = docs[best].replace("\n", " ")[:70] if best is not None else ""
        print("%-9s %-26s vec=%s rerank_max=%s | %s" % (group, q, scores, round(rr[best], 2) if rr else None, top))
