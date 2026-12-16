import json,re,collections
rows=json.load(open("sample.json"))
sq=lambda s: re.sub(r'[^a-z0-9]','',s.lower())
tok=lambda s: re.sub(r'[^a-z0-9]+',' ',s.lower()).split()
def dates(d):
    m=re.match(r'(\d{4})-(\d{2})-(\d{2})',d or "")
    if not m: return []
    y,mo,da=m.groups(); return [f"{y[2:]} {mo} {da}",f"{y} {mo} {da}",f"{da} {mo} {y[2:]}",f"{da} {mo} {y}"]
def has_studio(r):
    s=sq(r["studio"]); t=sq(r["torrent"])
    return bool(s) and (s in t or (len(s)>12 and s[:12] in t))
def has_date(r):
    t=" ".join(tok(r["torrent"])); return any(x in t for x in dates(r["date"]))
def has_perf(r):
    t=set(tok(r["torrent"]))
    return any(p and all(w in t for w in tok(p)) for p in (r.get("performers") or []))
def has_title(r):
    tt=[w for w in tok(r["name"]) if len(w)>3]; t=set(tok(r["torrent"]))
    return bool(tt) and sum(w in t for w in tt)/len(tt)>=0.6
rows=[r for r in rows if r["studio"] and r["date"]]
n=len(rows); print("scenes with studio+date known:",n, " with performers:",sum(1 for r in rows if r.get("performers")))
c=collections.Counter()
for r in rows:
    S,D,P,T=has_studio(r),has_date(r),has_perf(r),has_title(r)
    c["studio"]+=S;c["date"]+=D;c["performer"]+=P;c["title"]+=T
    c["a: studio+date"]+=S and D; c["b: studio+date+performer"]+=S and D and P
    c["date+performer (no studio)"]+=D and P; c["any of a/b or date+perf"]+=(S and D) or (D and P)
for k,v in c.items(): print(f"{k:32s} {v:4d}  {100*v/n:5.1f}%")
# same-day collisions within studio in this sample
g=collections.Counter((sq(r["studio"]),r["date"][:10]) for r in rows)
print("studio+date keys shared by >1 scene in sample:",sum(1 for k,v in g.items() if v>1))
miss=[r for r in rows if not (has_studio(r) and has_date(r))][:12]
for r in miss: print(" MISS", repr(r["studio"]), r["date"][:10], "|", r["torrent"][:90])
import datetime
def date_near(r, t, days=2):
    m=re.match(r'(\d{4})-(\d{2})-(\d{2})',r["date"]); base=datetime.date(*map(int,m.groups()))
    s=" ".join(tok(t))
    for dd in range(-days,days+1):
        d=base+datetime.timedelta(dd)
        if any(x in s for x in dates(d.isoformat())): return True
    return False
def studio_loose(r,t):
    s=sq(r["studio"].split(":")[0] if r["studio"].lower().startswith("manyvids") else r["studio"])
    s=re.sub(r'(net|com|x)$','',s); return bool(s) and s[:min(len(s),10)] in sq(t)
def perf(r,t):
    tt=set(tok(t)); return any(p and all(w in tt for w in tok(p)) for p in (r.get("performers") or []))
def title(r,t):
    tt=[w for w in tok(r["name"]) if len(w)>3]; s=set(tok(t)); return bool(tt) and sum(w in s for w in tt)/len(tt)>=0.6
rules={
 "a studio+date":        lambda r,t: has_studio({**r,"torrent":t}) and has_date({**r,"torrent":t}),
 "b studio+date+perf":   lambda r,t: has_studio({**r,"torrent":t}) and has_date({**r,"torrent":t}) and perf(r,t),
 "c loose title|perf":   lambda r,t: title(r,t) or perf(r,t),
 "d perf + (date±2 | title)": lambda r,t: perf(r,t) and (date_near(r,t) or title(r,t)),
 "e d + studio-alias if no title": lambda r,t: perf(r,t) and ((date_near(r,t) and studio_loose(r,t)) or title(r,t)),
}
print("\nrule                              found-correct  wrong-scene matches (torrents matching another scene)")
for name,f in rules.items():
    ok=sum(f(r,r["torrent"]) for r in rows)
    wrong=sum(1 for r in rows for o in rows if o is not r and o["torrent"]!=r["torrent"] and f(o,r["torrent"]) and sq(o["name"])!=sq(r["name"]))
    print(f"{name:34s} {ok:4d} {100*ok/n:5.1f}%   {wrong}")
print("\nrule e wrong matches:")
f=rules["e d + studio-alias if no title"]
for r in rows:
    for o in rows:
        if o is not r and o["torrent"]!=r["torrent"] and f(o,r["torrent"]) and sq(o["name"])!=sq(r["name"]):
            print(f"  torrent {r['torrent'][:70]!r}\n    real : {r['name'][:60]} ({r['date'][:10]})\n    taken: {o['name'][:60]} ({o['date'][:10]})")
DATE_IN=re.compile(r'\b(\d{2}|\d{4})[ ._-](0[1-9]|1[0-2])[ ._-](0[1-9]|[12]\d|3[01])\b')
def title2(r,t):
    pw={w for p in (r.get("performers") or []) for w in tok(p)}
    tt=[w for w in tok(r["name"]) if len(w)>3 and w not in pw]; s=set(tok(t))
    return bool(tt) and sum(w in s for w in tt)/len(tt)>=0.6
def f_rule(r,t):
    if not perf(r,t): return False
    if DATE_IN.search(t): return date_near(r,t) and (studio_loose(r,t) or title2(r,t))
    return title2(r,t)
ok=sum(f_rule(r,r["torrent"]) for r in rows)
wrong=[(r,o) for r in rows for o in rows if o is not r and o["torrent"]!=r["torrent"] and f_rule(o,r["torrent"]) and sq(o["name"])!=sq(r["name"])]
print(f"\nf perf + (dated: date±2 & studio|title) / (undated: title w/o perf names): {ok} {100*ok/n:.1f}%  wrong {len(wrong)}")
for r,o in wrong[:5]: print("  ",r["torrent"][:70],"->",o["name"][:50])
