// Read-only presentation of source facts and test directions, never a sales forecast.
const labels={blog:'네이버 블로그',threads:'Threads',x:'X',daangn:'당근'};
const compact=s=>String(s||'').replace(/[\u200b-\u200d\ufeff]/g,'').replace(/\s+/g,' ').trim();
const definitions=[
 {id:'occasion',label:'기념일·신앙 선물',match:/첫영성체|세례|견진|성탄|결혼|답례|집들이/,meaning:'선물을 찾는 사람에게 어떤 날, 누구에게 줄 물건인지 먼저 보여줄 수 있어요. 실제로 그 이유로 샀는지는 아직 확인하지 않았어요.'},
 {id:'craft',label:'제작 이야기',match:/수작업|수제|손으로|깎고|작가|장인/,meaning:'작가와 만드는 과정이 다른 상품과 비교할 점이에요. 가격만 보여주기보다 어떻게 만드는지 함께 설명할 수 있어요. 이것 때문에 더 비싸게 살지는 아직 알 수 없어요.'},
 {id:'material',label:'소재·질감',match:/원목|월넛|호두나무|참나무|목각|나무|가죽|린넨|도자기/,meaning:'사진과 설명에 나오는 소재·질감을 함께 보여줘요. 모양이 비슷한 상품과 무엇이 다른지 고르는 데 도움이 될 수 있어요.'},
 {id:'place',label:'사용하는 장소',match:/차량|탁상|책상|침실|거실|주방|수납/,meaning:'어디에 두고 쓰는 물건인지 보여줄 수 있어요. 크기와 설치 방법이 원문에 있다면 함께 알려줘야 놓을 자리에 맞는지 고르기 쉬워요.'}
];
const scenarios=[
 {id:'communion',match:/첫영성체/,title:'첫영성체 선물을 찾을 때',phrase:'첫영성체 선물',reason:'상품에 적힌 선물 용도를 소개 앞에 배치해요.'},
 {id:'baptism',match:/세례/,title:'세례를 기념할 선물을 찾을 때',phrase:'세례 기념 선물',reason:'기념할 날과 상품의 쓰임을 함께 전달해요.'},
 {id:'car',match:/차량용|차량/,title:'차량에 둘 물건을 찾을 때',phrase:'차량에서 사용하는 상품',reason:'설치·사용 모습이 확보돼 있다면 그 장면부터 보여줘요.'},
 {id:'desk',match:/탁상용|책상|탁상/,title:'책상 곁에 둘 물건을 찾을 때',phrase:'책상 곁에 두는 상품',reason:'놓을 위치가 드러나는 사용 사진과 설명을 앞에 보여줘요.'},
 {id:'house',match:/집들이/,title:'집들이 선물을 고를 때',phrase:'집들이 선물',reason:'선물 용도와 실제로 쓰는 장소를 함께 소개해요.'},
 {id:'storage',match:/수납/,title:'수납할 물건을 찾을 때',phrase:'수납에 사용하는 상품',reason:'무엇을 담는지와 크기를 확인할 수 있는 설명을 앞에 보여줘요.'}
];
export function buildProductStory(ctx,{input=null,run=null,visual=null}={}){
 const p=ctx.product||{},primaryText=(p.detail_text||'').split(/리뷰\s*이벤트|리뷰이벤트|교황|봉헌/)[0],sources=[{ref:'/product/name',label:'상품명',text:compact(p.name)},{ref:'/product/detail_text',label:'상세설명',text:compact(primaryText)}].filter(s=>s.text);
 const evidenceFor=regex=>{const source=sources.find(s=>regex.test(s.text));if(!source)return null;const match=source.text.match(regex),start=Math.max(0,match.index-35);if(/(?:이|가)?\s*(?:아닌|아니|없)/.test(source.text.slice(match.index+match[0].length,match.index+match[0].length+12)))return null;return {term:match[0],context_ref:source.ref,source_label:source.label,quote:source.text.slice(start,Math.min(source.text.length,match.index+match[0].length+80))};};
 const features=definitions.flatMap(d=>{const evidence=evidenceFor(d.match);return evidence?[{id:d.id,label:d.label,meaning:d.meaning,evidence}]:[];});
 const name=sources.find(s=>s.ref==='/product/name')?.text||'';
 // Occasion candidates use the product name, not shared review/giveaway paragraphs.
 const uses=scenarios.filter(s=>s.match.test(name)).slice(0,3).map(s=>({id:s.id,title:s.title,phrase:s.phrase,reason:s.reason,evidence:evidenceFor(s.match),status:'test_direction'}));
 if(!uses.length&&name)uses.push({id:'use',title:'이 상품의 쓰임을 비교하며 고를 때',phrase:'상품의 쓰임',reason:'확보한 상품명과 상세설명에서 실제 용도를 먼저 보여줘요.',evidence:{context_ref:'/product/name',source_label:'상품명',quote:name},status:'test_direction'});
 const comparison=ctx.analysis?.channel_response?.comparison;
 const priority=comparison?.priority_channel||null;
 const channels=[
  {id:'store',label:'스마트스토어',basis:'상품 정보를 찾는 자리',reason:'구매 전에 읽는 상품명·상세설명에 용도와 특징이 드러나게 소개해요.',placement:'상세설명 상단 · 상품의 용도와 특징 소개 문단',format:'구매 용도 → 원문에 있는 상품 특징',metric:'변경 후 같은 기간의 최초 주문 수량',measurement_note:'주문 변화는 관측할 수 있지만 문구의 효과로 단정할 수 없어요.'},
  {id:'blog',label:labels.blog,basis:priority==='blog'?'비교된 링크 반응으로 고른 시험 후보':'설명할 소재를 기준으로 고른 시험 후보',reason:'제작 이야기·소재·사용 장면을 사진과 긴 설명으로 풀어볼 수 있어요.',placement:'블로그 글 제목 · 도입부 · 사용 장면 사진 설명',format:'어떤 선물/쓰임인가 → 소재·제작 이야기 → 실제 사용 모습',metric:'게시 후 첫 일주일의 추적 링크 클릭',measurement_note:'읽은 사람 수·구매 전환은 별도 자료가 필요해요.'},
  {id:'threads',label:labels.threads,basis:priority==='threads'?'비교된 링크 반응으로 고른 시험 후보':'짧은 소개 형식을 기준으로 고른 시험 후보',reason:'상품 특징 하나와 구매 용도 하나를 짧은 글로 소개하는 작은 시험이에요.',placement:'Threads 게시물 첫 문장 · 상품 사진 설명',format:'구매 용도 한 문장 → 특징 하나 → 상품 링크',metric:'게시 후 첫 일주일의 추적 링크 클릭',measurement_note:'노출·독자 구성이 달라 클릭만으로 채널의 판매력을 비교하지 않아요.'}
 ];
 if(priority&&labels[priority]&&!channels.some(c=>c.id===priority))channels.push({id:priority,label:labels[priority],basis:'비교된 링크 반응으로 고른 시험 후보',reason:'같은 조건으로 비교한 링크 반응을 바탕으로 작은 후속 게시를 준비해요.',placement:labels[priority]+' 게시물 첫 문장 · 상품 소개',format:'구매 용도 → 확인한 특징 → 상품 링크',metric:'게시 후 첫 일주일의 추적 링크 클릭',measurement_note:'지역·채널 운영 조건은 실제 게시 전에 확인해야 해요.'});
 if(priority)channels.sort((a,b)=>Number(b.id===priority)-Number(a.id===priority));
 const quantity=ctx.analysis?.orders?.initial_quantity;
 const observations=quantity?.status!=='unavailable'&&quantity?.recent!=null?{label:quantity.label||'최초 주문 수량',unit:quantity.unit||'개',previous:quantity.previous??null,recent:quantity.recent,change_percent:quantity.change_percent??null,periods:ctx.periods,context_ref:'/analysis/orders/initial_quantity'}:null;
 const peak=input?.facts?.find(f=>f.fact_id==='peak_week');
 const hypotheses=run?.status==='completed'?(run.hypotheses||[]).filter(h=>h.pattern_refs?.length&&h.pattern_refs.every(id=>input?.facts?.some(f=>f.fact_id===id))).slice(0,2).map(h=>({explanation:h.explanation,alternatives:h.alternatives,observations:h.pattern_refs.map(id=>input.facts.find(f=>f.fact_id===id)).map(f=>({label:f.label,values:f.values})),status:'unverified'})):[];
 // Reuse a short source sentence. Do not invent an offer, buyer segment or product attribute.
 const sentences=compact(primaryText).match(/[^.!?。]+[.!?。]/g)||[];
 const usable=sentences.map(compact).filter(s=>s.length>=12&&s.length<=220&&!/리뷰|이벤트|증정|포인트|교황|봉헌|\d|https?:/.test(s));
 const concrete=usable.filter(s=>/나무|소재|만들|책상|침실|사용|수납/.test(s));
 const selectedSentences=(concrete.length?concrete:usable).slice(0,2),copy=selectedSentences.join('\n')||name;
 return {version:'product-story-1',visual,product_id:p.product_id||null,features,scenarios:uses,channels,priority_channel:priority,
  recommendation_basis:priority?'비교 가능한 게시물의 링크 반응을 활용한 시험 방향':'상품 원문과 채널의 표현 형식을 맞춘 시험 방향 · 채널별 판매 성과는 미검증',
  source_copy:copy,source_sentences:selectedSentences,copy_ref:copy===name?'/product/name':'/product/detail_text',observations,peak_week:peak?{...peak.values,label:peak.label}:null,hypotheses,
  limitations:['구매 상황은 상품에 적힌 용도를 바탕으로 만든 소개 방향이며 실제 구매자 정보가 아니에요.','사진 분석은 선택한 상품 사진·상세 이미지 기준이며, 보이는 외관과 실제 소재·성능은 구분해요. 추천 고객은 소개 대상 가설이며 실제 고객 통계가 아니에요.','소개 문구는 검토용 초안이에요. 실제 스토어 변경과 외부 게시를 실행하지 않아요.']};
}
