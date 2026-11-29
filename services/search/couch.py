"""Minimal CouchDB client for the search services (stdlib only).

COUCHDB_URL may carry user:password; urllib cannot use userinfo in a URL, so it is moved into a Basic auth header.
Credentials are never logged.
"""
import base64
import json
import os
import urllib.parse
import urllib.request


class Couch:
    def __init__(self, url=None, db=None):
        url = url or os.environ["COUCHDB_URL"]
        self.db = db or os.environ["COUCHDB_DB"]
        p = urllib.parse.urlsplit(url)
        self.auth = None
        if p.username:
            raw = "%s:%s" % (urllib.parse.unquote(p.username), urllib.parse.unquote(p.password or ""))
            self.auth = "Basic " + base64.b64encode(raw.encode()).decode()
        host = p.hostname + (":%d" % p.port if p.port else "")
        self.base = "%s://%s%s" % (p.scheme, host, p.path.rstrip("/"))

    def request(self, method, path, body=None, timeout=120):
        data = None if body is None else json.dumps(body).encode()
        req = urllib.request.Request(self.base + path, data=data, method=method)
        req.add_header("Content-Type", "application/json")
        if self.auth:
            req.add_header("Authorization", self.auth)
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read() or b"{}")

    def db_path(self, rest=""):
        return "/" + urllib.parse.quote(self.db, safe="") + rest

    def find(self, selector, limit=1000000, fields=None):
        body = {"selector": selector, "limit": limit}
        if fields:
            body["fields"] = fields
        return self.request("POST", self.db_path("/_find"), body, timeout=600)["docs"]

    def get(self, doc_id):
        return self.request("GET", self.db_path("/" + urllib.parse.quote(doc_id, safe="")))

    def info(self):
        return self.request("GET", self.db_path())
