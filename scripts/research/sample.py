import json, subprocess, sys, random
random.seed(20261128)
def q(sql):
    out = subprocess.run(["psql","postgres://localhost/ether_pg","-AtF","\x1f","-c",sql],capture_output=True,text=True,check=True).stdout
    return [l.split("\x1f") for l in out.splitlines() if l]
BASE = """select i.title, i.fields, i.hints, s.v_text from plugin_item_fields s join plugin_items i on i.item_ref=s.item_ref
 where s.field='studio' and i.released >= extract(epoch from date '2019-01-01') and (%s) order by md5(i.item_ref) limit %d"""
NET = """select i.title, i.fields, i.hints, s.v_text from plugin_item_fields n join plugin_items i on i.item_ref=n.item_ref join plugin_item_fields s on s.item_ref=n.item_ref and s.field='studio'
 where n.field='network' and i.released >= extract(epoch from date '2019-01-01') and n.v_text = '%s' and s.v_text !~ ' [xX] ' order by md5(i.item_ref) limit %d"""
groups = [
 ("collab-teamskeet", BASE % ("s.v_text ~ '^TeamSkeet X '", 22)),
 ("collab-adulttime", BASE % ("s.v_text ~ '^Adult Time x '", 22)),
 ("collab-mylf", BASE % ("s.v_text ~ '^MYLF X '", 12)),
 ("collab-other", BASE % ("s.v_text ~ ' [xX] ' and s.v_text !~ '^(TeamSkeet|Adult Time|MYLF|Virtual X|Platinum X|Jennaration X|Iris x)'", 10)),
 ("comp-vmg", BASE % ("s.v_text = 'Vixen Media Group - Compilations'", 16)),
 ("comp-other", BASE % ("s.v_text in ('Kink Compilations','DFXtra Compilations','Best Of...','Adult Time Compilations','The Very Best Of')", 12)),
 ("vmg-extra", BASE % ("s.v_text in ('Vixen Media Group - Behind The Scenes','Vixen Media Group - Intimates')", 10)),
 ("net-adulttime", NET % ("Adult Time (Network)", 10)),
 ("net-blowpass", NET % ("Blowpass (Network)", 6)),
 ("net-girlsway", NET % ("Girlsway (Network)", 6)),
 ("net-21sextury", NET % ("21 Sextury (Network)", 6)),
 ("net-wow", NET % ("Wow (Network)", 4)),
 ("paren", BASE % ("s.v_text ~ '\\(.+\\)\\s*$'", 8)),
 ("site-suffix", BASE % ("s.v_text ~* '\\.(com|net|xxx|tv)$'", 10)),
 ("ampersand", BASE % ("s.v_text ~ ' & '", 8)),
 ("non-ascii", BASE % ("s.v_text ~ '[^\\x01-\\x7f]'", 6)),
]
out=[]
for name, sql in groups:
    rows=q(sql)
    for title, fields, hints, studio in rows:
        f=json.loads(fields); h=json.loads(hints)
        names=lambda v:[p if isinstance(p,str) else p.get("name") for p in (v or [])]
        pn=h.get("performerNames") or []
        out.append({"set":name,"id":(h.get("stash") or {}).get("id"),"title":title,"studio":f.get("studio"),"date":h.get("date"),
          "performers": pn if pn else names(f.get("performers")), "credited": names(f.get("performers")), "featured": names(f.get("featured")),
          "studioAliases": h.get("studioAliases") or [], "code": h.get("code"), "creditedAs": h.get("creditedAs") or []})
    print(name, len(rows), file=sys.stderr)
json.dump(out, open(sys.argv[1],"w"), ensure_ascii=False, indent=0)
print(len(out), file=sys.stderr)
