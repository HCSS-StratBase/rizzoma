"""Secret masking shared with the server (src/shared/secretMasking.ts).

The pattern list is read from secret_patterns.json, which scripts/search/export-secret-patterns.ts writes from the
TypeScript source; a vitest fails when the copies differ. Every pattern has two groups: (kept prefix)(secret).
"""
import json
import os
import re

_HERE = os.path.dirname(os.path.abspath(__file__))
with open(os.path.join(_HERE, "secret_patterns.json"), encoding="utf-8") as _f:
    _SPEC = json.load(_f)

MASK = _SPEC["mask"]
PATTERNS = [
    (p["kind"], re.compile(p["source"], re.IGNORECASE if "i" in p["flags"] else 0))
    for p in _SPEC["patterns"]
]


def mask_secrets(text):
    out = text or ""
    for _kind, rx in PATTERNS:
        out = rx.sub(lambda m: (m.group(1) or "") + MASK, out)
    return out


def find_secrets(text):
    """Yield (kind, system_hint) for each secret in text. Never yields the secret value.

    system_hint names what the secret unlocks where the text says so: for a URL the scheme, host, port and
    database path after the '@'; otherwise the label in front of the value.
    """
    s = text or ""
    for kind, rx in PATTERNS:
        for m in rx.finditer(s):
            if kind == "url-credentials":
                scheme = m.group(1).split("://", 1)[0]
                user = m.group(1).split("://", 1)[1].rstrip(":")
                tail = s[m.end():m.end() + 120]
                host = re.match(r"@([^\s/<>\"']+)(/[^\s<>\"'?]*)?", tail)
                hint = "%s://%s@%s%s" % (scheme, user, host.group(1) if host else "?", (host.group(2) or "") if host else "")
            else:
                hint = (m.group(1) or "").strip()[:60] or kind
            yield kind, hint
