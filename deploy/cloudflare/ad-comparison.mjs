import {fault,now} from './core.mjs';

const comparisonDay=t=>new Date(t).toLocaleDateString('sv-SE',{timeZone:'Asia/Seoul'});
const comparisonSlots=['A','B','C','C+','D','human'];
const comparisonId=value=>typeof value==='string'&&/^[a-f0-9]{32}$/.test(value);
function comparisonDisplayName(value){
 if(typeof value!=='string')fault(422,'문안 이름을 입력해 주세요.');
 const name=value.normalize('NFC').replace(/\s+/g,' ').trim();
 if(!name||name.length>80||/[\u0000-\u001f\u007f]/.test(name))fault(422,'문안 이름은 1~80자로 입력해 주세요.');
 return name;
}
const comparisonNameKey=value=>comparisonDisplayName(value).normalize('NFKC').toLocaleLowerCase('ko-KR');
const comparisonEntryName=v=>v.display_name||(v.variant==='human'?'사람 작성글 Baseline':v.variant);
function comparisonObject(body,keys){
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!keys.includes(k)))fault(422,'입력 항목을 확인해 주세요.');
}
function comparisonDate(value){return typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;}
function comparisonWindow(from,to,current){
 from ||= comparisonDay(new Date(Date.parse(current)-6*86400000));to ||= comparisonDay(current);
 if(!comparisonDate(from)||!comparisonDate(to)||from>to||Date.parse(to)-Date.parse(from)>30*86400000)fault(422,'조회 기간은 시작일부터 최대 31일로 선택해 주세요.');
 return {from,to};
}
function comparisonLinkId(env,value){
 try{const u=new URL(value),origin=new URL(env.CMO_PUBLIC_ORIGIN).origin;
  if(u.origin===origin&&u.protocol==='https:'&&!u.username&&!u.password&&!u.search&&!u.hash&&/^\/r\/[a-f0-9]{32}$/.test(u.pathname))return u.pathname.slice(3);
 }catch{}
 fault(422,'크모에서 발급한 고유 추적 링크(/r/…)를 입력해 주세요.');
}
function comparisonProduct(link){
 try{const u=new URL(link.destination_url);
  if(u.protocol==='https:'&&['smartstore.naver.com','m.smartstore.naver.com'].includes(u.hostname)&&/^\/[a-zA-Z0-9_-]+\/products\/\d+\/?$/.test(u.pathname))return u.pathname.replace(/\/$/,'');
 }catch{}
 fault(422,'상품 페이지로 연결되는 추적 링크만 비교할 수 있습니다.');
}
async function comparisonSource(db,id){
 const ai=(await db.rows("SELECT * FROM tracking_links WHERE link_id=? AND store_id='imwood'",id))[0];
 if(ai){if(!['draft','active'].includes(ai.status))fault(409,'사용 중지된 추적 링크입니다.');return {...ai,source_kind:'ai',product_key:comparisonProduct(ai)};}
 const human=(await db.rows("SELECT * FROM human_baseline_links WHERE link_id=? AND store_id='imwood'",id))[0];
 if(!human)fault(404,'등록된 크모 추적 링크를 찾을 수 없습니다.');
 if(human.status!=='active')fault(409,'사용 중지된 Baseline 링크입니다.');
 return {...human,source_kind:'human',product_key:comparisonProduct(human)};
}
async function comparisonRecord(db,id){
 if(!comparisonId(id))fault(404,'비교 실험을 찾을 수 없습니다.');
 const row=(await db.rows("SELECT * FROM ad_comparisons WHERE comparison_id=? AND store_id='imwood'",id))[0];
 if(!row)fault(404,'비교 실험을 찾을 수 없습니다.');return row;
}
export async function comparisonList(db,env){
 return {
  experiments:await db.rows("SELECT c.*,COUNT(v.variant_id) AS registered_count FROM ad_comparisons c LEFT JOIN ad_comparison_variants v ON v.comparison_id=c.comparison_id WHERE c.store_id='imwood' GROUP BY c.comparison_id ORDER BY c.created_at DESC LIMIT 50"),
  baselines:(await db.rows("SELECT link_id,label,product_name,destination_url FROM human_baseline_links WHERE store_id='imwood' AND status='active' ORDER BY created_at DESC LIMIT 100")).map(r=>({...r,url:new URL(env.CMO_PUBLIC_ORIGIN).origin+'/r/'+r.link_id})),
 };
}
export async function createComparison(db,env,body,current=now()){
 comparisonObject(body,['comparison_id','name','baseline_url']);
 if(!comparisonId(body.comparison_id)||typeof body.name!=='string'||!body.name.trim()||body.name.trim().length>100)fault(422,'비교 이름은 1~100자로 입력해 주세요.');
 const link=await comparisonSource(db,comparisonLinkId(env,body.baseline_url));
 if(link.source_kind!=='human')fault(422,'사람 작성글 Baseline의 고유 추적 링크를 선택해 주세요.');
 const saved=(await db.rows('SELECT * FROM ad_comparisons WHERE comparison_id=?',body.comparison_id))[0];
 if(saved){const row=(await db.rows("SELECT * FROM ad_comparison_variants WHERE comparison_id=? AND variant='human'",body.comparison_id))[0];
  if(saved.store_id!=='imwood'||saved.name!==body.name.trim()||row?.link_id!==link.link_id)fault(409,'같은 요청에 다른 비교 실험이 연결돼 있습니다.');return saved;}
 await db.db.batch([
  db.stmt('INSERT INTO ad_comparisons(comparison_id,store_id,name,product_key,created_at) VALUES(?,?,?,?,?) ON CONFLICT(comparison_id) DO NOTHING',body.comparison_id,'imwood',body.name.trim(),link.product_key,current),
  db.stmt("INSERT INTO ad_comparison_variants(variant_id,comparison_id,variant,link_id,source_kind,registered_at,display_name,name_key) SELECT ?,comparison_id,'human',?,'human',?,'사람 작성글 Baseline','사람 작성글 baseline' FROM ad_comparisons WHERE comparison_id=? AND name=? AND product_key=? ON CONFLICT(comparison_id,variant) DO NOTHING",body.comparison_id,link.link_id,current,body.comparison_id,body.name.trim(),link.product_key),
  db.stmt('INSERT INTO ad_comparison_variant_names(variant_id,revision,display_name,changed_at) SELECT variant_id,0,display_name,registered_at FROM ad_comparison_variants WHERE comparison_id=? AND variant_id=? ON CONFLICT(variant_id,revision) DO NOTHING',body.comparison_id,body.comparison_id),
 ]);
 const result=await comparisonRecord(db,body.comparison_id);
 const baseline=(await db.rows("SELECT * FROM ad_comparison_variants WHERE comparison_id=? AND variant='human'",body.comparison_id))[0];
 if(result.name!==body.name.trim()||baseline?.link_id!==link.link_id)fault(409,'다른 요청으로 비교 실험이 먼저 저장됐습니다.');return result;
}
export async function registerComparisonVariant(db,env,id,body,current=now()){
 comparisonObject(body,['variant','tracking_url','display_name']);const experiment=await comparisonRecord(db,id);
 const legacy=comparisonSlots.slice(0,5).includes(body.variant);
 if(!legacy&&!(typeof body.variant==='string'&&/^custom_[a-f0-9]{32}$/.test(body.variant)))fault(422,'문안 추가 요청을 확인해 주세요.');
 const displayName=comparisonDisplayName(body.display_name??(legacy?body.variant:undefined)),nameKey=comparisonNameKey(displayName);
 const link=await comparisonSource(db,comparisonLinkId(env,body.tracking_url));
 if(legacy&&link.source_kind!=='ai')fault(422,'이 칸에는 AI 문안의 고유 추적 링크를 입력해 주세요.');
 if(link.product_key!==experiment.product_key)fault(422,'Baseline과 같은 상품의 추적 링크를 등록해 주세요.');
 const rows=await db.rows('SELECT * FROM ad_comparison_variants WHERE comparison_id=?',id);
 const same=rows.find(r=>r.variant===body.variant);
 if(same){if(same.link_id!==link.link_id)fault(409,'이미 등록한 문안의 링크는 바꾸지 않습니다. 새 문안으로 추가해 주세요.');return same;}
 if(rows.some(r=>r.link_id===link.link_id))fault(409,'같은 실험에는 동일한 추적 링크를 두 번 등록할 수 없습니다.');
 if(rows.some(r=>comparisonNameKey(comparisonEntryName(r))===nameKey))fault(409,'이 비교 실험에 같은 문안 이름이 있습니다. 다른 이름을 입력해 주세요.');
 const variantId=crypto.randomUUID().replaceAll('-','');
 try{await db.db.batch([
  db.stmt('INSERT INTO ad_comparison_variants(variant_id,comparison_id,variant,link_id,source_kind,registered_at,display_name,name_key) VALUES(?,?,?,?,?,?,?,?)',variantId,id,body.variant,link.link_id,link.source_kind,current,displayName,nameKey),
  db.stmt('INSERT INTO ad_comparison_variant_names(variant_id,revision,display_name,changed_at) VALUES(?,0,?,?)',variantId,displayName,current),
 ]);}
 catch{fault(409,'등록 상태가 변경됐습니다. 새로 조회해 주세요.');}
 return (await db.rows('SELECT * FROM ad_comparison_variants WHERE comparison_id=? AND variant=?',id,body.variant))[0];
}
export async function renameComparisonVariant(db,id,variantId,body,current=now()){
 comparisonObject(body,['display_name','expected_revision']);await comparisonRecord(db,id);
 if(!comparisonId(variantId)||!Number.isSafeInteger(body.expected_revision)||body.expected_revision<0)fault(422,'문안 이름 수정 요청을 확인해 주세요.');
 const name=comparisonDisplayName(body.display_name),key=comparisonNameKey(name);
 const rows=await db.rows('SELECT * FROM ad_comparison_variants WHERE comparison_id=?',id),row=rows.find(r=>r.variant_id===variantId);
 if(!row)fault(404,'이름을 수정할 문안을 찾을 수 없습니다.');
 if(row.name_revision===body.expected_revision+1&&comparisonEntryName(row)===name)return row;
 if(row.name_revision!==body.expected_revision)fault(409,'다른 창에서 이름이 변경됐습니다. 새로 조회해 주세요.');
 if(comparisonEntryName(row)===name)return row;
 if(rows.some(r=>r.variant_id!==variantId&&comparisonNameKey(comparisonEntryName(r))===key))fault(409,'이 비교 실험에 같은 문안 이름이 있습니다. 다른 이름을 입력해 주세요.');
 try{await db.db.batch([
  db.stmt('UPDATE ad_comparison_variants SET display_name=?,name_key=?,name_revision=name_revision+1 WHERE variant_id=? AND comparison_id=? AND name_revision=?',name,key,variantId,id,body.expected_revision),
  db.stmt('INSERT INTO ad_comparison_variant_names(variant_id,revision,display_name,changed_at) SELECT variant_id,name_revision,display_name,? FROM ad_comparison_variants WHERE variant_id=? AND comparison_id=? AND name_revision=? AND display_name=? ON CONFLICT(variant_id,revision) DO NOTHING',current,variantId,id,body.expected_revision+1,name),
 ]);}catch{fault(409,'등록 상태가 변경됐습니다. 새로 조회해 주세요.');}
 const saved=(await db.rows('SELECT * FROM ad_comparison_variants WHERE variant_id=? AND comparison_id=?',variantId,id))[0];
 if(saved?.name_revision!==body.expected_revision+1||saved.display_name!==name)fault(409,'다른 창에서 이름이 먼저 변경됐습니다. 새로 조회해 주세요.');
 return saved;
}
// An independent experiment counter accepts registered drafts without inventing a publication.
// The original baseline/AI counters, activation rules and reset epochs remain intact.
export async function recordComparisonRequest(db,env,request,id,time,helpers){
 try{
  const variants=await db.rows('SELECT v.* FROM ad_comparison_variants v JOIN ad_comparisons c ON c.comparison_id=v.comparison_id WHERE v.link_id=? AND c.store_id=?',id,'imwood');
  if(!variants.length)return;
  const link=await comparisonSource(db,id);
  for(const v of variants){
   const comparable={...link,status:'active',publication_id:'comparison:'+v.variant_id,published_at:v.registered_at};
   let kind=helpers.requestClass(request,comparable,time);
   if(kind==='candidate'&&(!env.CMO_TRACKING_SECRET||env.CMO_TRACKING_SECRET.length<32))kind='unmeasurable';
   const token=kind==='candidate'?await helpers.dedupToken(request,comparable,env.CMO_TRACKING_SECRET,time):null;
   const statements=[db.stmt('INSERT INTO ad_comparison_daily(variant_id,date,requests,excluded,unmeasurable,updated_at) VALUES(?,?,1,?,?,?) ON CONFLICT(variant_id,date) DO UPDATE SET requests=requests+1,excluded=excluded+excluded.excluded,unmeasurable=unmeasurable+excluded.unmeasurable,updated_at=excluded.updated_at',v.variant_id,comparisonDay(time),kind==='candidate'?0:1,kind==='unmeasurable'?1:0,time)];
   if(token){statements.push(db.stmt('INSERT OR IGNORE INTO tracking_dedup(token,expires_at) VALUES(?,?)',token,new Date(Date.parse(time)+3600000).toISOString()));statements.push(db.stmt('UPDATE ad_comparison_daily SET qualified_clicks=qualified_clicks+CASE WHEN changes()=1 THEN 1 ELSE 0 END,repeats=repeats+CASE WHEN changes()=0 THEN 1 ELSE 0 END WHERE variant_id=? AND date=?',v.variant_id,comparisonDay(time)));}
   await db.db.batch(statements);
  }
 }catch{/* A missing migration or failed counter must never break a product redirect. */}
}
export async function saveComparisonAds(db,id,body,current=now()){
 comparisonObject(body,['variant','date','impressions','ad_link_clicks','expected_revision']);await comparisonRecord(db,id);
 const v=(await db.rows('SELECT * FROM ad_comparison_variants WHERE comparison_id=? AND variant=?',id,body.variant))[0];
 if(!v)fault(404,'먼저 해당 문안의 추적 링크를 등록해 주세요.');
 if(!comparisonDate(body.date)||body.date<comparisonDay(v.registered_at)||body.date>comparisonDay(current))fault(422,'링크 등록일부터 오늘까지의 광고 날짜를 입력해 주세요.');
 if(![body.impressions,body.ad_link_clicks,body.expected_revision].every(n=>Number.isSafeInteger(n)&&n>=0)||body.impressions>1000000000||body.ad_link_clicks>body.impressions)fault(422,'노출 수와 광고 링크 클릭 수를 확인해 주세요.');
 const previous=(await db.rows('SELECT * FROM ad_comparison_ads WHERE variant_id=? AND date=?',v.variant_id,body.date))[0];
 if(previous?.impressions===body.impressions&&previous?.ad_link_clicks===body.ad_link_clicks&&[previous.revision,previous.revision-1].includes(body.expected_revision))return previous;
 if((previous?.revision||0)!==body.expected_revision)fault(409,'다른 창에서 광고 지표가 수정됐습니다. 새로 조회해 주세요.');
 const revision=body.expected_revision+1;
 await db.db.batch([
  db.stmt('INSERT INTO ad_comparison_ads(variant_id,date,impressions,ad_link_clicks,revision,updated_at) VALUES(?,?,?,?,1,?) ON CONFLICT(variant_id,date) DO UPDATE SET impressions=excluded.impressions,ad_link_clicks=excluded.ad_link_clicks,revision=revision+1,updated_at=excluded.updated_at WHERE revision=?',v.variant_id,body.date,body.impressions,body.ad_link_clicks,current,body.expected_revision),
  db.stmt('INSERT INTO ad_comparison_ad_history(variant_id,date,revision,impressions,ad_link_clicks,recorded_at) SELECT variant_id,date,revision,impressions,ad_link_clicks,updated_at FROM ad_comparison_ads WHERE variant_id=? AND date=? AND revision=? AND impressions=? AND ad_link_clicks=? ON CONFLICT(variant_id,date,revision) DO NOTHING',v.variant_id,body.date,revision,body.impressions,body.ad_link_clicks),
 ]);
 const saved=(await db.rows('SELECT * FROM ad_comparison_ads WHERE variant_id=? AND date=?',v.variant_id,body.date))[0];
 if(saved?.revision!==revision||saved.impressions!==body.impressions||saved.ad_link_clicks!==body.ad_link_clicks)fault(409,'다른 창에서 지표가 먼저 수정됐습니다. 새로 조회해 주세요.');return saved;
}
export async function comparisonSummary(db,env,id,{from,to}={},current=now()){
 const experiment=await comparisonRecord(db,id),window=comparisonWindow(from,to,current);
 const variants=await db.rows("SELECT v.*,CASE WHEN v.source_kind='ai' THEN t.status ELSE h.status END AS source_status FROM ad_comparison_variants v LEFT JOIN tracking_links t ON t.link_id=v.link_id AND t.store_id='imwood' LEFT JOIN human_baseline_links h ON h.link_id=v.link_id AND h.store_id='imwood' WHERE v.comparison_id=? ORDER BY v.registered_at,v.variant_id",id),items=[];
 const allDaily=await db.rows('SELECT d.* FROM ad_comparison_daily d JOIN ad_comparison_variants v ON v.variant_id=d.variant_id WHERE v.comparison_id=? AND d.date>=? AND d.date<=? ORDER BY d.date',id,window.from,window.to);
 const allAds=await db.rows('SELECT a.* FROM ad_comparison_ads a JOIN ad_comparison_variants v ON v.variant_id=a.variant_id WHERE v.comparison_id=? AND a.date>=? AND a.date<=? ORDER BY a.date',id,window.from,window.to);
 const nameHistory=await db.rows('SELECT n.* FROM ad_comparison_variant_names n JOIN ad_comparison_variants v ON v.variant_id=n.variant_id WHERE v.comparison_id=? ORDER BY n.revision',id);
 const slots=[...comparisonSlots.slice(0,5),...variants.filter(v=>!comparisonSlots.includes(v.variant)).map(v=>v.variant),'human'];
 for(const slot of slots){
  const v=variants.find(r=>r.variant===slot);
  if(!v){items.push({variant:slot,registered:false});continue;}
  const daily=allDaily.filter(r=>r.variant_id===v.variant_id),ads=allAds.filter(r=>r.variant_id===v.variant_id);
  const totals=daily.reduce((o,r)=>({clicks:o.clicks+r.qualified_clicks,excluded:o.excluded+r.excluded,repeats:o.repeats+r.repeats,unmeasurable:o.unmeasurable+r.unmeasurable}),{clicks:0,excluded:0,repeats:0,unmeasurable:0});
  const impressions=ads.reduce((n,r)=>n+r.impressions,0),adClicks=ads.reduce((n,r)=>n+r.ad_link_clicks,0);
  items.push({...v,display_name:comparisonEntryName(v),is_baseline:v.variant==='human',name_history:nameHistory.filter(r=>r.variant_id===v.variant_id),registered:true,url:new URL(env.CMO_PUBLIC_ORIGIN).origin+'/r/'+v.link_id,source_status:v.source_status||'unavailable',...totals,daily,ads,impressions:ads.length?impressions:null,ad_link_clicks:ads.length?adClicks:null,ad_ctr:impressions>0?adClicks/impressions*100:null,ad_days:ads.length});
 }
 const base=items.find(r=>r.variant==='human');
 for(const item of items){item.ctr_comparable=!!(item.ad_ctr!=null&&base?.ad_ctr!=null&&JSON.stringify(item.ads.map(r=>r.date))===JSON.stringify(base.ads.map(r=>r.date)));item.ctr_difference_pp=item.ctr_comparable?item.ad_ctr-base.ad_ctr:null;}
 return {...experiment,...window,items,measurement:'등록 시점부터의 별도 비교 집계. 과거 클릭은 합산하지 않으며 기존 AI·Baseline 집계와 초기화 이력은 유지합니다.',ctr_basis:'입력한 일별 광고 링크 클릭 수 ÷ 같은 날짜의 광고 노출 수 × 100. 추적 링크 유효 클릭 수와는 별도입니다.'};
}
export async function comparisonRoute(db,env,path,method,body,query){
 if(!path.length){if(method==='GET')return comparisonList(db,env);if(method==='POST')return createComparison(db,env,body);}
 if(path.length===1&&method==='GET')return comparisonSummary(db,env,path[0],{from:query.get('from'),to:query.get('to')});
 if(path.length===2&&path[1]==='variants'&&method==='POST')return registerComparisonVariant(db,env,path[0],body);
 if(path.length===4&&path[1]==='variants'&&path[3]==='name'&&method==='POST')return renameComparisonVariant(db,path[0],path[2],body);
 if(path.length===2&&path[1]==='ads'&&method==='POST')return saveComparisonAds(db,path[0],body);
 fault(404,'광고 문안 비교 경로를 확인해 주세요.');
}
