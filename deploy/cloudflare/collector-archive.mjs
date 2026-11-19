const encoder = new TextEncoder();

async function digest(text) {
  const bytes = await crypto.subtle.digest('SHA-256', encoder.encode(text));
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
}

async function unpack(bytes) {
  const stream = new Blob([new Uint8Array(bytes)]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).text();
}

export async function readArchivedRecord(archive, snapshotId, kind, key) {
  if (!archive) return null;
  const row = await archive.prepare('SELECT sha256,body_gzip FROM collector_archive WHERE snapshot_id=? AND kind=? AND record_key=?')
    .bind(snapshotId, kind, key).first();
  if (!row) return null;
  const body = await unpack(row.body_gzip);
  if (await digest(body) !== row.sha256) throw Error('COLLECTOR_ARCHIVE_DIGEST_MISMATCH');
  return body;
}

async function storeVerified(archive, snapshotId, kind, key, body) {
  const existing = await readArchivedRecord(archive, snapshotId, kind, key);
  if (existing !== null) {
    if (existing !== body) throw Error('COLLECTOR_ARCHIVE_CONFLICT');
    return;
  }
  const stream = new Blob([body]).stream().pipeThrough(new CompressionStream('gzip'));
  const packed = await new Response(stream).arrayBuffer();
  await archive.prepare('INSERT OR IGNORE INTO collector_archive VALUES (?,?,?,?,?)')
    .bind(snapshotId, kind, key, await digest(body), packed).run();
  if (await readArchivedRecord(archive, snapshotId, kind, key) !== body) {
    throw Error('COLLECTOR_ARCHIVE_VERIFY_FAILED');
  }
}

// Retain the active snapshot and the most recent strictly earlier published snapshot.
// A never-published upload can be retired only once a newer capture is active.
export const candidates = `
  WITH active AS (
    SELECT s.id,julianday(json_extract(s.body,'$.collected_at')) AS collected
    FROM collector_active a JOIN collector_snapshots s ON a.snapshot_id=s.id WHERE a.store_id='imwood'
  ), previous AS (
    SELECT s.id FROM collector_snapshots s,active
    WHERE s.status='published' AND json_extract(s.body,'$.store_id')='imwood'
      AND julianday(json_extract(s.body,'$.collected_at'))<active.collected
    ORDER BY julianday(json_extract(s.body,'$.collected_at')) DESC,s.id DESC LIMIT 1
  )
  SELECT s.id FROM collector_snapshots s,active
  WHERE json_extract(s.body,'$.store_id')='imwood' AND s.id<>active.id
    AND julianday(json_extract(s.body,'$.collected_at'))<active.collected
    AND s.id NOT IN (SELECT id FROM previous)`;

export async function archiveCollectorRecord(hot, archive) {
  const snapshot = await hot.prepare(`SELECT id,body FROM collector_snapshots WHERE id IN (${candidates})
    AND (EXISTS (SELECT 1 FROM collector_products p WHERE p.snapshot_id=collector_snapshots.id)
      OR EXISTS (SELECT 1 FROM collector_customer_batches b WHERE b.snapshot_id=collector_snapshots.id))
    ORDER BY julianday(json_extract(body,'$.collected_at')),id LIMIT 1`).first();
  if (!snapshot) return {status:'idle'};
  const id = snapshot.id;
  await storeVerified(archive, id, 'manifest', '', snapshot.body);
  const product = await hot.prepare('SELECT product_id,body FROM collector_products WHERE snapshot_id=? ORDER BY product_id LIMIT 1').bind(id).first();
  if (product) {
    await storeVerified(archive, id, 'product', product.product_id, product.body);
    const result = await hot.prepare(`DELETE FROM collector_products WHERE snapshot_id=? AND product_id=? AND body=?
      AND snapshot_id IN (${candidates})`).bind(id, product.product_id, product.body).run();
    return {status:result.meta.changes ? 'archived_product' : 'already_moved'};
  }
  const batch = await hot.prepare('SELECT batch_index,body FROM collector_customer_batches WHERE snapshot_id=? ORDER BY batch_index LIMIT 1').bind(id).first();
  if (!batch) return {status:'idle'};
  await storeVerified(archive, id, 'customers', String(batch.batch_index), batch.body);
  // Ingest writes these two tables atomically from the same batch body. Reuse the exact
  // stored set of line IDs when removing the derived purchase rows.
  const selected = `SELECT body FROM collector_customer_batches WHERE snapshot_id=? AND batch_index=? AND body=? AND snapshot_id IN (${candidates})`;
  const result = await hot.batch([
    hot.prepare(`DELETE FROM customer_purchases WHERE snapshot_id=? AND line_ref IN (
      SELECT json_extract(j.value,'$.line_ref') FROM (${selected}) b,json_each(b.body,'$.rows') j
    )`).bind(id, id, batch.batch_index, batch.body),
    hot.prepare(`DELETE FROM collector_customer_batches WHERE snapshot_id=? AND batch_index=? AND body=?
      AND snapshot_id IN (${candidates})`).bind(id, batch.batch_index, batch.body),
  ]);
  return {status:result[1].meta.changes ? 'archived_customer_batch' : 'already_moved'};
}

export default {
  async scheduled(_event, env) {
    try {
      return await archiveCollectorRecord(env.DB, env.COLLECTOR_ARCHIVE);
    } catch (error) {
      console.error('COLLECTOR_ARCHIVE_FAILED', error.message);
      throw error;
    }
  },
};
