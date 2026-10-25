const CHANNELS=['blog','threads','x','daangn'];
const LEVELS=['curated_example','owner_reported','platform_guidance','platform_reported_case','first_party_format','operator_reported_case'];
export const STYLE_SAFETY='작성 규격은 말투·구조·선택 정보의 참고이며 상품 사실이 아닙니다. 사례 브랜드·상품·혜택·성과 수치를 현재 상품 문구로 옮기지 않습니다. 사실 주장은 facts만 근거로 삼습니다. 타 채널·타 제품군 규칙의 적용은 편집 가설이며 성공 보장이 아닙니다. 실제 후기나 제작자의 경험을 꾸미지 않고, brand_style을 우선합니다. 구조의 각 단계는 확보한 자료와 목적에 맞게 합치거나 생략할 수 있습니다. 검토는 형식적으로 모든 단계를 넣었는지가 아니라 독자가 구체적으로 이해하고 선택할 수 있는지 확인합니다.';
export function excerptCatalog(facts){
 return Object.entries(facts).flatMap(([source_ref,value])=>typeof value==='string'?value.split(/\r?\n/).filter(line=>line.replace(/[\s\u200b\ufeff]/g,'')).map(source_quote=>({source_ref,source_quote})):[]);
}
const strings=(v,n=12,max=600)=>Array.isArray(v)&&v.length<=n&&v.every(s=>typeof s==='string'&&s.trim()&&s.length<=max);
const text=(v,max=1000)=>typeof v==='string'&&v.trim()&&v.length<=max;
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join()===keys.sort().join();
export function validateStylePlaybook(v){
 const fail=()=>{throw Error('채널·제품군 작성 규격의 필드·출처·참조를 확인하세요');};
 if(!exact(v,['version','reviewed_at','scope','guardrails','sources','cases','channels','product_groups','evaluation'])||JSON.stringify(v).length>60000||!text(v.version,80)||!/^\d{4}-\d{2}-\d{2}$/.test(v.reviewed_at)||!text(v.scope)||!strings(v.guardrails)||!strings(v.evaluation))fail();
 if(!Array.isArray(v.sources)||v.sources.length>40||!Array.isArray(v.cases)||v.cases.length>40||!Array.isArray(v.product_groups)||!v.product_groups.length||v.product_groups.length>20)fail();
 const sources=new Set(),cases=new Set(),groups=new Set();
 for(const s of v.sources){if(!exact(s,['id','title','url','publisher','channel','evidence_level','reported_outcome','limitations'])||!text(s.id,40)||sources.has(s.id)||!text(s.title,200)||!text(s.publisher,100)||!text(s.channel,40)||!LEVELS.includes(s.evidence_level)||!(s.reported_outcome===null||text(s.reported_outcome,600))||!text(s.limitations,1000))fail();try{const u=new URL(s.url);if(u.protocol!=='https:'||u.username||u.password)fail();}catch{fail();}sources.add(s.id);}
 for(const c of v.cases){if(!exact(c,['id','source_ids','observed_channel','product_families','observed_pattern','tone','transfer_rule','not_transfer'])||!text(c.id,40)||cases.has(c.id)||!strings(c.source_ids)||c.source_ids.some(id=>!sources.has(id))||!text(c.observed_channel,40)||!strings(c.product_families)||['observed_pattern','tone','transfer_rule','not_transfer'].some(k=>!text(c[k])))fail();cases.add(c.id);}
 if(!exact(v.channels,CHANNELS))fail();
 for(const [key,c] of Object.entries(v.channels)){
  if(!exact(Object.fromEntries(Object.entries(c).filter(([k])=>k!=='editorial')),['label','evidence_status','source_case_ids','source_ids','tone','structure','avoid','review_checks'])||!text(c.label,100)||!text(c.evidence_status)||!strings(c.source_case_ids)||c.source_case_ids.some(id=>!cases.has(id))||!strings(c.source_ids)||c.source_ids.some(id=>!sources.has(id))||['tone','structure','avoid','review_checks'].some(k=>!strings(c[k])))fail();
  if(c.editorial!==undefined){const e=c.editorial;if(!['blog','daangn'].includes(key)||!exact(Object.fromEntries(Object.entries(e).filter(([k])=>!['banned_register','min_paragraphs'].includes(k))),['version','title_max_chars','body_max_chars','banned_openings','writing_jobs','review_checks'])||!text(e.version,80)||!Number.isInteger(e.title_max_chars)||e.title_max_chars<15||e.title_max_chars>100||!Number.isInteger(e.body_max_chars)||e.body_max_chars<150||e.body_max_chars>3000||!strings(e.banned_openings,12,100)||!strings(e.writing_jobs)||!strings(e.review_checks))fail();if(e.banned_register!==undefined&&!strings(e.banned_register,20,100))fail();if(e.min_paragraphs!==undefined&&(!Number.isInteger(e.min_paragraphs)||e.min_paragraphs<1||e.min_paragraphs>5))fail();}
 }
 for(const g of v.product_groups){if(!exact(g,['id','label','match_terms','focus','avoid','source_case_ids','adaptation_status'])||!text(g.id,40)||groups.has(g.id)||!text(g.label,100)||!strings(g.match_terms,12,60)||!strings(g.focus)||!strings(g.avoid)||!strings(g.source_case_ids)||g.source_case_ids.some(id=>!cases.has(id))||!text(g.adaptation_status))fail();groups.add(g.id);}
 if(v.product_groups.at(-1).id!=='general'||v.product_groups.at(-1).match_terms.length||v.product_groups.slice(0,-1).some(g=>!g.match_terms.length))fail();
 return v;
}
export function selectedStyle(input,policy){
 const book=policy.style_playbook;if(!book)return null;
 const channel=book.channels[input.brief.channel];if(!channel)return null;
 // Only the selected product name is a classification signal, never brand or gifts.
 const name=String(input.facts.product_name||'').normalize('NFKC').replace(/\s/g,'');
 const group=book.product_groups.find(g=>g.match_terms.some(t=>name.includes(t.normalize('NFKC').replace(/\s/g,''))))||book.product_groups.at(-1);
 const ids=[...new Set([...channel.source_case_ids,...group.source_case_ids].flatMap(id=>book.cases.find(c=>c.id===id)?.source_ids||[]).concat(channel.source_ids))];
 return {version:book.version,channel:input.brief.channel,...channel,product_group:{id:group.id,label:group.label,focus:group.focus,avoid:group.avoid,adaptation_status:group.adaptation_status},guardrails:book.guardrails,source_refs:ids.map(id=>{const s=book.sources.find(s=>s.id===id);return {source_id:id,url:s.url,evidence_level:s.evidence_level,observed_channel:s.channel};})};
}
