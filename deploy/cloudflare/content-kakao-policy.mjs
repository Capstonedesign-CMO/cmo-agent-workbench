import profile from '../../config/content-kakao.v1.json' with {type:'json'};

export const KAKAO_CONTENT_PROFILE=profile.version;

// Only the internal Kakao generation route opts into this writing profile.
// Keep factual review, channel limits and tracking; replace the older style rules.
export function kakaoContentPolicy(current){
 const policy=structuredClone(current);
 const settings=policy.settings;
 delete settings.style_playbook;
 settings.version=profile.version;
 settings.additional_instructions=[profile.c_guideline,profile.d_guideline,profile.combining_instruction].join('\n\n');
 for(const [key,channel] of Object.entries(settings.channels)){
  const excerpts=profile.reference_excerpts[key];
  if(!excerpts?.length)throw Error('Missing C+ reference excerpts for '+key);
  channel.instruction=[
   'C+·D 작성 흐름을 적용한다. 채널별 제목·본문·태그 형식과 길이는 서비스 출력 규격을 따른다. CTA는 별도 필드 대신 본문 마지막에 자연스럽게 넣고 제공된 landing_url로 연결한다.',
   '다음은 같은 채널에서 수집한 실제 글의 발췌다. 전개·표현 방식의 참고 자료이며 현재 상품의 사실이나 판매 성과가 아니다. 문장을 복사하거나 사례의 상품·혜택·경험을 현재 상품에 옮기지 않는다.',
   'reference_excerpts: '+JSON.stringify(excerpts.map(({part,excerpt,source_url})=>({part,excerpt,source_url}))),
  ].join('\n');
 }
 return {...policy,profile_id:profile.version,parent_policy_version:current.settings.version,
  change_note:'카카오 홍보글 작성에 C+·D와 채널별 원문 발췌 적용'};
}
