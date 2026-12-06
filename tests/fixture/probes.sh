#!/bin/sh
# Probes for jstack batch 2. $1 = data root holding records/<task>/... and proxy-jobs.log. Read-only.
set -e
ROOT="$1"
python3 -I - "$ROOT" <<'PY'
import json, os, sys, glob, re
from datetime import datetime, timedelta, timezone
from collections import Counter
root = sys.argv[1]
rec = os.path.join(root, 'records')
def j(p):
    try: return json.load(open(p))
    except Exception: return None
def ts(s): return datetime.fromisoformat(s.replace('Z', '+00:00')) if s else None
builds = []
for t in sorted(os.listdir(rec)):
    for rd in sorted(glob.glob(os.path.join(rec, t, 'runs', '*-build'))):
        run, end = j(os.path.join(rd, 'run.json')) or {}, j(os.path.join(rd, 'end.json')) or {}
        rep = os.path.join(rd, 'report.md')
        first = open(rep, errors='replace').read().strip().split('\n')[0][:60] if os.path.exists(rep) else '<no report>'
        sup = os.path.join(rd, 'supervisor.log')
        samples = [l for l in open(sup, errors='replace')] if os.path.exists(sup) else []
        last = [l for l in samples if ' cpu=' in l]
        builds.append(dict(task=t, run=os.path.basename(rd), run_=run, end=end, first=first or '<empty>', last=last[-1].strip() if last else ''))

# q1 / q5
oc = Counter(b['end'].get('outcome', '<none>') for b in builds)
print('q5: builds', len(builds), 'outcomes', dict(sorted(oc.items())))
st = [b for b in builds if b['end'].get('outcome') == 'stalled']
print('q1: stalled', len(st), 'by task', dict(Counter(b['task'] for b in st)))

# r1 / PM1: jstack build-service jobs in flight at the kill
jobs, open_ = [], None
for line in open(os.path.join(root, 'proxy-jobs.log'), errors='replace'):
    m = re.match(r'(\S+) (\S+) (\S+) (start|exit)', line)
    if not m or m.group(2) != 'jstack': continue
    at = datetime.fromisoformat(m.group(1)).replace(tzinfo=timezone(timedelta(hours=-5)))
    if m.group(4) == 'start':
        if open_: jobs.append((open_, None))
        open_ = at
    elif open_:
        jobs.append((open_, at)); open_ = None
if open_: jobs.append((open_, None))
print('r1: jstack jobs parsed', len(jobs))
hist = Counter()
for b in st:
    k = ts(b['end'].get('endedAt'))
    n = sum(1 for s, e in jobs if s <= k and (e is None or e > k))
    hist[n] += 1
    print(f"r1: {b['task']}/{b['run']} killed {b['end'].get('endedAt')} stallSecs={b['run_'].get('stallSecs')} jobs_in_flight={n}")
print('r1: histogram jobs in flight at kill', dict(sorted(hist.items())))

# q2: groups in the last sample before the kill
g = Counter()
for b in st:
    m = re.search(r'groups=(\d+)', b['last'])
    g[int(m.group(1)) if m else -1] += 1
    print(f"q2: {b['task']}/{b['run']} last sample: {b['last'][25:]}")
print('q2: histogram groups in last sample', dict(sorted(g.items())))

# r2: task -> session files used by its builds
per = {}
for b in builds:
    per.setdefault(b['task'], []).append((b['run_'].get('sessionFile'), b['run_'].get('continuedSession')))
h2 = Counter()
for t, v in per.items():
    files = {os.path.basename(f or '<none>') for f, _ in v}
    h2[len(files)] += 1
    print(f"r2: {t} builds={len(v)} distinct_session_files={len(files)} continued={sum(1 for _, c in v if c)} files={sorted(files)}")
print('r2: histogram distinct session files per task', dict(sorted(h2.items())))

# q3: largest builder session file per task
for t in sorted(os.listdir(rec)):
    fs = [(os.path.getsize(p), os.path.basename(p)) for p in glob.glob(os.path.join(rec, t, 'sessions', '*build*.jsonl'))]
    if fs:
        s, n = max(fs)
        print(f"q3: {t} largest_build_session_bytes={s} file={n}")

