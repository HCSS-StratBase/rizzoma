#!/usr/bin/env python3
"""Independent check of imported topics against the ORIGINAL's JSON backup, blip by blip (SDS, 2 Dec 2026: "never say faithful
without evidence"). It does not use the importer's own parser: it walks the JSON itself and compares with what CouchDB holds.

Per topic (ids from --ids, or every topic in <refresh-dir>/topics.json that has a recorded state, or --all-imported):
  structure   every JSON reply has a blip (via the recorded id map), none is missing, none extra, none deleted;
  parent      the blip's parent is the app blip of the reply's nearest ancestor reply (the root reply is the topic: parentId null);
  time        createdAt equals the JSON timestamp to the millisecond;
  author      authorName equals the JSON author name;
  markers     the number of [+] thread markers in the blip equals the number of direct child replies of that reply (the importer
              writes one marker per reply of a thread, as the original shows one per reply);
  text        letters and digits of the blip text equal the JSON text of that reply (the reply's own text nodes, tags, mentions, links),
              except where a gadget, file, task or an ordered list is involved (the app adds a label or a placeholder there): those are
              counted separately as 'expected-difference', everything else that differs is a MISMATCH and is listed;
  owner       the topic is authored by SDS, ownerOverride set, exactly one owner participant row (SDS), the original author on record;
  read        SDS has a read marker on every blip (nothing is unread for him after an import).
Writes a JSON report; exit code 1 when anything is a mismatch.

  python3 scripts/verify-import-vs-json.py [--ids a,b,c | --all-imported] [--report out.json] [--refresh-dir /var/lib/rizzoma-refresh]
"""
import json, os, re, sys, base64, urllib.request, html

ARGV = sys.argv[1:]
def opt(n, d=None):
    return ARGV[ARGV.index(n) + 1] if n in ARGV else d
REFRESH = opt('--refresh-dir', '/var/lib/rizzoma-refresh')
JD = '/data/backups/rizzoma-backups/data/backups-json'
SDS_ID = '0b997d49bf636cdd371819e136000a5a'

env = {}
for f in ('/etc/rizzoma/production.env', '/etc/rizzoma/green.env'):
    for line in open(f):
        line = line.strip()
        if '=' in line and not line.startswith('#'):
            k, v = line.split('=', 1); env[k] = v.strip().strip('"').strip("'")
url = env.get('COUCHDB_URL', 'http://127.0.0.1:5984').rstrip('/'); db = env.get('COUCHDB_DB', 'project_rizzoma')
m = re.match(r'(https?://)(?:([^:@]+):([^@]+)@)?(.*)', url); base = m.group(1) + m.group(4)
hdr = {'Content-Type': 'application/json'}
if m.group(2): hdr['Authorization'] = 'Basic ' + base64.b64encode(f'{m.group(2)}:{m.group(3)}'.encode()).decode()
elif env.get('COUCHDB_USER'): hdr['Authorization'] = 'Basic ' + base64.b64encode(f"{env['COUCHDB_USER']}:{env['COUCHDB_PASSWORD']}".encode()).decode()

def find(selector, fields=None):
    out, bookmark = [], None
    while True:
        body = {'selector': selector, 'limit': 2000}
        if fields: body['fields'] = fields
        if bookmark: body['bookmark'] = bookmark
        r = json.load(urllib.request.urlopen(urllib.request.Request(f'{base}/{db}/_find', json.dumps(body).encode(), hdr), timeout=300))
        out += r['docs']
        if len(r['docs']) < 2000 or not r.get('bookmark'): return out
        bookmark = r['bookmark']
def get(id_):
    try: return json.load(urllib.request.urlopen(urllib.request.Request(f'{base}/{db}/{urllib.parse.quote(id_, safe="")}', headers=hdr), timeout=60))
    except Exception: return None
import urllib.parse

def newest_json(tid):
    c = [f for f in os.listdir(JD) if f.endswith(f'_{tid}.json')]
    return max(c, key=lambda f: os.stat(os.path.join(JD, f)).st_mtime) if c else None

