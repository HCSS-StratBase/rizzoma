"""Embedding and re-ranking service for Rizzoma search (CPU, loopback only).

  POST /embed   {"texts": ["..."]}                  -> {"vectors": [[...1024 floats...]], "ms": 12.3}
  POST /rerank  {"query": "...", "docs": ["..."]}   -> {"scores": [0.12, ...], "ms": 410.0}
  GET  /health                                       -> {"ok": true, "embed_model": ..., "rerank_model": ..., ...}

Models (chosen by measurement on the VPS CPU, 29 Nov 2026, 4 threads):
  BAAI/bge-m3 dense, 1024 dims: query 120 ms p50; about 3.3 long passages per second for the backlog.
  cross-encoder/mmarco-mMiniLMv2-L12-H384-v1: 12 pairs at 192 tokens 453 ms p50 / 524 ms p95.
  (bge-reranker-v2-m3 took 9.5 s for 30 pairs and was rejected.)
The indexer cuts long blips into passages that fit the embedding window (nothing is dropped); the server only
rejects requests that are larger than that contract (HTTP 413) instead of shortening them silently.
Each model is guarded by a lock. Listens on 127.0.0.1 only; request text is never logged.
"""
import json
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import torch
from sentence_transformers import CrossEncoder, SentenceTransformer

THREADS = int(os.environ.get("SEARCH_ML_THREADS", "4"))
PORT = int(os.environ.get("SEARCH_ML_PORT", "8791"))
EMBED_MODEL = os.environ.get("SEARCH_EMBED_MODEL", "BAAI/bge-m3")
RERANK_MODEL = os.environ.get("SEARCH_RERANK_MODEL", "cross-encoder/mmarco-mMiniLMv2-L12-H384-v1")
EMBED_MAX_TOKENS = int(os.environ.get("SEARCH_EMBED_MAX_TOKENS", "512"))
RERANK_MAX_TOKENS = int(os.environ.get("SEARCH_RERANK_MAX_TOKENS", "192"))
DEVICE = os.environ.get("SEARCH_ML_DEVICE", "cpu")  # "cuda" only for a one-off backlog run on a GPU machine
MAX_TEXTS = 64
MAX_REQUEST_BYTES = 4 * 1024 * 1024

torch.set_num_threads(THREADS)
started = time.time()
embedder = SentenceTransformer(EMBED_MODEL, device=DEVICE)
embedder.max_seq_length = EMBED_MAX_TOKENS
reranker = CrossEncoder(RERANK_MODEL, device=DEVICE, max_length=RERANK_MAX_TOKENS)
tokenizer = embedder.tokenizer
embed_lock = threading.Lock()
rerank_lock = threading.Lock()
DIM = embedder.get_sentence_embedding_dimension()
stats = {"embed_calls": 0, "rerank_calls": 0, "errors": 0, "rejected": 0}
load_seconds = round(time.time() - started, 1)


class TooLarge(Exception):
    pass


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):  # quiet: no request text in logs
        return

    def _send(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/health":
            self._send(200, {"ok": True, "embed_model": EMBED_MODEL, "dim": DIM, "rerank_model": RERANK_MODEL,
                             "embed_max_tokens": EMBED_MAX_TOKENS, "rerank_max_tokens": RERANK_MAX_TOKENS,
                             "threads": THREADS, "load_seconds": load_seconds,
                             "uptime_s": round(time.time() - started), **stats})
        elif self.path == "/tokens-limit":
            self._send(200, {"embed_max_tokens": EMBED_MAX_TOKENS})
        else:
            self._send(404, {"error": "not_found"})

    def do_POST(self):
        try:
            n = int(self.headers.get("Content-Length") or 0)
            if n > MAX_REQUEST_BYTES:
                raise TooLarge()
            req = json.loads(self.rfile.read(n) or b"{}")
            t0 = time.perf_counter()
            if self.path == "/embed":
                texts = [str(t) for t in (req.get("texts") or [])]
                if len(texts) > MAX_TEXTS:
                    raise TooLarge()
                with embed_lock:
                    vec = embedder.encode(texts, batch_size=16, normalize_embeddings=True, convert_to_numpy=True)
                stats["embed_calls"] += 1
                self._send(200, {"vectors": vec.tolist(), "ms": round((time.perf_counter() - t0) * 1000, 1)})
            elif self.path == "/count-tokens":
                texts = [str(t) for t in (req.get("texts") or [])]
                if len(texts) > MAX_TEXTS:
                    raise TooLarge()
                counts = [len(x) for x in tokenizer(texts, add_special_tokens=True, truncation=False)["input_ids"]]
                self._send(200, {"counts": counts})
            elif self.path == "/rerank":
                q = str(req.get("query") or "")
                docs = [str(d) for d in (req.get("docs") or [])]
                if len(docs) > MAX_TEXTS:
                    raise TooLarge()
                if not docs:
                    self._send(200, {"scores": [], "ms": 0})
                    return
                with rerank_lock:
                    scores = reranker.predict([(q, d) for d in docs], batch_size=len(docs))
                stats["rerank_calls"] += 1
                self._send(200, {"scores": [float(s) for s in scores], "ms": round((time.perf_counter() - t0) * 1000, 1)})
            else:
                self._send(404, {"error": "not_found"})
        except TooLarge:
            stats["rejected"] += 1
            self._send(413, {"error": "request_too_large", "max_texts": MAX_TEXTS, "max_bytes": MAX_REQUEST_BYTES})
        except Exception as e:  # noqa: BLE001 - report the class, never the request text
            stats["errors"] += 1
            self._send(500, {"error": type(e).__name__})


if __name__ == "__main__":
    srv = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print("search-ml ready on 127.0.0.1:%d (%s, %s, load %.1fs)" % (PORT, EMBED_MODEL, RERANK_MODEL, load_seconds), flush=True)
    srv.serve_forever()