# q4: session bytes written per build
per_build = []
for b in builds:
    f = b['run_'].get('sessionFile'); s0, s1 = ts(b['run_'].get('startedAt')), ts(b['end'].get('endedAt') or b['end'].get('recoveredAt'))
    if not f or not s0 or not s1: continue
    local = os.path.join(rec, b['task'], 'sessions', os.path.basename(f))
    if not os.path.exists(local):
        cand = glob.glob(os.path.join(rec, b['task'], 'sessions', os.path.basename(f).replace('.jsonl', '') + '*'))
        if not cand: continue
        local = cand[0]
    n = 0
    for line in open(local, errors='replace'):
        m = re.search(r'"timestamp":"([^"]+)"', line[:400])
        if m and s0 <= ts(m.group(1)) <= s1: n += len(line.encode())
    per_build.append(n)
per_build.sort()
if per_build:
    print('q4: builds measured', len(per_build), 'median_bytes', per_build[len(per_build)//2], 'max_bytes', per_build[-1], 'over_8MB', sum(1 for x in per_build if x > 8_000_000))

# r3 / r4: non-completed builds
nc = [b for b in builds if b['end'].get('outcome') != 'completed']
print('r3: non-completed', len(nc), 'first report lines', dict(Counter((b['end'].get('outcome'), b['first']) for b in nc)))
print('r4: non-completed by commits', dict(Counter((b['end'].get('outcome'), len(b['end'].get('commits') or [])) for b in nc)))

# q6: budget raises
raises = []
for t in sorted(os.listdir(rec)):
    p = os.path.join(rec, t, 'events.jsonl')
    if os.path.exists(p):
        for line in open(p):
            e = json.loads(line)
            if e.get('kind') == 'budget': raises.append((t, e.get('reason', '')[:110]))
print('q6: budget events', len(raises))
for t, r in raises: print(f'q6: {t}: {r}')
print('q6: citing stall/proxy/lost', sum(1 for _, r in raises if re.search(r'stall|proxy|lost|cap|upstream', r, re.I)))
PY
python3 -I - "$ROOT" <<'PY'
import json, os, sys, glob, re
from datetime import datetime, timedelta, timezone
from collections import Counter
root = sys.argv[1]; rec = os.path.join(root, 'records')
def j(p):
    try: return json.load(open(p))
    except Exception: return None
def ts(s): return datetime.fromisoformat(s.replace('Z', '+00:00')) if s else None
jobs, open_ = [], None
for line in open(os.path.join(root, 'proxy-jobs.log'), errors='replace'):
    m = re.match(r'(\S+) (\S+) (\S+) (start|exit)', line)
    if not m or m.group(2) != 'jstack': continue
    at = datetime.fromisoformat(m.group(1)).replace(tzinfo=timezone(timedelta(hours=-5)))
    if m.group(4) == 'start':
        if open_: jobs.append((open_, None))
        open_ = at
    elif open_: jobs.append((open_, at)); open_ = None
if open_: jobs.append((open_, None))
hist = Counter(); dur = []
for rd in sorted(glob.glob(os.path.join(rec, '*', 'runs', '*-build'))):
    run, end = j(os.path.join(rd, 'run.json')) or {}, j(os.path.join(rd, 'end.json')) or {}
    t = rd.split(os.sep)[-3]
    if end.get('outcome') == 'ceiling':
        k = ts(end.get('endedAt')); n = sum(1 for s, e in jobs if s <= k and (e is None or e > k))
        hist[n] += 1
        secs = (k - ts(run.get('startedAt'))).total_seconds()
        dur.append(secs)
        print(f"r5: {t}/{os.path.basename(rd)} ended {end.get('endedAt')} maxSecs={run.get('maxSecs')} ran_secs={secs:.0f} jobs_in_flight={n} commits={len(end.get('commits') or [])}")
    if end.get('outcome') == 'failed' and len(end.get('commits') or []) > 10:
        c = end.get('commits')
        print(f"r6: {t}/{os.path.basename(rd)} commits={len(c)} startTip={run.get('startTip','')[:12]} endTip={(end.get('endTip') or '')[:12]} first={str(c[0])[:80]} last={str(c[-1])[:80]}")
print('r5: histogram jobs in flight at ceiling end', dict(sorted(hist.items())))
print('q7: ceiling builds', len(dur), 'ran_secs min', min(dur) if dur else None, 'max', max(dur) if dur else None)
PY
python3 -I - "$ROOT" <<'PY'
import json, os, sys, glob, re
from datetime import datetime, timedelta, timezone
from collections import Counter
root = sys.argv[1]; rec = os.path.join(root, 'records')
def j(p):
    try: return json.load(open(p))
    except Exception: return None
def ts(s): return datetime.fromisoformat(s.replace('Z', '+00:00')) if s else None
B = []
for rd in sorted(glob.glob(os.path.join(rec, '*', 'runs', '*-build'))):
    B.append((rd.split(os.sep)[-3] + '/' + os.path.basename(rd), j(os.path.join(rd, 'run.json')) or {}, j(os.path.join(rd, 'end.json')) or {}))
# rd5: non-completed builds: same tip? uncommitted paths left vs at start
h = Counter()
for k, r, e in B:
    if e.get('outcome') == 'completed': continue
    same = (e.get('endTip') or r.get('startTip')) == r.get('startTip')
    h[(e.get('outcome'), 'sameTip' if same else 'tipMoved', 'dirtyGrew' if len(e.get('dirty') or []) > len(r.get('startDirty') or []) else 'dirtySameOrLess')] += 1
print('rd5: non-completed by tip and uncommitted change', dict(sorted(h.items())))
# rd12 / rd13: reverse relation, job -> builds ended inside it
jobs, open_ = [], None
for line in open(os.path.join(root, 'proxy-jobs.log'), errors='replace'):
    m = re.match(r'(\S+) (\S+) (\S+) (start|exit)', line)
    if not m or m.group(2) != 'jstack': continue
    at = datetime.fromisoformat(m.group(1)).replace(tzinfo=timezone(timedelta(hours=-5)))
    if m.group(4) == 'start':
        if open_: jobs.append((open_, None))
        open_ = at
    elif open_: jobs.append((open_, at)); open_ = None
if open_: jobs.append((open_, None))
for oc, tag in (('stalled', 'rd12'), ('ceiling', 'rd13')):
    ends = [ts(e.get('endedAt')) for k, r, e in B if e.get('outcome') == oc]
    rev = Counter(sum(1 for x in ends if s <= x and (f is None or f > x)) for s, f in jobs)
    print(f'{tag}: jobs by number of {oc} build ends inside them', dict(sorted(rev.items())))
# rd17: runs whose recorded session file is missing under its basename
miss = Counter()
for k, r, e in B:
    f = r.get('sessionFile')
    if not f: continue
    t = k.split('/')[0]
    if not os.path.exists(os.path.join(rec, t, 'sessions', os.path.basename(f))):
        miss[(t, os.path.basename(f), len(glob.glob(os.path.join(rec, t, 'sessions', os.path.basename(f).replace('.jsonl', '') + '.*'))))] += 1
print('rd17: build runs naming a missing session file (task, file, archive candidates): runs', dict(miss))
# rd18: commit SHA -> number of build runs that list it
sha = Counter()
for k, r, e in B:
    for c in set(e.get('commits') or []): sha[c] += 1
print('rd18: commits by number of build runs listing them', dict(sorted(Counter(sha.values()).items())))
# rd20: job start lines whose payload is not valid JSON
bad = 0; total = 0
for line in open(os.path.join(root, 'proxy-jobs.log'), errors='replace'):
    m = re.match(r'\S+ jstack \S+ start \d+ bytes (.*)$', line.rstrip('\n'))
    if not m: continue
    total += 1
    try: json.loads(m.group(1))
    except Exception: bad += 1
print('rd20: jstack job start payloads', total, 'not valid JSON', bad)
PY
