'use strict';
window.CMOQuestions=(()=>{
 let plan=null;
 const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 async function refresh(){const r=await fetch('/domain/settings');if(!r.ok)throw Error('운영 질문 기준을 불러오지 못했습니다');const d=await r.json();plan=d.settings.marketing_plan;return plan;}
 const set=v=>{plan=v;};
 function render(prefix,answers={}){
  if(!plan)return '';
  return Object.entries(plan.questions).filter(([k,q])=>q.enabled).map(([k,q])=>{
   const name=prefix+k,v=answers[k]??null;
   const control=q.type==='number'?`<input data-domain-answer="${esc(k)}" id="${esc(name)}" name="${esc(name)}" type="number" min="${q.minimum}" max="${q.maximum}" step="1" value="${esc(v)}" placeholder="미확인">`:q.type==='multiselect'?`<div class="domain-choice-list">${q.options.map(o=>`<label><input data-domain-answer="${esc(k)}" name="${esc(name)}" type="checkbox" value="${esc(o.value)}" ${Array.isArray(v)&&v.includes(o.value)?'checked':''}> ${esc(o.label)}</label>`).join('')}<label><input name="${esc(name)}_known" type="checkbox" ${v!==null?'checked':''}> 선택한 변경만 가능 (체크하면 아무것도 선택하지 않은 경우도 기록)</label></div>`:`<select data-domain-answer="${esc(k)}" id="${esc(name)}" name="${esc(name)}"><option value="">미확인</option>${q.options.map(o=>`<option value="${esc(o.value)}" ${v===o.value?'selected':''}>${esc(o.label)}</option>`).join('')}</select>`;
   return `<div class="field domain-answer"><label for="${esc(name)}">${esc(q.label)}${q.required?' · 필수 확인':''}</label>${control}<small>${esc(q.reason)}</small></div>`;
  }).join('');
 }
 function read(prefix,root=document){
  const out={};if(!plan)return out;
  for(const [k,q] of Object.entries(plan.questions)){
   if(!q.enabled)continue;const name=prefix+k,els=[...root.querySelectorAll(`[name="${CSS.escape(name)}"]`)];
   if(q.type==='multiselect'){const selected=els.filter(e=>e.checked).map(e=>e.value),known=root.querySelector(`[name="${CSS.escape(name+'_known')}"]`)?.checked;out[k]=selected.length||known?selected:null;}
   else{const v=els[0]?.value;out[k]=v==null||v===''?null:q.type==='number'?Number(v):v;}
  }
  return out;
 }
 return {refresh,set,render,read};
})();
