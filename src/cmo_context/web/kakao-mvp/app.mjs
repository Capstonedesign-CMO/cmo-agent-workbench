const $=s=>document.querySelector(s),messages=$('#messages'),quick=$('#quick-replies');
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let busy=false;
const stamp=()=>new Date().toLocaleTimeString('ko-KR',{hour:'2-digit',minute:'2-digit'});
function photo(url,alt,cssClass){
 const guide=typeof url==='string'&&url.startsWith(location.origin+'/kakao-guide/')&&/\/kakao-guide\/[a-z0-9-]+\.png$/.test(url);
 if(!guide&&!/^https:\/\/(?:shop|shopping)-phinf\.pstatic\.net\//.test(url||''))return '';
 return `<img class="${cssClass}" src="${esc(url)}" alt="${esc(alt)}" referrerpolicy="no-referrer">`;
}
function nativeButton(b,list=false){if(b.action==='webLink'){const url=new URL(b.webLinkUrl);if(url.protocol!=='https:')throw Error('지원하지 않는 링크');const href=url.origin==='https://cmo-preview.invalid'&&location.hostname==='127.0.0.1'?url.pathname+url.search+url.hash:url.href;return `<a class="native-button" href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(b.label)} ↗</a>`;}if(b.action!=='message')throw Error('지원하지 않는 카카오 응답');const value=encodeURIComponent(JSON.stringify(b));return `<button type="button" class="native-button ${list?'list-row':''}" data-native="${esc(value)}">${list?`<div class="list-copy"><b>${esc(b.title)}</b><span>${esc(b.description)}</span></div>${photo(b.imageUrl,'','list-photo')}`:esc(b.label)}</button>`;}
function output(o){
 if(o.simpleText)return `<div class="bubble">${esc(o.simpleText.text)}</div>`;
 if(o.textCard||o.basicCard){
  const c=o.textCard||o.basicCard,thumbnail=photo(c.thumbnail?.imageUrl,c.thumbnail?.altText||c.title,'card-photo');
  return `<div class="bubble card">${thumbnail}<div class="card-main"><h3>${esc(c.title)}</h3><p>${esc(c.description)}</p></div><div class="card-buttons ${c.buttonLayout==='horizontal'?'horizontal':''}">${(c.buttons||[]).map(b=>nativeButton(b)).join('')}</div></div>`;
 }
 if(o.listCard){const c=o.listCard;return `<div class="bubble card"><div class="list-head">${esc(c.header.title)}</div>${c.items.map(i=>nativeButton({...i,label:i.title},true)).join('')}${(c.buttons||[]).map(b=>nativeButton(b)).join('')}</div>`;}
 throw Error('미리보기에서 지원하지 않는 응답입니다.');
}
messages.addEventListener('error',event=>{if(event.target instanceof HTMLImageElement)event.target.hidden=true;},true);
function renderResponse(value){if(value.version!=='2.0')throw Error('카카오 스킬 응답 버전 오류');for(const o of value.template.outputs)messages.insertAdjacentHTML('beforeend',`<div class="bot"><div class="avatar">CMO</div><div class="bubble-column"><div class="sender">크모 운영 파트너</div>${output(o)}<div class="stamp">${esc(stamp())}</div></div></div>`);quick.innerHTML=(value.template.quickReplies||[]).map(b=>`<button type="button" data-native="${esc(encodeURIComponent(JSON.stringify(b)))}">${esc(b.label)}</button>`).join('');$('#payload').textContent=JSON.stringify(value,null,2);messages.scrollTop=messages.scrollHeight;}
async function turn(message,extra={},show=true){if(busy)return;busy=true;$('#error').textContent='';if(show)messages.insertAdjacentHTML('beforeend',`<div class="user"><div><div class="bubble">${esc(message)}</div><div class="stamp">${esc(stamp())}</div></div></div>`);for(const el of document.querySelectorAll('button,input'))el.disabled=true;
 try{const payload={bot:{id:'local-kakao-pilot',name:'CMO 로컬 스킬 미리보기'},userRequest:{utterance:message,timezone:'Asia/Seoul',lang:'ko',user:{id:'local-pilot-owner',type:'botUserKey'}},action:{id:'preview-skill',name:'CMO 공통 스킬',params:{},detailParams:{},clientExtra:extra}};const r=await fetch('/kakao/skill',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(5000)});const value=await r.json();if(!r.ok)throw Error(value.detail||'스킬 연결 실패');renderResponse(value);}catch(e){const error=e.name==='TimeoutError'?'응답 시간이 길어졌어요. 실제 스킬 연결에서는 5초 제한을 확인해야 해요.':e.message;$('#error').textContent=error;messages.insertAdjacentHTML('beforeend',`<div class="typing">${esc(error)}</div>`);}finally{busy=false;for(const el of document.querySelectorAll('button,input'))el.disabled=false;$('#message').focus({preventScroll:true});}}
document.addEventListener('click',e=>{const b=e.target.closest('[data-native]');if(b){const v=JSON.parse(decodeURIComponent(b.dataset.native));turn(v.messageText||v.label,v.extra||{});}});
$('#composer').onsubmit=e=>{e.preventDefault();const input=$('#message'),v=input.value.trim();if(!v||busy)return;input.value='';turn(v);};
try{
 const r=await fetch('/kakao/preview/meta'),v=await r.json();
 $('#source').textContent=`${v.store.name} · ${v.snapshot.end}까지의 저장 자료`;
 if(v.owner_pilot){
  document.body.classList.add('owner-preview');
  $('.brand').href='/kakao-mvp';
  $('.site-nav > span').textContent='아임우드 파일럿 미리보기';
  $('.intro .eyebrow').textContent='아임우드 파일럿';
  $('.intro h1').textContent='아임우드 운영과 홍보';
  $('.intro > p').textContent='오늘 점검할 상품과 추천 작업을 확인하고, 홍보할 상품의 채널별 초안도 준비해 보세요.';
  $('.intro .steps').innerHTML='<b>가게 현황 → 추천 작업 확인 · 추천은 자동 보관</b><b>홍보글 만들기 → 상품·채널 선택 → 채팅에서 초안 확인</b>';
  $('.intro .scope').textContent='현재 화면의 기록은 미리보기용입니다.';
  $('.chat-top small').textContent='아임우드 파일럿';
 }else $('#source').textContent+='\n카카오 채널 미연결 · 로컬 스킬 서버';
}catch{$('#source').textContent='스토어 자료 연결을 확인해 주세요.';}
turn('시작',{},false);
