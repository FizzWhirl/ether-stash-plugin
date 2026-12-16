import sqlite3, os, json, sys
# Usage: dump.py <out.json> <the harvest Ether's ether.db> [kv prefix, default research/r/]
db=sqlite3.connect("file:"+os.path.abspath(sys.argv[2])+"?mode=ro",uri=True)
prefix=sys.argv[3] if len(sys.argv)>3 else 'research/r/'
out=[]
for k,v in db.execute("select kkey, value from plugins_kv where kkey like ?", (prefix+'%',)):
    d=json.loads(v)
    if d['queries'] and any('answered' in ' '.join(q.get('ix') or []) for q in d['queries']): out.append(d)
out.sort(key=lambda d:d['i']); json.dump(out,open(sys.argv[1],'w')); print(len(out),'scenes', sum(len(d['results']) for d in out),'rows', sum(1 for d in out for q in d['queries'] if q.get('error')),'errors')
