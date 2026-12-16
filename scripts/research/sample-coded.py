# The coded-Scenes sample (release-codes ticket 00, docs/release-codes/spec.md): about 60 Scenes of
# live's library whose StashDB code has the series shape (letters, then 3-7 digits, at most two
# letters after), mostly JAV Studios, a few western ones. Same fields as sample.py, so
# harvest-job.ts reads it. Reads live's database only.
#   python3 scripts/research/sample-coded.py scripts/research/sample-coded.json
import json, subprocess, sys

def q(sql):
    out = subprocess.run(["psql", "postgres://localhost/ether_pg", "-AtF", "\x1f", "-c", sql], capture_output=True, text=True, check=True).stdout
    return [l.split("\x1f") for l in out.splitlines() if l]

# The series shape, as the spec's "A conflicting code" reads it, written as a SQL pattern.
SERIES = r"^[A-Za-z]{2,8}([ ._-]?[A-Za-z]+)?[ ._-]?[0-9]{3,7}[A-Za-z]{0,2}$"
SQL = """select i.title, i.fields, i.hints from plugin_items i join plugin_item_fields s on s.item_ref=i.item_ref and s.field='studio'
 where s.v_text = '%s' and i.released >= extract(epoch from date '%s') and i.hints::jsonb->>'code' ~ '%s'
 order by md5(i.item_ref) limit %d"""
JAV = ["S1", "MOODYZ DIVA", "Idea Pocket", "Prestige", "SOD Create", "Madonna", "Wanz Factory", "Kawaii", "FALENO star", "E-body"]
groups = [("jav", s, "2019-01-01", 4) for s in JAV] + [
    ("western", "LATIN TEENS productions", "2019-01-01", 6),
    ("western", "Giorgio Grandi", "2019-01-01", 4),
    ("western", "XFreaX", "2019-01-01", 3),
    ("western", "Bang Bus", "2019-01-01", 4),
    ("western", "Belt Bound", "2019-01-01", 3),
]
out = []
for name, studio, since, n in groups:
    rows = q(SQL % (studio.replace("'", "''"), since, SERIES, n))
    for title, fields, hints in rows:
        f = json.loads(fields); h = json.loads(hints)
        names = lambda v: [p if isinstance(p, str) else p.get("name") for p in (v or [])]
        pn = h.get("performerNames") or []
        out.append({"set": name, "id": (h.get("stash") or {}).get("id"), "title": title, "studio": f.get("studio"), "date": h.get("date"),
                    "performers": pn if pn else names(f.get("performers")), "credited": names(f.get("performers")), "featured": names(f.get("featured")),
                    "studioAliases": h.get("studioAliases") or [], "code": h.get("code"), "creditedAs": h.get("creditedAs") or []})
    print(studio, len(rows), file=sys.stderr)
json.dump(out, open(sys.argv[1], "w"), ensure_ascii=False, indent=0)
print(len(out), file=sys.stderr)
