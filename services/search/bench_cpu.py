"""Measure embedding and re-ranking speed on the VPS CPU (no GPU) before choosing models.

Usage: python bench_cpu.py <threads>
Prints per-model load time, single-query embed latency (p50/p95 over 20 runs), batch throughput
(blips per second over 256 realistic texts), and re-rank latency for 30 query-document pairs (p50/p95 over 10 runs).
"""
import statistics
import sys
import time

import torch
from sentence_transformers import CrossEncoder, SentenceTransformer

torch.set_num_threads(int(sys.argv[1]) if len(sys.argv) > 1 else 4)

DOC = ("Scraping from Integrum has its nuances depending on what and how much you plan to scrape. "
       "Мобілізаційний закон обговорювали у Верховній Раді, а земельна реформа залишається спірною. "
       "Мы обсудили, как собирать телеграм-каналы и хранить их в базе данных для дальнейшего анализа. ") * 2
docs = [DOC[i % 50:] for i in range(256)]
query = "draft law on mobilisation"


def pct(xs, p):
    xs = sorted(xs)
    return xs[min(len(xs) - 1, int(round(p / 100 * (len(xs) - 1))))]


for name in ["BAAI/bge-m3", "intfloat/multilingual-e5-small"]:
    t0 = time.time()
    m = SentenceTransformer(name, device="cpu")
    m.max_seq_length = 512
    load = time.time() - t0
    m.encode([query])
    lat = []
    for _ in range(20):
        t = time.perf_counter()
        m.encode([query], normalize_embeddings=True)
        lat.append((time.perf_counter() - t) * 1000)
    t = time.perf_counter()
    m.encode(docs, batch_size=32, normalize_embeddings=True)
    thr = len(docs) / (time.perf_counter() - t)
    print("EMBED %s load=%.1fs query_p50=%.0fms p95=%.0fms throughput=%.1f blips/s dim=%d" % (
        name, load, statistics.median(lat), pct(lat, 95), thr, m.get_sentence_embedding_dimension()), flush=True)
    del m

pairs = [(query, d) for d in docs[:30]]
for name in ["cross-encoder/mmarco-mMiniLMv2-L12-H384-v1", "BAAI/bge-reranker-v2-m3"]:
    t0 = time.time()
    ce = CrossEncoder(name, device="cpu", max_length=256)
    load = time.time() - t0
    ce.predict(pairs[:2])
    lat = []
    for _ in range(10):
        t = time.perf_counter()
        ce.predict(pairs, batch_size=30)
        lat.append((time.perf_counter() - t) * 1000)
    print("RERANK %s load=%.1fs 30pairs_p50=%.0fms p95=%.0fms" % (name, load, statistics.median(lat), pct(lat, 95)), flush=True)
    del ce
