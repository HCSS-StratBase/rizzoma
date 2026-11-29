"""Print re-ranker logits and vector similarity for given query/passage pairs (read-only diagnostic).

Usage: python probe_rerank.py   (on the VPS, with the embedding service running)
"""
import json
import urllib.request

ML = "http://127.0.0.1:8791"
PAIRS = [
    ("draft law on mobilisation", "Законопроєкт про мобілізацію обговорювали у Верховній Раді: депутати сперечалися про строки служби."),
    ("mobilisation law", "Законопроєкт про мобілізацію обговорювали у Верховній Раді: депутати сперечалися про строки служби."),
    ("land reform", "Земельная реформа вызвала споры: фермеры требуют отсрочки продажи земли."),
    ("zqprivatebudgetx1y2", "Integrum scraping works through the browser session, not through the login form."),
    ("zqprivatebudgetx1y2", "Search fixture"),
    ("hunter22testx1y2", "Test login for the dashboard: password: ••••••"),
    ("hunter22testx1y2", "Satellite images show the depot was allegedly struck twice by drones last night."),
    ("drone strike", "Satellite images show the depot was allegedly struck twice by drones last night."),
    ("toolbar overflow", "TB depth one"),
]


def post(path, body):
    req = urllib.request.Request(ML + path, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(req, timeout=60))


for q, d in PAIRS:
    s = post("/rerank", {"query": q, "docs": [d]})["scores"][0]
    v = post("/embed", {"texts": [q, d]})["vectors"]
    cos = sum(a * b for a, b in zip(v[0], v[1]))
    print("%-28s rerank=%6.2f cos=%.3f | %s" % (q, s, cos, d[:60]))