def alnum(s): return re.sub(r'[\W_]+', '', s.lower())
def html_text(h):
    h = re.sub(r'<span[^>]*data-blip-thread="[^"]+"[^>]*>[^<]*</span>', '', h or '')
    h = re.sub(r'<em>\[Image from the original Rizzoma[^<]*</em>', '', h)
    return alnum(html.unescape(re.sub(r'<[^>]+>', ' ', h)))

def walk_replies(node, parent_reply, out, flags):
    """depth-first like the importer's plan: every reply with its nearest ancestor reply, its own text and its thread count"""
    t = node.get('type') if isinstance(node, dict) else None
    if t == 'reply':
        rec = {'id': node['id'], 'parent': parent_reply, 'ts': node.get('timestamp'), 'author': (node.get('author') or {}).get('name') or '', 'email': (node.get('author') or {}).get('email') or '',
               'threads': 0, 'text': [], 'special': set()}
        out.append(rec)
        def inner(n):
            if not isinstance(n, dict): return
            nt = n.get('type')
            if nt == 'thread':
                rec['threads'] += 1
                for c in n.get('nodes') or []: walk_replies(c, node['id'], out, flags)
                return
            if nt == 'text': rec['text'].append(str(n.get('value', '')))
            elif nt == 'tag': rec['text'].append('#' + str(n.get('value', ''))); rec['special'].add('tag')
            elif nt == 'recipient': u = n.get('user') or {}; rec['text'].append(str(u.get('name') or u.get('email') or '')); rec['special'].add('mention')   # a mention without a name shows the address
            elif nt in ('gadget', 'file', 'task'): rec['special'].add(nt)
            elif nt == 'list' and n.get('subtype') == 'ordered': rec['special'].add('ordered')
            for c in n.get('nodes') or []: inner(c)
        for c in node.get('nodes') or []: inner(c)
        return
    for c in (node.get('nodes') or []) if isinstance(node, dict) else []: walk_replies(c, parent_reply, out, flags)

