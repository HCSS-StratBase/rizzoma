#!/usr/bin/env python3
"""Give a TEST account the read marks of a real account on some topics, so Next can be walked over a real, scattered unread
pattern without touching the real account's records. Runs on the VPS (needs the production CouchDB settings).

  real_pattern_reads.py copy   TESTER_EMAIL REAL_USER_ID WAVE_ID...   tester becomes an editor of each topic, its own read marks
                                                                       are replaced by copies of REAL_USER_ID's (marked tmpPerf)
  real_pattern_reads.py remove TESTER_EMAIL WAVE_ID...                 removes the copies and the participant rows made by copy
  real_pattern_reads.py unread-topics REAL_USER_ID [N]                  the N topics where REAL_USER_ID has most unread blips

The real account's own documents are only read, never written.
"""
import json, re, sys, time, urllib.parse, urllib.request, base64

env = {}
for f in ("/etc/rizzoma/production.env", "/etc/rizzoma/green.env"):
    for line in open(f):
        line = line.strip()
        if "=" in line and not line.startswith("#"):
            k, v = line.split("=", 1)
            env[k] = v.strip().strip('"').strip("'")
url = env.get("COUCHDB_URL", "http://127.0.0.1:5984").rstrip("/")
db = env.get("COUCHDB_DB", "project_rizzoma")
m = re.match(r"(https?://)(?:([^:@]+):([^@]+)@)?(.*)", url)
base = m.group(1) + m.group(4)
hdr = {"Content-Type": "application/json"}
if m.group(2):
    hdr["Authorization"] = "Basic " + base64.b64encode(f"{m.group(2)}:{m.group(3)}".encode()).decode()
elif env.get("COUCHDB_USER"):
    hdr["Authorization"] = "Basic " + base64.b64encode(f"{env['COUCHDB_USER']}:{env['COUCHDB_PASSWORD']}".encode()).decode()


def req(method, path, body=None):
    r = urllib.request.Request(f"{base}/{db}/{path}", None if body is None else json.dumps(body).encode(), hdr, method=method)
    try:
        return json.load(urllib.request.urlopen(r, timeout=300))
    except urllib.error.HTTPError as e:
        return {"error": e.code}


def find(sel, fields=None, limit=50000):
    b = {"selector": sel, "limit": limit}
    if fields:
        b["fields"] = fields
    return req("POST", "_find", b)["docs"]


def user_id(email):
    u = find({"type": "user", "email": email}, ["_id"])
    assert len(u) == 1, "tester not found or ambiguous"
    return u[0]["_id"]


def quote(s):
    return urllib.parse.quote(s, safe="")


cmd = sys.argv[1]
if cmd == "copy":
    email, real, waves = sys.argv[2], sys.argv[3], sys.argv[4:]
    uid = user_id(email)
    now = int(time.time() * 1000)
    for w in waves:
        pid = f"participant:wave:{w}:user:{uid}"
        if "error" in req("GET", quote(pid)):
            req("PUT", quote(pid), {"type": "participant", "waveId": w, "userId": uid, "email": email, "role": "editor", "invitedAt": now, "acceptedAt": now, "status": "accepted", "tmpPerf": True})
        old = find({"type": "read", "userId": uid, "waveId": w}, ["_id", "_rev"])
        if old:
            req("POST", "_bulk_docs", {"docs": [{"_id": d["_id"], "_rev": d["_rev"], "_deleted": True} for d in old]})
        src = find({"type": "read", "userId": real, "waveId": w})
        docs = []
        for d in src:
            nd = {k: v for k, v in d.items() if k not in ("_id", "_rev")}
            nd["userId"] = uid
            nd["tmpPerf"] = True
            docs.append({"_id": f"read:user:{uid}:wave:{w}:blip:{d.get('blipId')}", **nd})
        for i in range(0, len(docs), 2000):
            req("POST", "_bulk_docs", {"docs": docs[i:i + 2000]})
        print(w[:8], "read marks copied:", len(docs))
elif cmd == "remove":
    email, waves = sys.argv[2], sys.argv[3:]
    uid = user_id(email)
    for w in waves:
        reads = find({"type": "read", "userId": uid, "waveId": w, "tmpPerf": True}, ["_id", "_rev"])
        if reads:
            req("POST", "_bulk_docs", {"docs": [{"_id": d["_id"], "_rev": d["_rev"], "_deleted": True} for d in reads]})
        pid = f"participant:wave:{w}:user:{uid}"
        ex = req("GET", quote(pid))
        if "error" not in ex and ex.get("tmpPerf"):
            req("DELETE", f"{quote(pid)}?rev={ex['_rev']}")
        print(w[:8], "removed read copies:", len(reads))
elif cmd == "unread-topics":
    real = sys.argv[2]
    n = int(sys.argv[3]) if len(sys.argv) > 3 else 5
    topics = find({"type": "topic", "importedFrom": {"$exists": True}}, ["_id", "title"], limit=5000)
    rows = []
    for t in topics:
        w = t["_id"]
        reads = {r["blipId"]: r.get("readAt", 0) for r in find({"type": "read", "userId": real, "waveId": w}, ["blipId", "readAt"])}
        blips = find({"type": "blip", "waveId": w}, ["_id", "createdAt", "updatedAt", "contentTimestamp"])
        n_unread = 0
        for b in blips:
            ca = b.get("createdAt") or b.get("contentTimestamp") or 0
            if (b.get("updatedAt") or ca) > reads.get(b["_id"], 0):
                n_unread += 1
        if n_unread:
            rows.append((n_unread, len(blips), w, (t.get("title") or "")[:50]))
    rows.sort(reverse=True)
    for r in rows[:n]:
        print(f"{r[2]} unread={r[0]} of {r[1]} {r[3]}")
else:
    print(__doc__)
