// Export a verified, complete collector capture from a local copy of its archive DB.
import {DatabaseSync} from 'node:sqlite';
import {mkdir, mkdtemp, rename, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {readArchivedRecord} from '../deploy/cloudflare/collector-archive.mjs';

const [file, id, target] = process.argv.slice(2);
if (!file || !/^sync_[a-f0-9]{24}$/.test(id || '') || !target) {
  console.error('Usage: node scripts/restore_collector_archive.mjs <archive.sqlite> <sync_id> <new-parent-directory>');
  process.exit(2);
}
const db = new DatabaseSync(file, {readOnly:true});
const archive = {prepare:sql=>({bind:(...args)=>({first:async()=>db.prepare(sql).get(...args)})})};
const load = async (kind,key) => {
  const body = await readArchivedRecord(archive,id,kind,key);
  if (body === null) throw Error('Archive snapshot is incomplete');
  return body;
};
const output = path.resolve(target);
await mkdir(output,{mode:0o700});
const temporary = await mkdtemp(path.join(output,'.restore-'));
try {
  const manifest = await load('manifest','');
  const meta = JSON.parse(manifest);
  const ids = meta.product_ids;
  const batches = meta.customer_linkage?.batch_count ?? 0;
  if (meta.id!==id || !Array.isArray(ids) || !ids.length || ids.some(pid=>!/^\d{1,30}$/.test(pid)) ||
      new Set(ids).size!==ids.length || !Number.isSafeInteger(batches) || batches<0) {
    throw Error('Invalid archive manifest');
  }
  const save = (name,body) => writeFile(path.join(temporary,name),body,{mode:0o600,flag:'wx'});
  await save('manifest.json',manifest);
  for (const pid of ids) await save(pid+'.json',await load('product',pid));
  for (let i=0;i<batches;i++) await save(`customers-${i}.json`,await load('customers',String(i)));
  await rename(temporary,path.join(output,id));
  console.log(JSON.stringify({verifiedProducts:ids.length,verifiedCustomerBatches:batches,output:path.join(output,id)}));
} catch (err) {
  await rm(temporary,{recursive:true,force:true});
  throw err;
} finally {
  db.close();
}
