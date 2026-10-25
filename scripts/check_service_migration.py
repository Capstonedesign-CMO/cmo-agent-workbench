"""Rehearse on a private D1 export; compare original rows and check every FK."""
import argparse,json,sqlite3,time
from pathlib import Path
p=argparse.ArgumentParser();p.add_argument('--backup',required=True);p.add_argument('--database',required=True);p.add_argument('--report',required=True);a=p.parse_args()
c=sqlite3.connect(a.database);c.executescript(Path(a.backup).read_text());c.execute('PRAGMA foreign_keys=ON')
old=['contexts','generations','generation_attempts','collector_products','content_generations','content_draft_versions','decisions','executions','performance_reviews','cases']
before={t:c.execute(f'SELECT rowid,body FROM {t} ORDER BY rowid').fetchall() for t in old}
t=time.monotonic();c.executescript(Path('deploy/cloudflare/migrations/0011_service_erd.sql').read_text());elapsed=time.monotonic()-t
for name,rows in before.items():
 after=dict(c.execute(f'SELECT rowid,body FROM {name}').fetchall())
 assert all(after.get(i)==body for i,body in rows),name
violations=c.execute('PRAGMA foreign_key_check').fetchall();assert not violations,violations
schema=json.loads(Path('docs/service-erd.v1.json').read_text());tables={x[0] for x in c.execute("SELECT name FROM sqlite_master WHERE type='table'")};assert all(x['name'] in tables for x in schema['tables'])
counts={x['name']:c.execute('SELECT count(*) FROM '+x['name']).fetchone()[0] for x in schema['tables']}
report={'original_records_preserved':{t:len(rows) for t,rows in before.items()},'foreign_key_violations':len(violations),'migration_seconds':round(elapsed,2),'database_size_mb':round(Path(a.database).stat().st_size/1024**2,2),'counts':counts}
Path(a.report).write_text(json.dumps(report,ensure_ascii=False,indent=2));print(json.dumps(report,ensure_ascii=False));c.close()
