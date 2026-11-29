"""List where secrets sit in Rizzoma content, WITHOUT their values, so SDS can decide what to rotate.

Usage:
  python3 secrets_inventory.py couch   <out.tsv>          # modernized app: CouchDB blips and topics
                                                           # (reads COUCHDB_URL and COUCHDB_DB from the environment)
  python3 secrets_inventory.py backups <json_dir> <out.tsv> # original Rizzoma: the JSON backups

Columns: source, topic_id, topic_title, blip_id, author, date, kind, system_hint.
system_hint is the scheme, user, host and database for a URL credential, else the label before the value.
The secret itself is never written, printed or logged.
"""
import html
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from masking import find_secrets  # noqa: E402
from couch import Couch  # noqa: E402

TAG = re.compile(r"<[^>]+>")


def plain(h):
    return html.unescape(TAG.sub(" ", h or ""))


def rows_couch():
    c = Couch()
    titles = {}
    docs = c.find({"type": "topic"}) + c.find({"type": "blip"})
    for d in docs:
        if d.get("type") == "topic":
            titles[d["_id"]] = d.get("title") or ""
    for d in docs:
        if d.get("deleted"):
            continue
        tid = d["_id"] if d.get("type") == "topic" else d.get("waveId", "")
        text = plain(d.get("content"))
        if d.get("type") == "topic":
            text = (d.get("title") or "") + "\n" + text
        for kind, hint in find_secrets(text):
            yield ("app", tid, titles.get(tid, ""), d["_id"] if d.get("type") == "blip" else "(topic root)",
                   d.get("authorName") or d.get("authorId") or "", str(d.get("updatedAt") or ""), kind, hint)


def walk(nodes, out):
    for n in nodes or []:
        if n.get("type") == "reply":
            buf = []
            collect(n.get("nodes"), buf)
            out.append((n, "".join(buf)))
        walk(n.get("nodes"), out)


def collect(nodes, buf):
    for n in nodes or []:
        if n.get("type") == "thread":
            continue
        if "value" in n and isinstance(n.get("value"), str):
            buf.append(n["value"])
        if n.get("url"):
            buf.append(" " + n["url"] + " ")
        if n.get("type") in ("paragraph", "listItem"):
            buf.append("\n")
        collect(n.get("nodes"), buf)


def rows_backups(d):
    for fn in sorted(os.listdir(d)):
        if not fn.endswith(".json"):
            continue
        data = json.load(open(os.path.join(d, fn), encoding="utf-8"))
        m = re.search(r"/topic/([0-9a-f]+)", data.get("url", ""))
        tid = m.group(1) if m else fn
        blips = []
        walk(data.get("nodes"), blips)
        for rep, text in blips:
            for kind, hint in find_secrets(text):
                a = rep.get("author") or {}
                yield ("backup", tid, data.get("title", ""), rep.get("id", ""), a.get("name", ""),
                       str(rep.get("timestamp") or ""), kind, hint)


def main():
    mode = sys.argv[1]
    if mode == "couch":
        rows, out = rows_couch(), sys.argv[2]
    else:
        rows, out = rows_backups(sys.argv[2]), sys.argv[3]
    n = 0
    with open(out, "w", encoding="utf-8") as f:
        f.write("source\ttopic_id\ttopic_title\tblip_id\tauthor\tdate\tkind\tsystem_hint\n")
        for r in rows:
            f.write("\t".join(str(x).replace("\t", " ").replace("\n", " ") for x in r) + "\n")
            n += 1
    os.chmod(out, 0o600)
    print("rows", n, "->", out)


if __name__ == "__main__":
    main()