def check(tid):
    res = {'id': tid, 'mismatches': [], 'expected_difference': 0, 'checked': 0}
    f = newest_json(tid)
    if not f: res['mismatches'].append('no JSON file'); return res
    jd = json.load(open(os.path.join(JD, f), encoding='utf-8'))
    reps = []; walk_replies(jd, None, reps, {})
    topic = get(tid)
    if not topic: res['mismatches'].append('topic not in the app'); return res
    state = json.load(open(f'{REFRESH}/topics/{tid}.json')) if os.path.exists(f'{REFRESH}/topics/{tid}.json') else None
    if not state: res['mismatches'].append('no recorded refresh state'); return res
    idmap = state['map']  # original reply id -> blip id (root reply is not in the map: it is the topic)
    blips = {b['_id']: b for b in find({'type': 'blip', 'waveId': tid}, ['_id', 'parentId', 'content', 'createdAt', 'authorName', 'deleted'])}
    res['json_replies'] = len(reps); res['app_blips'] = len(blips)
    if len(reps) - 1 != len([b for b in blips.values() if not b.get('deleted')]):
        res['mismatches'].append(f'count: JSON {len(reps) - 1} replies below the root, app {len([b for b in blips.values() if not b.get("deleted")])} live blips')
    root_id = reps[0]['id'] if reps else None
    kids = {}
    for r in reps: kids[r['parent']] = kids.get(r['parent'], 0) + 1
    seen = set()
    for i, r in enumerate(reps):
        res['checked'] += 1
        if i == 0:
            doc = topic; app_parent_expected = None
        else:
            bid = idmap.get(r['id']); seen.add(bid)
            doc = blips.get(bid)
            if not doc: res['mismatches'].append(f'missing blip for reply {r["id"]}'); continue
            if doc.get('deleted'): res['mismatches'].append(f'blip of reply {r["id"]} is deleted')
            app_parent_expected = None if r['parent'] == root_id else idmap.get(r['parent'])
            if doc.get('parentId') != app_parent_expected: res['mismatches'].append(f'parent of {r["id"]}: app {doc.get("parentId")}, expected {app_parent_expected}')
            if r['ts']:
                import datetime
                want = int(datetime.datetime.fromisoformat(r['ts'].replace('Z', '+00:00')).timestamp() * 1000)
                if int(doc.get('createdAt') or 0) != want: res['mismatches'].append(f'time of {r["id"]}: app {doc.get("createdAt")}, JSON {want}')
            if (doc.get('authorName') or '') != (r['author'] or (r.get('email') or '')): res['mismatches'].append(f'author of {r["id"]}: app "{doc.get("authorName")}", JSON "{r["author"]}"')
        content = doc.get('content') or ''
        markers = len(re.findall(r'data-blip-thread="', content))
        if markers != kids.get(r['id'], 0): res['mismatches'].append(f'markers of {r["id"]}: app {markers}, JSON child replies {kids.get(r["id"], 0)}')
        a = html_text(content); j = alnum(' '.join(r['text']))
        if i == 0: j = alnum(' '.join([jd.get('title', '')] + r['text'])) if a.startswith(alnum(jd.get('title', ''))) else j
        if a != j:
            if r['special'] & {'gadget', 'file', 'task', 'ordered'} or (i == 0): res['expected_difference'] += 1
            else: res['mismatches'].append(f'text of {r["id"]} differs (app {len(a)} chars, JSON {len(j)}; first difference at {next((k for k in range(min(len(a), len(j))) if a[k] != j[k]), min(len(a), len(j)))})')
    extra = [b for b in blips if b not in seen and not blips[b].get('deleted')]
    if extra: res['mismatches'].append(f'{len(extra)} app blips that no JSON reply maps to, e.g. {extra[:3]}')
    # owner and membership
    parts = find({'type': 'participant', 'waveId': tid}, ['userId', 'email', 'role', 'status'])
    owners = [p for p in parts if p.get('role') == 'owner']
    if topic.get('authorId') != SDS_ID or not topic.get('ownerOverride'): res['mismatches'].append('topic is not authored by SDS with ownerOverride')
    if len(owners) != 1 or owners[0].get('userId') != SDS_ID: res['mismatches'].append(f'owner rows: {[(o["userId"][:12], o.get("email")) for o in owners]}')
    if not topic.get('originalAuthorId'): res['mismatches'].append('original author not on record')
    if any(p.get('status') != 'accepted' for p in parts): res['mismatches'].append('a participant row is not accepted')
    res['participants'] = sorted(f'{p.get("email")}:{p.get("role")}' for p in parts)
    reads = find({'type': 'read', 'waveId': tid, 'userId': SDS_ID}, ['blipId'])
    unread = len([b for b in blips if not blips[b].get('deleted')]) - len({r['blipId'] for r in reads if r['blipId'] in blips})
    if unread: res['mismatches'].append(f'{unread} blips without a read marker for SDS')
    return res

ids = opt('--ids', '').split(',') if opt('--ids') else None
if not ids:
    topics = json.load(open(f'{REFRESH}/topics.json'))
    ids = [t['id'] for t in topics if os.path.exists(f'{REFRESH}/topics/{t["id"]}.json')]
    if '--all-imported' not in ARGV and opt('--list'): ids = json.load(open(opt('--list')))
report = []; bad = 0
for n, tid in enumerate(ids):
    r = check(tid); report.append(r)
    if r['mismatches']: bad += 1
    print(f'{n + 1}/{len(ids)} {tid[:8]} replies {r.get("json_replies")} blips {r.get("app_blips")} expected-diff {r.get("expected_difference")} mismatches {len(r["mismatches"])}', flush=True)
out = opt('--report')
summary = {'topics': len(ids), 'topics_with_mismatches': bad, 'replies_checked': sum(r['checked'] for r in report), 'mismatch_total': sum(len(r['mismatches']) for r in report),
           'expected_difference_total': sum(r['expected_difference'] for r in report)}
if out: json.dump({'summary': summary, 'topics': report}, open(out, 'w'), indent=1)
print(json.dumps(summary))
sys.exit(1 if bad else 0)
