// Seller-written feedback. No model calls and no action/publication state changes.
export const sellerFeedbackTopics={decision:'가게 현황·추천 작업',content:'홍보글',experience:'사용 중 불편·기타'};
const TTL=20*60_000;
const action=(label,cmd,id,extra={})=>({label,action:'message',messageText:label,extra:{cm_cmd:cmd,feedback_id:id,...extra}});
const feedbackCommands=new Set(['owner_feedback','owner_feedback_topic','owner_feedback_save','owner_feedback_edit']);
const text=value=>({simpleText:{text:value}});
const entry=()=>[action('피드백 남기기','owner_feedback')];
export function sellerFeedbackTurn({state,cmd,utterance,extra,context=null,snapshot,now=new Date()}){
 const finish=(message,buttons=entry(),feedback=null)=>({outputs:[text(message)],buttons,feedback});
 const prompt=d=>finish('어떤 점이 좋았거나 아쉬웠는지 편하게 적어주세요. 오류가 있었다면 어떤 화면에서 무엇을 눌렀는지도 알려주세요.\n최대 1,000자까지 남길 수 있어요.',[action('취소','cancel',d.id)]);
 const acknowledge=()=>finish('의견을 남겼어요. 크모 팀이 확인하고 추천과 홍보글, 사용 흐름을 개선하는 데 참고할게요.',[]);
 if(cmd==='owner_feedback'){
  const d={id:crypto.randomUUID(),stage:context?.topic?'text':'topic',expires_at:now.getTime()+TTL,context:context||null,snapshot_id:snapshot.id,topic:context?.topic||null};
  state.seller_feedback=d;
  return d.topic?prompt(d):finish('무엇에 대한 의견인가요?',[...Object.entries(sellerFeedbackTopics).map(([topic,label])=>action(label,'owner_feedback_topic',d.id,{topic})),action('취소','cancel',d.id)]);
 }
 if(!feedbackCommands.has(cmd)&&cmd){delete state.seller_feedback;return null;}
 const d=state.seller_feedback;
 if(cmd==='owner_feedback_save'&&extra.feedback_id&&extra.feedback_id===state.last_seller_feedback?.id)return acknowledge();
 if(!d){return feedbackCommands.has(cmd)?finish('의견 작성 화면이 닫혔어요. 피드백 남기기에서 다시 시작해 주세요.'):null;}
 if(d.expires_at<=now.getTime()){
  delete state.seller_feedback;return finish('의견 작성 시간이 지나 저장하지 않았어요. 피드백 남기기에서 다시 시작해 주세요.');
 }
 if(cmd&&extra.feedback_id!==d.id)return finish('현재 작성 중인 의견의 버튼을 눌러주세요.',[action('취소','cancel',d.id)]);
 if(cmd==='owner_feedback_topic'){
  if(d.stage!=='topic'||!Object.hasOwn(sellerFeedbackTopics,extra.topic))return finish('현재 의견의 종류를 다시 선택해 주세요.',[action('취소','cancel',d.id)]);
  d.topic=extra.topic;d.stage='text';return prompt(d);
 }
 if(cmd==='owner_feedback_edit'){d.stage='text';delete d.message;return prompt(d);}
 if(d.stage==='text'&&!cmd){
  const message=utterance.trim();
  if(!message)return prompt(d);
  if([...message].length>1000)return finish('내용이 1,000자를 넘었어요. 핵심 내용을 줄여서 다시 보내주세요.',[action('취소','cancel',d.id)]);
  d.message=message;d.stage='confirm';
 }
 if(cmd==='owner_feedback_save'&&d.stage==='confirm'){
  const feedback={schema:'kakao-seller-feedback.v1',id:d.id,created_at:now.toISOString(),topic:d.topic,message:d.message,snapshot_id:d.snapshot_id,context:d.context};
  state.last_seller_feedback={id:d.id,created_at:feedback.created_at};delete state.seller_feedback;
  return {...acknowledge(),feedback};
 }
 if(d.stage==='confirm'){
  const heading='이 내용으로 의견을 남길까요?\n'+sellerFeedbackTopics[d.topic]+(d.context?.product_name?' · '+[...d.context.product_name].slice(0,60).join(''):'')+'\n\n';
  const preview=heading+d.message,chars=[...preview],outputs=[];
  for(let i=0;i<chars.length;i+=850)outputs.push(text(chars.slice(i,i+850).join('')));
  return {outputs,buttons:[action('의견 보내기','owner_feedback_save',d.id),action('다시 쓰기','owner_feedback_edit',d.id),action('취소','cancel',d.id)],feedback:null};
 }
 return finish('의견의 종류를 선택해 주세요.',Object.entries(sellerFeedbackTopics).map(([topic,label])=>action(label,'owner_feedback_topic',d.id,{topic})));
}
