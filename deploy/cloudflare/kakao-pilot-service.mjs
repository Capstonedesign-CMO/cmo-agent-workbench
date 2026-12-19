import {WorkerEntrypoint} from 'cloudflare:workers';
import worker from './kakao-pilot-worker.mjs';
import {pilotAdminSnapshot} from './kakao-activity.mjs';
export class KakaoPilotAdmin extends WorkerEntrypoint {
 async snapshot(query){
  const db=this.env.KAKAO_DEV_PILOT==='1'?this.env.DEV_DB:this.env.PILOT_DB;
  if(!db)throw Error('PILOT_STORAGE_NOT_CONNECTED');
  return pilotAdminSnapshot(db,this.env,query);
 }
}
export default worker;
