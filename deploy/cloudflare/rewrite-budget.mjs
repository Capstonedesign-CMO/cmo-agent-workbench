import {clone,promptBudget} from './core.mjs';

export function rewriteMessages(base,raw,validation,context){
 const instruction='검증 실패 항목을 수정해 전체 JSON을 다시 작성하세요.\n';
 // Keep only the latest failed response; all attempts remain in the audit store.
 let messages=[...clone(base),{role:'assistant',content:raw},{role:'user',content:instruction+JSON.stringify(validation)}];
 if(promptBudget(messages,context).within_limit)return messages;
 const unique=[...new Map(validation.issues.map(i=>[i.code+'|'+i.message,{code:i.code,path:i.path,message:String(i.message||'').slice(0,160)}])).values()];
 const feedback={status:'failed',issues:unique.slice(0,10)};
 while(feedback.issues.length){
  messages=[...clone(base),{role:'user',content:'이전 답변은 크기 때문에 제외합니다. 원자료로 전체 JSON을 다시 작성하고 다음 오류를 수정하세요.\n'+JSON.stringify(feedback)}];
  if(promptBudget(messages,context).within_limit)return messages;
  feedback.issues.pop();
 }
 // Even near the limit, replace only the user instruction prefix; preserve every JSON fact.
 messages=clone(base);const user=messages.findLast(m=>m.role==='user'),at=user.content.indexOf('{');
 if(at>=0){const prefix=user.content.slice(0,at),codes=unique.map(i=>i.code);while(codes.length){const instruction='수정: '+codes.join(',')+'\n';if(new TextEncoder().encode(instruction).length<=new TextEncoder().encode(prefix).length){user.content=instruction+user.content.slice(at);return messages;}codes.pop();}}
 return clone(base);
}
