"""Re-ranker latency on the VPS CPU for interactive settings.

Usage: python bench_rerank.py
Measures cross-encoder/mmarco-mMiniLMv2-L12-H384-v1 for (pairs, max_length, threads) combinations, p50/p95 over
10 runs, after one warm-up.
"""
import statistics
import time

import torch
from sentence_transformers import CrossEncoder

DOC = ("Scraping from Integrum has its nuances depending on what and how much you plan to scrape. "
       "Мобілізаційний закон обговорювали у Верховній Раді, а земельна реформа залишається спірною. "
       "Мы обсудили, как собирать телеграм-каналы и хранить их в базе данных для дальнейшего анализа. ") * 2
q = "draft law on mobilisation"
for threads in (4, 6):
    torch.set_num_threads(threads)
    for maxlen in (128, 192):
        ce = CrossEncoder("cross-encoder/mmarco-mMiniLMv2-L12-H384-v1", device="cpu", max_length=maxlen)
        for n in (12, 20):
            pairs = [(q, DOC[i:]) for i in range(n)]
            ce.predict(pairs)
            lat = []
            for _ in range(10):
                t = time.perf_counter()
                ce.predict(pairs, batch_size=n)
                lat.append((time.perf_counter() - t) * 1000)
            lat.sort()
            print("threads=%d maxlen=%d pairs=%d p50=%.0fms p95=%.0fms" % (threads, maxlen, n, statistics.median(lat), lat[-1]), flush=True)
