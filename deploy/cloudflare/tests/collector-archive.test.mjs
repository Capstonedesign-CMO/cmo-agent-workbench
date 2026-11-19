import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {archiveCollectorRecord, readArchivedRecord} from '../collector-archive.mjs';

function binding(sqlite) {
  function statement(sql, args=[]) {
    const stmt = sqlite.prepare(sql);
    return {
      bind: (...values) => statement(sql, values.map(value => value instanceof ArrayBuffer ? new Uint8Array(value) : value)),
      first: async () => stmt.get(...args) ?? null,
      run: async () => ({meta:{changes:Number(stmt.run(...args).changes)}}),
    };
  }
  return {prepare:statement, async batch(items) {
    sqlite.exec('BEGIN');
    try {
      const results = [];
      for (const stmt of items) results.push(await stmt.run());
      sqlite.exec('COMMIT');
      return results;
    } catch (error) {
      sqlite.exec('ROLLBACK');
      throw error;
    }
  }};
}

function setup() {
  const hot = new DatabaseSync(':memory:');
  const cold = new DatabaseSync(':memory:');
  for (const name of ['migrations/0004_collector_snapshots.sql', 'migrations/0009_customer_purchases.sql']) {
    hot.exec(readFileSync(new URL('../'+name,import.meta.url),'utf8'));
  }
  cold.exec(readFileSync(new URL('../collector-archive.sql',import.meta.url),'utf8'));
  function add(id, date, status='published') {
    hot.prepare('INSERT INTO collector_snapshots VALUES (?,?,?)').run(id,status,JSON.stringify({id,store_id:'imwood',collected_at:date+'T06:39:00.123456+09:00'}));
    hot.prepare('INSERT INTO collector_products VALUES (?,?,?)').run(id,'1',JSON.stringify({name:'한글 상품',source:id,observations:'반복 데이터 '.repeat(2400)}));
  }
  add('old','2026-11-03');
  add('previous','2026-11-04');
  add('active','2026-11-05');
  add('upload','2026-11-06','uploading');
  hot.prepare('INSERT INTO collector_active VALUES (?,?)').run('imwood','active');
  return {hot,cold,archive:binding(cold),tick:()=>archiveCollectorRecord(binding(hot),binding(cold))};
}

test('archive retains active and previous normal snapshots, upcoming upload, and exact restorable records',async()=>{
  const {hot,cold,archive,tick} = setup();
  const product = hot.prepare("SELECT body FROM collector_products WHERE snapshot_id='old'").get().body;
  const buy = [{line_ref:'line-1',payment_date:'2026-11-03'}];
  const batch = JSON.stringify({rows:buy});
  hot.prepare('INSERT INTO collector_customer_batches VALUES (?,?,?,?)').run('old',0,1,batch);
  hot.prepare('INSERT INTO customer_purchases VALUES (?,?,?,?,?,?,?)').run('old','line-1',null,null,'1','2026-11-03',JSON.stringify(buy[0]));
  assert.equal((await tick()).status,'archived_product');
  assert.equal(await readArchivedRecord(archive,'old','product','1'),product);
  assert.ok(cold.prepare("SELECT length(body_gzip) bytes FROM collector_archive WHERE kind='product'").get().bytes < Buffer.byteLength(product)/4);
  assert.equal((await tick()).status,'archived_customer_batch');
  assert.equal(await readArchivedRecord(archive,'old','customers','0'),batch);
  assert.equal(hot.prepare('SELECT count(*) n FROM customer_purchases').get().n,0);
  assert.equal(hot.prepare('SELECT count(*) n FROM collector_customer_batches').get().n,0);
  assert.equal((await tick()).status,'idle');
  assert.deepEqual(hot.prepare('SELECT snapshot_id FROM collector_products ORDER BY 1').all().map(r=>r.snapshot_id),['active','previous','upload']);
  assert.ok(await readArchivedRecord(archive,'old','manifest',''));
});

test('unreadable or conflicting archive and active archive outage keep hot records intact',async()=>{
  const {hot,cold,tick} = setup();
  cold.prepare('INSERT INTO collector_archive VALUES (?,?,?,?,?)').run('old','product','1','invalid',new Uint8Array([1,2]));
  await assert.rejects(tick);
  assert.equal(hot.prepare('SELECT count(*) n FROM collector_products').get().n,4);
  cold.exec('DROP TABLE collector_archive');
  await assert.rejects(tick);
  assert.equal(hot.prepare('SELECT count(*) n FROM collector_products').get().n,4);
});
