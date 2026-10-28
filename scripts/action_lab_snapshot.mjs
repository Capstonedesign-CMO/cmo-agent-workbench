// Load an explicitly reviewed local snapshot. No store, model or private-source defaults.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
export const sha=text=>createHash('sha256').update(text).digest('hex');
export function loadSnapshot(root,sourceFile=process.env.CMO_ACTION_LAB_SNAPSHOT||'var/action-lab/snapshot.local.json') {
 const file=path.resolve(root,sourceFile);
 if(!fs.existsSync(file))throw Error('검토된 로컬 snapshot JSON을 CMO_ACTION_LAB_SNAPSHOT으로 지정하세요. 실제 수집본은 Git에 포함하지 않습니다.');
 const snapshot=JSON.parse(fs.readFileSync(file,'utf8'));
 if(snapshot.schema_version!=='action-lab.snapshot.v1'||snapshot.product?.product_id!==snapshot.reviewed_scope?.product_id)throw Error('상품과 검토 범위가 일치하는 snapshot이 필요합니다.');
 const {digest,image,...core}=snapshot;
 if(sha(JSON.stringify(core))!==digest)throw Error('검토 이후 snapshot 원문이 변경됐습니다.');
 return snapshot;
}
