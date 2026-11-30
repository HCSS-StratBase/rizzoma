"""Rizzoma search indexer: CouchDB -> OpenSearch, one search document per blip (and per topic root).

Runs unattended as rizzoma-search-indexer.service. It answers the house orchestrator questions itself:
  alive?    state.json carries updated_at (heartbeat) on every loop, at most every 60 s;
  good?     every VALIDATE_EVERY seconds it compares the live CouchDB ids with the index ids, repairs
            the difference (missing -> indexed, extra -> deleted) and records the outcome in state.json;
  and if not?  errors back off exponentially (5 s .. 300 s), consecutive errors are counted with their class,
            and the separate watchdog (watchdog.py, a systemd timer) restarts a stale indexer, at most 3 times
            an hour, then marks the state 'attention'.

Resumable: the CouchDB change sequence is checkpointed in state.json after every batch.
Secrets are masked (masking.py, the same patterns as the server) before text reaches the index or the
embedding model. Long blips are cut into passages that fit the embedding window; every passage is embedded,
so nothing is dropped from meaning-based search. When the embedding service is down the blip is still indexed
for keyword search and marked embed_pending; a sweep embeds it later.
"""
import html
import json
import os
import re
import sys
import time
import traceback
import urllib.error
import urllib.request
from html.parser import HTMLParser

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from couch import Couch  # noqa: E402
from masking import mask_secrets  # noqa: E402

OS_URL = os.environ.get("SEARCH_OS_URL", "http://127.0.0.1:9201").rstrip("/")
ML_URL = os.environ.get("SEARCH_ML_URL", "http://127.0.0.1:8791").rstrip("/")
STATE_DIR = os.environ.get("SEARCH_STATE_DIR", "/var/lib/rizzoma-search")
STATE = os.path.join(STATE_DIR, "state.json")
INDEX = os.environ.get("SEARCH_INDEX", "rizzoma_blips_v1")
ALIAS = os.environ.get("SEARCH_ALIAS", "rizzoma_blips")
VALIDATE_EVERY = int(os.environ.get("SEARCH_VALIDATE_EVERY", "600"))
# per pass, validation repairs this many missing documents; the others stay for the change feed and the next pass
# (nothing is dropped), so a bulk import never turns one validation into an hour without following changes
VALIDATE_BATCH = int(os.environ.get("SEARCH_VALIDATE_BATCH", "500"))
PASSAGE_TOKENS = int(os.environ.get("SEARCH_PASSAGE_TOKENS", "480"))
DIM = 1024

LANG_FIELD = {
    "type": "text", "analyzer": "standard",
    "fields": {
        "en": {"type": "text", "analyzer": "english"},
        "ru": {"type": "text", "analyzer": "russian"},
        "uk": {"type": "text", "analyzer": "ukrainian"},
    },
}
MAPPING = {
    "settings": {"index": {"number_of_shards": 1, "number_of_replicas": 0, "knn": True}},
    "mappings": {"properties": {
        "doc_kind": {"type": "keyword"},
        "topic_id": {"type": "keyword"},
        "blip_id": {"type": "keyword"},
        "parent_id": {"type": "keyword"},
        "text": LANG_FIELD,
        "topic_title": LANG_FIELD,
        "path": LANG_FIELD,
        "author": {"type": "text", "fields": {"kw": {"type": "keyword"}}},
        "author_id": {"type": "keyword"},
        "created_at": {"type": "date", "format": "epoch_millis"},
        "updated_at": {"type": "date", "format": "epoch_millis"},
        "tags": {"type": "keyword"},
        "mentioned_ids": {"type": "keyword"},
        "has_link": {"type": "boolean"},
        "has_image": {"type": "boolean"},
        "has_task": {"type": "boolean"},
        "has_mention": {"type": "boolean"},
        "embed_pending": {"type": "boolean"},
        "text_chars": {"type": "integer"},
        "passages": {"type": "nested", "properties": {
            "n": {"type": "integer"},
            "vec": {"type": "knn_vector", "dimension": DIM,
                    "method": {"name": "hnsw", "space_type": "cosinesimil", "engine": "lucene"}},
        }},
    }},
}

