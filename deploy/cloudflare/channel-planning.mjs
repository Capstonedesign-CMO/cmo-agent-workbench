// Operational pilot thresholds, not a statistical significance test.
export const CHANNEL_COMPARISON_POLICY=Object.freeze({version:'matched-posts-1',window_days:7,max_publish_gap_days:7,min_matched_posts:3,min_combined_clicks:20,min_advantage_percent:20});
export const CHANNEL_LABELS={blog:'네이버 블로그',threads:'Threads',x:'X',daangn:'당근'};
const date=t=>new Date(t).toLocaleDateString('sv-SE',{timeZone:'Asia/Seoul'});
const stamp=t=>Date.parse(t+'T00:00:00Z');
const cohort=i=>i.brief?.goal?JSON.stringify([i.product_id,i.brief.goal,i.brief.audience||'',i.brief.focus||'',i.brief.offer_confirmed?i.brief.verified_offer||'':'']):null;
const metric=(label,value,unit,ref)=>({label,previous:null,recent:value==null?null:String(value),unit,status:value==null?'partial':'complete',evidence_refs:ref?[ref]:[]});
export function compareChannels(items,productId,current=new Date().toISOString(),policy=CHANNEL_COMPARISON_POLICY){
 const evidence='E_CHANNEL_COMPARISON_'+(productId||'store'),same=items.filter(i=>i.product_id===productId),excluded={unfinished:0,late_tracking:0,missing_brief:0,unmeasurable:0};
 const eligible=same.filter(i=>{
  if(!cohort(i)){excluded.missing_brief++;return false;}
  if(date(i.measurement_started_at)>date(i.published_at)){excluded.late_tracking++;return false;}
  if(date(current)<=i.period.before_end){excluded.unfinished++;return false;}
  if(i.metric.previous==null){excluded.unmeasurable++;return false;}
  return true;
 });
 const names=Object.keys(CHANNEL_LABELS),pairs={};
 for(let a=0;a<names.length;a++)for(let b=a+1;b<names.length;b++){
  const left=eligible.filter(i=>i.channel===names[a]),right=eligible.filter(i=>i.channel===names[b]);
  const candidates=left.flatMap(l=>right.filter(r=>cohort(l)===cohort(r)&&Math.abs(stamp(date(l.published_at))-stamp(date(r.published_at)))<=policy.max_publish_gap_days*86400000).map(r=>({l,r,gap:Math.abs(Date.parse(l.published_at)-Date.parse(r.published_at))})));
  candidates.sort((x,y)=>x.gap-y.gap||x.l.link_id.localeCompare(y.l.link_id)||x.r.link_id.localeCompare(y.r.link_id));
  const used=new Set(),matched=[];for(const c of candidates)if(!used.has(c.l.link_id)&&!used.has(c.r.link_id)){used.add(c.l.link_id);used.add(c.r.link_id);matched.push(c);}
  if(!matched.length)continue;
  const n=matched.length,sum=side=>matched.reduce((v,p)=>v+Number(p[side].metric.previous),0),l=sum('l'),r=sum('r');
  const strong=n>=policy.min_matched_posts&&l+r>=policy.min_combined_clicks&&Math.abs(l-r)*100>=Math.min(l,r)*policy.min_advantage_percent&&l!==r;
  const key=names[a]+'__'+names[b],winner=strong?(l>r?names[a]:names[b]):null;
  pairs[key]={channels:[names[a],names[b]],status:strong?'pilot_priority':'more_data',priority_channel:winner,metrics:Object.fromEntries([[names[a],l],[names[b],r]].map(([name,total])=>[name,{posts:metric('비교 게시물',n,'개',evidence),clicks:metric('첫 일주일 링크 클릭',total,'회',evidence),clicks_per_post:metric('게시물당 첫 일주일 클릭',(total/n).toFixed(6),'회/게시물',evidence)}])),matched:matched.map(p=>({left:p.l.link_id,right:p.r.link_id})),publish_range:{start:matched.map(p=>date(p.l.published_at)<date(p.r.published_at)?date(p.l.published_at):date(p.r.published_at)).sort()[0],end:matched.map(p=>date(p.l.published_at)>date(p.r.published_at)?date(p.l.published_at):date(p.r.published_at)).sort().at(-1)}};
 }
 const votes=Object.values(pairs).filter(p=>p.priority_channel),winners=[...new Set(votes.map(p=>p.priority_channel))];
 const priority=winners.length===1?winners[0]:null,opponent=priority?votes[0].channels.find(c=>c!==priority):null;
 const tested=[...new Set(same.map(i=>i.channel))].filter(c=>names.includes(c));
 const testChannels=priority?[priority,opponent]:tested.length>=2?tested.slice(0,2):tested.length?[tested[0],tested[0]==='blog'?'threads':'blog']:['blog','threads'];
 return {version:policy.version,product_id:productId,policy,pairs,excluded,status:priority?'pilot_priority':winners.length>1?'mixed':'more_data',priority_channel:priority,test_channels:testChannels,evidence_ref:evidence,
  next_test:{metric:metric('게시물당 첫 일주일 추적 링크 클릭',null,'회/게시물',null),window_days:policy.window_days,check_after_publish_days:policy.window_days+1,comparison:'같은 상품·목적·대상·판매 포인트·혜택으로 비슷한 시점에 같은 수의 글을 게시',change:'첫 문장의 소구점만 바꾸고 가격·혜택·추가 광고는 유지',check:'각 글의 게시 다음 날부터 일주일 관측 후 게시 후 여덟째 날 확인'},
  interpretation:priority?'짝지은 게시물에서 링크 반응이 더 나은 채널을 다음 소규모 시험의 우선 후보로 선정':'현재 자료로 집중 채널을 확정하지 않고 같은 조건의 소규모 시험을 제안',
  limits:['노출수·작성 비용·유료 부스팅과 채널 이용자 차이를 통제하지 못함. 채널 자체의 우월성이나 통계적 유의성을 뜻하지 않음.','링크 클릭은 방문자·구매·매출 기여도가 아님. 이 결과만으로 유료 광고비를 이동하지 않음.','최근 등록 게시물 최대 백 건 안에서 비교. 알려지지 않은 봇·기록 실패는 남을 수 있음.']};
}
export const CHANNEL_DECISION_GUIDANCE='\n채널 문구 시험은 제목 또는 첫 문장처럼 작은 수정 범위만 작성합니다. 신규 문구에는 가격·규격·할인 수치를 반복하지 말고 확인된 비수치 상품 사실로 완성하세요. sale_status=SALE은 판매 중이지 할인 중이 아닙니다. 숫자 관측을 작성하면 observation.context_refs 배열에 numeric_claims의 각 metric_ref를 개별로 모두 추가해야 합니다. 예를 들어 두 채널을 인용하면 /analysis/channel_response/comparison/pairs/blog__threads/metrics/blog/clicks_per_post 와 /analysis/channel_response/comparison/pairs/blog__threads/metrics/threads/clicks_per_post 를 모두 넣습니다. 수치 오류 재작성에서 제안 문구나 비교 근거를 불필요하게 바꾸지 마세요.\n채널 판단: analysis.channel_response.comparison은 코드가 같은 상품·목적·대상·판매 포인트·혜택 및 비슷한 게시 시점의 글을 짝지어 각 글의 게시 다음 날부터 같은 일주일 관측 기간과 같은 게시물 수로 계산한 결과입니다. 누적 클릭 순위 대신 pairs의 metrics.clicks_per_post를 근거로 쓰세요. pilot_priority는 소규모 다음 시험의 우선 후보이며 최적 채널·통계적으로 검증된 성과·매출 기여도가 아닙니다. more_data 또는 mixed이면 최적 채널을 확정하지 말고 test_channels에서 같은 조건의 소규모 비교 시험을 제안하세요. CREATE_CHANNEL_CONTENT는 선택한 채널의 작성 화면과 제목/첫 문장 등 적용 위치를 target에 명시하고, 확인된 상품 사실로 붙여 넣을 완성 문구를 replacement_text에 써야 합니다. 문안 점검으로 끝내지 마세요. context_refs에 /analysis/channel_response/comparison을 넣고 follow_up_metric_refs에 /analysis/channel_response/comparison/next_test/metric을 넣으세요. steps에는 동일 상품·목적·대상·혜택·글 수·비슷한 게시 시점 유지, 첫 문장만 변경, 추적 링크로 게시 기록을 남기는 방법을 적으세요. 완료는 게시 URL·문안 버전·실제 게시일·가격/혜택/추가 광고 변경 여부를 기록하는 것입니다. next_test.check에 따라 게시 이후 확인하며 현재 클릭이 다음 시험의 기준값인 것처럼 만들지 않습니다. 미확보 노출수로 CTR·구매 전환율을 계산하지 마세요. 유료 광고는 플랫폼·유형·같은 기간의 비용과 귀속 확인된 전환/매출 기준으로 별도 판단합니다. 콘텐츠 클릭으로 광고 예산 증가/채널 이동이나 매출 기여도를 확정하지 마세요. 수치 주장의 metric_ref는 지표 객체까지의 경로입니다. 예: /analysis/channel_response/comparison/pairs/blog__threads/metrics/blog/clicks_per_post (끝에 /recent를 붙이지 않음), field=recent, value와 unit은 객체 값을 그대로 복사하고 observation.context_refs에도 같은 지표 경로를 넣습니다. 기존 문구를 고치는 경우만 실제 원문과 current_text_ref를 함께 넣습니다. 새 채널 문구는 current_text와 current_text_ref를 모두 null로 둡니다. record_fields에 실제 게시일(published_at)을 명시합니다. 수치 주장은 pairs 아래 실제 지표 경로 및 evidence_ref에 연결하고 날짜·횟수는 자유 문장에 숫자로 넣지 않습니다.';
export function checkChannelClaims(result,ctx,issue){
 const c=ctx.analysis?.channel_response?.comparison;if(!c||result.type!=='proposals')return;
 for(const [i,p] of result.proposals.entries()){
  const path='/result/proposals/'+i,plan=p.execution_plan;
  if(p.action_code!=='CREATE_CHANNEL_CONTENT')continue;
  if(!p.context_refs?.some(ref=>ref==='/analysis/channel_response/comparison'||ref.startsWith('/analysis/channel_response/comparison/')))issue('UNKNOWN_REFERENCE',path+'/context_refs','같은 조건의 채널 비교 근거가 필요합니다');
  if(plan?.mode!=='change'||!plan.replacement_text?.trim())issue('MISSING_CONDITION',path+'/execution_plan/replacement_text','채널 작성 화면에 바로 붙일 완성 문구가 필요합니다');
  const chosen=c.test_channels.filter(k=>(plan?.target||'').includes(CHANNEL_LABELS[k])||(k==='blog'&&/블로그/.test(plan?.target||''))||(k==='threads'&&/스레드/.test(plan?.target||'')));
  if(!chosen.length)issue('MISSING_CONDITION',path+'/execution_plan/target','시험 후보 채널과 제목·본문 등 구체적 작성 위치를 지정하세요');
  if(!/제목|본문|첫\s*문장|도입|게시글|포스팅/.test(plan?.target||''))issue('MISSING_CONDITION',path+'/execution_plan/target','채널 안에서 문구를 적용할 위치가 필요합니다');
  if(!plan?.follow_up_metric_refs?.includes('/analysis/channel_response/comparison/next_test/metric'))issue('MISSING_CONDITION',path+'/execution_plan/follow_up_metric_refs','게시 후 같은 일주일의 게시물당 링크 클릭을 다음 확인 지표로 연결하세요');
  const text=[p.reason,p.intended_outcome,...(p.steps||[])].join(' ');
  if(/최적\s*채널|통계적으로\s*(?:유의|검증)|매출\s*기여.*(?:확정|증명)/.test(text)&&!/(?:아니|못|확정하지|검증되지)/.test(text))issue('UNSUPPORTED_FACT',path,'관측 클릭 비교는 최적 채널이나 매출 기여도를 증명하지 않습니다');
  if((plan?.record_fields||[]).length&&!/(?:게시|발행).*(?:날|일|시점)|published_at|posted_at|publish_date/.test(plan.record_fields.join(' ')))issue('MISSING_CONDITION',path+'/execution_plan/record_fields','다음 확인 기간을 정할 실제 게시일을 기록해야 합니다');
 }
}
