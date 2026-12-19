import {WorkerEntrypoint} from 'cloudflare:workers';
import worker,{overviewFromDb} from './mvp-v2-worker.mjs';
import {selectKakaoActions} from './kakao-decision.mjs';
// Named service entrypoint; no public HTTP route and no model credentials in Kakao.
export class KakaoDecision extends WorkerEntrypoint {
 async selectActions(args){return selectKakaoActions(await overviewFromDb(this.env.DB),args,this.env,this.ctx);}
}
export default worker;