BLOCK = {"p", "div", "li", "h1", "h2", "h3", "h4", "blockquote", "br", "tr", "pre"}


class Extract(HTMLParser):
    """Visible text plus the facts search filters on (links, images, tasks, mentions, tags)."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.out = []
        self.links = self.images = self.tasks = 0
        self.mentions, self.tags = set(), set()
        self.first_line = None

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag in BLOCK:
            self.out.append("\n")
        if tag == "a" and a.get("href"):
            self.links += 1
        if tag == "img":
            self.images += 1
        if tag == "span":
            if a.get("data-type") == "mention" or "mention" in (a.get("class") or "").split():
                if a.get("data-id"):
                    self.mentions.add(a["data-id"])
            if a.get("data-tag"):
                self.tags.add(a["data-tag"].lstrip("#").lower())
            if "data-task-widget" in a:
                self.tasks += 1

    def handle_endtag(self, tag):
        if tag in BLOCK:
            self.out.append("\n")

    def handle_data(self, data):
        self.out.append(data)

    def text(self):
        t = re.sub(r"[ \t ]+", " ", "".join(self.out))
        return re.sub(r"\s*\n\s*", "\n", t).strip()


def extract(html_text):
    p = Extract()
    p.feed(html_text or "")
    p.close()
    return p


def first_line(text):
    for line in (text or "").split("\n"):
        line = line.strip()
        if line:
            return line[:120] + ("…" if len(line) > 120 else "")
    return ""


# ------------------------------------------------------------------------------------------------ http
def http(method, url, body=None, timeout=60, ndjson=False):
    data = None
    if body is not None:
        data = body.encode("utf-8") if isinstance(body, str) else json.dumps(body).encode("utf-8")
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("Content-Type", "application/x-ndjson" if ndjson else "application/json")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read()
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return {"_status": 404}
        raise


def os_(method, path, body=None, timeout=60, ndjson=False):
    return http(method, OS_URL + path, body, timeout, ndjson)


# ------------------------------------------------------------------------------------------------ state
def load_state():
    try:
        with open(STATE, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {"last_seq": "0", "records_processed": 0, "indexed": 0, "deleted": 0, "errors": 0}


def save_state(st):
    st["updated_at"] = time.time()
    st["updated_at_iso"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    tmp = STATE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(st, f, indent=1, sort_keys=True)
    os.replace(tmp, STATE)


# ------------------------------------------------------------------------------------------------ index
def ensure_index():
    if os_("GET", "/" + INDEX).get("_status") == 404:
        os_("PUT", "/" + INDEX, MAPPING)
    aliases = os_("GET", "/_alias/" + ALIAS)
    if aliases.get("_status") == 404 or INDEX not in aliases:
        os_("POST", "/_aliases", {"actions": [{"add": {"index": INDEX, "alias": ALIAS}}]})


class Docs:
    """Small read-through cache of CouchDB documents used for titles and parent paths."""

    def __init__(self, couch):
        self.c = couch
        self.cache = {}

    def get(self, doc_id):
        if doc_id in self.cache:
            return self.cache[doc_id]
        try:
            d = self.c.get(doc_id)
        except urllib.error.HTTPError as e:
            if e.code != 404:
                raise
            d = None
        if len(self.cache) > 20000:
            self.cache.clear()
        self.cache[doc_id] = d
        return d

    def forget(self, doc_id):
        self.cache.pop(doc_id, None)


def topic_is_live(t):
    return bool(t) and t.get("type") == "topic" and not t.get("deleted")


def passages_for(title, path, text):
    """Cut the text into passages that fit the embedding window. Every word lands in exactly one passage."""
    head = title + (" / " + path if path else "")
    words = text.split()
    if not words:
        return [head]
    out, cur = [], []
    # about 1 token per 0.6 word for Cyrillic, 1.3 for English: start with 220 words and check exactly below
    step = 220
    for w in words:
        cur.append(w)
        if len(cur) >= step:
            out.append(head + "\n" + " ".join(cur))
            cur = []
    if cur:
        out.append(head + "\n" + " ".join(cur))
    # exact check with the model's own tokenizer; split any passage that is still too long
    try:
        counts = http("POST", ML_URL + "/count-tokens", {"texts": out}, timeout=60)["counts"]
    except Exception:  # noqa: BLE001 - token count is a refinement; the embed step will retry the doc later
        return out
    final = []
    for p, n in zip(out, counts):
        if n <= PASSAGE_TOKENS + 32:
            final.append(p)
            continue
        body = p.split("\n", 1)[1].split()
        k = max(1, int(len(body) * PASSAGE_TOKENS / n))
        for i in range(0, len(body), k):
            final.append(head + "\n" + " ".join(body[i:i + k]))
    return final


def embed(passages):
    vecs = []
    for i in range(0, len(passages), 32):
        vecs += http("POST", ML_URL + "/embed", {"texts": passages[i:i + 32]}, timeout=300)["vectors"]
    return vecs


def build_doc(d, docs):
    """Search document for a blip or topic root, or None when it should not be in the index."""
    if d.get("type") == "blip":
        if d.get("deleted"):
            return None
        topic = docs.get(d.get("waveId") or "")
        if not topic_is_live(topic):
            return None
        ex = extract(d.get("content"))
        text = ex.text()
        chain, seen, pid = [], set(), d.get("parentId")
        while pid and pid not in seen and len(chain) < 20:
            seen.add(pid)
            parent = docs.get(pid)
            if not parent or parent.get("type") != "blip":
                break
            chain.append(first_line(extract(parent.get("content")).text()))
            pid = parent.get("parentId")
        path = " / ".join(x for x in reversed(chain) if x)
        title = topic.get("title") or ""
        return {
            "_id": d["_id"], "doc_kind": "blip", "topic_id": d.get("waveId"), "blip_id": d["_id"],
            "parent_id": d.get("parentId"), "text": mask_secrets(text), "topic_title": mask_secrets(title),
            "path": mask_secrets(path), "author": d.get("authorName") or "", "author_id": d.get("authorId") or "",
            "created_at": int(d.get("createdAt") or 0), "updated_at": int(d.get("updatedAt") or d.get("createdAt") or 0),
            "tags": sorted(ex.tags), "mentioned_ids": sorted(ex.mentions), "has_link": ex.links > 0,
            "has_image": ex.images > 0, "has_task": ex.tasks > 0, "has_mention": bool(ex.mentions),
            "text_chars": len(text),
        }
    if d.get("type") == "topic":
        if d.get("deleted"):
            return None
        content = re.sub(r"<h1[^>]*>.*?</h1>", "", d.get("content") or "", flags=re.I | re.S)
        ex = extract(content)
        root_text = ex.text()
        title = d.get("title") or ""
        author = docs.get(d.get("authorId")) if d.get("authorId") else None
        return {
            "_id": d["_id"], "doc_kind": "topic_root", "topic_id": d["_id"], "blip_id": d["_id"], "parent_id": None,
            "text": mask_secrets(root_text), "topic_title": mask_secrets(title), "path": "",
            "author": (author or {}).get("name") or "", "author_id": d.get("authorId") or "",
            "created_at": int(d.get("createdAt") or 0), "updated_at": int(d.get("updatedAt") or d.get("createdAt") or 0),
            "tags": sorted(ex.tags), "mentioned_ids": sorted(ex.mentions), "has_link": ex.links > 0,
            "has_image": ex.images > 0, "has_task": ex.tasks > 0, "has_mention": bool(ex.mentions),
            "text_chars": len(root_text),
        }
    return None


def index_docs(search_docs, st):
    """Embed and bulk-index. Returns number indexed. The passages of all documents are embedded together in calls
    of 32, so a batch of changes costs a few embedding calls instead of one call per blip (bulk imports)."""
    if not search_docs:
        return 0
    prepared, all_passages = [], []
    for sd in search_docs:
        doc = dict(sd)
        doc_id = doc.pop("_id")
        try:
            ps = passages_for(doc["topic_title"], doc["path"], doc["text"])
        except Exception as e:  # noqa: BLE001 - keyword search must not wait for the embedding service
            ps = None
            st["last_embed_error"] = type(e).__name__
        start = len(all_passages)
        if ps is not None:
            all_passages.extend(ps)
        prepared.append((doc_id, doc, ps, start))
    vecs = None
    if all_passages:
        try:
            vecs = embed(all_passages)
        except Exception as e:  # noqa: BLE001 - keyword search must not wait for the embedding service
            st["last_embed_error"] = type(e).__name__
    lines = []
    for doc_id, doc, ps, start in prepared:
        if ps is not None and (vecs is not None or not ps):
            doc["passages"] = [{"n": i, "vec": v} for i, v in enumerate((vecs or [])[start:start + len(ps)])]
            doc["embed_pending"] = False
        else:
            doc["passages"] = []
            doc["embed_pending"] = True
        lines.append(json.dumps({"index": {"_index": INDEX, "_id": doc_id}}))
        lines.append(json.dumps(doc, ensure_ascii=False))
    res = os_("POST", "/_bulk", "\n".join(lines) + "\n", timeout=300, ndjson=True)
    if res.get("errors"):
        bad = [i["index"].get("error", {}).get("type") for i in res.get("items", []) if i["index"].get("error")]
        raise RuntimeError("bulk_errors:%s" % ",".join(sorted(set(bad))))
    return len(search_docs)


def delete_ids(ids):
    if not ids:
        return 0
    lines = [json.dumps({"delete": {"_index": INDEX, "_id": i}}) for i in ids]
    os_("POST", "/_bulk", "\n".join(lines) + "\n", timeout=120, ndjson=True)
    return len(ids)


def delete_topic(topic_id):
    os_("POST", "/%s/_delete_by_query?conflicts=proceed" % INDEX, {"query": {"term": {"topic_id": topic_id}}}, timeout=120)


def reindex_topic_blips(couch, docs, topic_id, st):
    blips = couch.find({"type": "blip", "waveId": topic_id})
    sds = [x for x in (build_doc(b, docs) for b in blips) if x]
    n = 0
    for i in range(0, len(sds), 50):
        n += index_docs(sds[i:i + 50], st)
        save_state(st)  # heartbeat
    return n


# ------------------------------------------------------------------------------------------------ validation
def index_ids():
    ids, after = set(), None
    while True:
        body = {"size": 5000, "_source": False, "sort": [{"blip_id": "asc"}], "query": {"match_all": {}}}
        if after:
            body["search_after"] = after
        hits = os_("POST", "/%s/_search" % ALIAS, body)["hits"]["hits"]
        if not hits:
            return ids
        ids.update(h["_id"] for h in hits)
        after = hits[-1]["sort"]


def validate(couch, docs, st):
    def beat():
        st["progress_at"] = time.time()
        save_state(st)  # heartbeat: the scan of a large database must never look like a dead indexer
    # only the fields needed to decide what should be indexed; full documents are read for the missing ones alone
    topics = {t["_id"]: t for t in couch.find({"type": "topic"}, fields=["_id", "type", "deleted"])}
    beat()
    blips = couch.find({"type": "blip"}, fields=["_id", "waveId", "deleted"])
    beat()
    want = set()
    for t in topics.values():
        if topic_is_live(t):
            want.add(t["_id"])
    for bl in blips:
        if not bl.get("deleted") and topic_is_live(topics.get(bl.get("waveId"))):
            want.add(bl["_id"])
    have = index_ids()
    beat()
    missing_ids = [i for i in want if i not in have]
    extra = [i for i in have if i not in want]
    repaired, handled, chunk = 0, 0, []
    st["validation_backlog"] = len(missing_ids)
    for mid in missing_ids:
        if handled >= VALIDATE_BATCH:
            break
        handled += 1
        d = docs.get(mid)
        built = build_doc(d, docs) if d else None
        if built:
            chunk.append(built)
        if len(chunk) >= 50:
            repaired += index_docs(chunk, st)
            chunk = []
            st["validation_backlog"] = len(missing_ids) - handled
            beat()
    if chunk:
        repaired += index_docs(chunk, st)
    st["validation_backlog"] = len(missing_ids) - handled
    beat()
    removed = delete_ids(extra)
    # documents whose embedding failed earlier
    pend = os_("POST", "/%s/_search" % ALIAS, {"size": 200, "_source": False, "query": {"term": {"embed_pending": True}}})["hits"]["hits"]
    re_embedded = 0
    if pend:
        redo = [build_doc(docs.get(h["_id"]) or {}, docs) for h in pend]
        re_embedded = index_docs([x for x in redo if x], st)
    os_("POST", "/%s/_refresh" % ALIAS)
    count = os_("GET", "/%s/_count" % ALIAS)["count"]
    pending_now = os_("POST", "/%s/_count" % ALIAS, {"query": {"term": {"embed_pending": True}}})["count"]
    v = {"at": time.time(), "couch_live": len(want), "index_docs_before": len(have), "missing_repaired": repaired,
         "missing_left": len(missing_ids) - handled,
         "extra_removed": removed, "re_embedded": re_embedded, "index_docs_after": count,
         "embed_pending": pending_now, "ok": count == len(want)}
    st["validation"] = v
    return v


def sweep_pending(docs, st, limit=32):
    """Embed documents that were indexed while the embedding service was down (bounded per loop)."""
    try:
        http("GET", ML_URL + "/health", timeout=3)
    except Exception:  # noqa: BLE001 - service still down or loading; try again next loop
        return 0
    pend = os_("POST", "/%s/_search" % ALIAS, {"size": limit, "_source": False,
                                                 "query": {"term": {"embed_pending": True}}})["hits"]["hits"]
    if not pend:
        st["embed_pending"] = 0
        return 0
    redo = [build_doc(docs.get(h["_id"]) or {}, docs) for h in pend]
    gone = [h["_id"] for h, r in zip(pend, redo) if r is None]
    delete_ids(gone)
    n = index_docs([x for x in redo if x], st)
    os_("POST", "/%s/_refresh" % ALIAS)
    st["embed_pending"] = os_("POST", "/%s/_count" % ALIAS, {"query": {"term": {"embed_pending": True}}})["count"]
    st["progress_at"] = time.time()
    return n


# ------------------------------------------------------------------------------------------------ main loop
def handle_change(ch, couch, docs, st, pending=None):
    """pending: when given, blip documents are collected there and indexed by the caller in one batch."""
    doc_id = ch["id"]
    if doc_id.startswith("_design/"):
        return
    docs.forget(doc_id)
    if ch.get("deleted"):
        delete_ids([doc_id])
        delete_topic(doc_id)  # no-op unless it was a topic
        st["deleted"] = st.get("deleted", 0) + 1
        return
    d = ch.get("doc") or {}
    typ = d.get("type")
    if typ in ("topic_tombstone",):
        delete_topic(doc_id)
        st["deleted"] = st.get("deleted", 0) + 1
        return
    if typ == "topic":
        prev = os_("GET", "/%s/_doc/%s" % (INDEX, urllib.request.quote(doc_id, safe="")))
        prev_title = ((prev or {}).get("_source") or {}).get("topic_title")
        docs.cache[doc_id] = d
        sd = build_doc(d, docs)
        if sd is None:
            delete_topic(doc_id)
            st["deleted"] = st.get("deleted", 0) + 1
            return
        st["indexed"] = st.get("indexed", 0) + index_docs([sd], st)
        if prev.get("_status") == 404 or prev_title != sd["topic_title"]:
            st["indexed"] = st.get("indexed", 0) + reindex_topic_blips(couch, docs, doc_id, st)
        return
    if typ == "blip":
        sd = build_doc(d, docs)
        if sd is None:
            delete_ids([doc_id])
            st["deleted"] = st.get("deleted", 0) + 1
        elif pending is not None:
            pending.append(sd)
        else:
            st["indexed"] = st.get("indexed", 0) + index_docs([sd], st)


def main():
    os.makedirs(STATE_DIR, exist_ok=True)
    couch = Couch()
    docs = Docs(couch)
    st = load_state()
    st["status"] = "starting"
    st["pid"] = os.getpid()
    save_state(st)
    backoff = 5
    # a restart does not force a new validation when the last one is recent (a restart loop must not re-scan)
    last_validate = float((st.get("validation") or {}).get("at") or 0)
    if str(st.get("last_seq") or "0") == "0":
        # First run: the validation pass indexes everything that exists now, so follow changes from the
        # current head instead of replaying the whole history a second time.
        st["last_seq"] = couch.info().get("update_seq", "0")
        save_state(st)
    while True:
        try:
            ensure_index()
            if time.time() - last_validate > VALIDATE_EVERY or not st.get("validation"):
                st["status"] = "validating"
                save_state(st)
                validate(couch, docs, st)
                last_validate = time.time()
            if st.get("embed_pending", 1):
                st["status"] = "embedding_backlog"
                sweep_pending(docs, st)
            st["status"] = "following"
            save_state(st)
            res = couch.request(
                "GET",
                couch.db_path("/_changes?feed=longpoll&include_docs=true&timeout=%d&limit=200&since=%s"
                              % (1000 if st.get("embed_pending") else 50000,
                                 urllib.request.quote(str(st.get("last_seq") or "0"), safe=""))),
                timeout=70,
            )
            pending = []
            for k, ch in enumerate(res.get("results", [])):
                if ch.get("deleted") or ((ch.get("doc") or {}).get("type") == "topic"):
                    # a topic change or a deletion may touch documents collected so far: index those first
                    st["indexed"] = st.get("indexed", 0) + index_docs(pending, st)
                    pending = []
                handle_change(ch, couch, docs, st, pending)
                if len(pending) >= 50:
                    st["indexed"] = st.get("indexed", 0) + index_docs(pending, st)
                    pending = []
                st["records_processed"] = st.get("records_processed", 0) + 1
                if k % 20 == 19:
                    st["progress_at"] = time.time()
                    save_state(st)  # heartbeat inside a large batch (last_seq is only advanced after the batch)
            st["indexed"] = st.get("indexed", 0) + index_docs(pending, st)
            if res.get("results"):
                os_("POST", "/%s/_refresh" % ALIAS)
                st["progress_at"] = time.time()
            st["last_seq"] = res.get("last_seq", st.get("last_seq"))
            # how far behind CouchDB the index is, in changes (sequence numbers are "<n>-<hash>")
            try:
                head = int(str(couch.info().get("update_seq", "0")).split("-")[0])
                st["pending_changes"] = max(0, head - int(str(st["last_seq"]).split("-")[0]))
            except (ValueError, KeyError):
                st["pending_changes"] = None
            st["consecutive_errors"] = 0
            st.pop("last_error_class", None)
            save_state(st)
            backoff = 5
        except Exception as e:  # noqa: BLE001 - record, back off, keep running; the watchdog watches the count
            st["errors"] = st.get("errors", 0) + 1
            st["consecutive_errors"] = st.get("consecutive_errors", 0) + 1
            st["last_error_class"] = type(e).__name__
            st["last_error_where"] = traceback.extract_tb(e.__traceback__)[-1].name if e.__traceback__ else ""
            st["status"] = "backing_off"
            save_state(st)
            time.sleep(backoff)
            backoff = min(300, backoff * 2)


if __name__ == "__main__":
    main()
