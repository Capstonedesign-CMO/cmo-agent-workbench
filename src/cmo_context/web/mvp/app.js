'use strict';
const $ = s => document.querySelector(s);
const money = n => Number(n).toLocaleString('ko-KR') + '원';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const icons = {
 arrow:'<path d="M5 12h14m-5-5 5 5-5 5"/>', back:'<path d="m14 6-6 6 6 6"/>', close:'<path d="m6 6 12 12M6 18 18 6"/>', check:'<path d="m5 12 4 4L19 6"/>',
 box:'<path d="m12 3 9 5-9 5-9-5 9-5ZM3 8v9l9 5 9-5V8M12 13v9M7 5l10 5"/>', store:'<path d="M4 10v10h16V10M3 10l2-7h14l2 7M3 10c0 4 5 4 5 0 0 4 4 4 4 0 0 4 4 4 4 0 0 4 5 4 5 0M9 20v-6h6v6"/>',
 archive:'<path d="M4 7h16v14H4V7ZM3 3h18v4H3V3ZM9 11h6"/>', chart:'<path d="M4 4v16h17M8 15l4-5 4 3 4-7"/>', document:'<path d="M5 3h10l4 4v14H5V3ZM14 3v5h5M8 12h8M8 16h6"/>', key:'<circle cx="8" cy="9" r="5"/><path d="m12 13 8 8m-3-3 3-3m-6 0 3-3"/>'
};
const icon = (name,size=18) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]||icons.document}</svg>`;
const imageRefs = ['P001','P015','P017','P059','P079','P094'];
const fallback = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300"><rect width="400" height="300" fill="#f1f5fa"/><g stroke="#a5b5cb" fill="none" stroke-width="2.5"><path d="m200 110 40 23-40 23-40-23 40-23Zm-40 23v44l40 23 40-23v-44m-40 23v44m-20-79 40 23"/></g></svg>');
const photo = p => imageRefs.includes(p.ref) ? `/workbench-assets/mvp/assets/${p.ref.toLowerCase()}.jpg` : fallback;
const shortName = p => ({P059:'원목 십자가 · 장미 O',P017:'각도 조절 원목 독서대',P094:'원목 사이드 테이블 · 아라',P001:'수험생 기도문 원목 액자',P015:'원목 십자가 · O형',P079:'원목 십자가 · C형'}[p.ref] || p.name.split('/')[0].trim());
const getProduct = ref => PRODUCTS.find(p=>p.ref===ref);
const change = p => p.prior_28.units>0 ? (p.recent_28.units-p.prior_28.units)/p.prior_28.units*100 : null;
let records=[];
const state={connected:false,screen:'overview',selected:null,answers:{},current:null};
const today=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
function toast(message){$('#toast').textContent=message;$('#toast').classList.add('show');setTimeout(()=>$('#toast').classList.remove('show'),2600);}
function navigate(screen){state.screen=screen;render();window.scrollTo({top:0,behavior:'instant'});}
function spark(p,large=false){
 const values=p.weeks.slice(-8).map(x=>x.units); if(values.length<2)values.push(0,0);
 const max=Math.max(...values,1),w=large?240:92,h=large?83:32;
 const points=values.map((v,i)=>`${(i/(values.length-1)*(w-8)+4).toFixed(1)},${(h-5-v/max*(h-12)).toFixed(1)}`);
 const color=change(p)<0?'#f07088':'#5c96fa';
 return `<svg class="${large?'aside-chart':'spark'}" viewBox="0 0 ${w} ${h}" role="img" aria-label="자료에 있는 주별 결제 상품 수량 추이"><path d="M${points.join(' L')} L${w-4},${h} L4,${h} Z" fill="${color}" opacity=".08"/><path d="M${points.join(' L')}" stroke="${color}" fill="none" stroke-width="${large?2:1.7}" stroke-linecap="round"/></svg>`;
}
function steps(index,content=false){const texts=content?['홍보 대상','방향 선택','초안 검토']:['상품 선택','사전 분석','대안 검토'];return `<div class="steps">${texts.map((t,i)=>`${i?'<span>—</span>':''}<span class="${i===index?'active':''}"><span class="circle">${i+1}</span>${t}</span>`).join('')}</div>`;}
function bread(text,back='catalog'){return `<div class="breadcrumb"><button class="textbtn" data-nav="${back}">${icon('back',14)} ${back==='catalog'?'상품 분석':'콘텐츠 생성'}</button><span>/</span><span>${esc(text)}</span></div>`;}
function choices(name,options,selected='',required=true){return `<div class="choices">${options.map((o,i)=>`<label class="choice"><input type="radio" name="${name}" value="${esc(o)}" ${selected===o?'checked':''} ${required&&i===0?'required':''}><span>${esc(o)}</span></label>`).join('')}</div>`;}
function loading(text,stages){return `<div class="container loading"><div class="loader"></div><h2>${text}</h2><p>선택한 정보와 상품 자료를 확인하고 있습니다.</p><div class="loading-stages">${stages.map(s=>`<span>${icon('check',14)} ${s}</span>`).join('')}</div></div>`;}
function render(){header();const views={overview,dashboard:()=>CMODashboard.render(),catalog:()=>overview(true),lab:()=>CMOExperimentLab.render(),questions,'decision-result':decisionResult,content:contentHome,records:recordsPage};$('#app').innerHTML=(views[state.screen]||overview)();bind();}
function showDialog(html){const d=$('#dialog');if(d.open)d.close();d.innerHTML=html;d.showModal();d.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>d.close());}
const dialogHeading=title=>`<div class="dialog-head"><h2 id="dialog-title">${esc(title)}</h2><button class="iconbtn" data-close aria-label="닫기">${icon('close',20)}</button></div>`;
