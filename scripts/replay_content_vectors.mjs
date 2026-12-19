import fs from 'node:fs';
import {rubricVector,personaVector,comparePersonaVectors} from '../deploy/cloudflare/content-evaluation-vector.mjs';
const read=p=>JSON.parse(fs.readFileSync(new URL('../'+p,import.meta.url),'utf8'));
const first=read('output/content-sol-click-abcd-five-20261111/summary-100.json');
const rounds=[{date:'2026-11-11',vectors:Object.fromEntries(['A','B','C','D'].map(v=>[v,personaVector(Object.fromEntries(['opening','link'].map(m=>[m,first.overall[m][v]])))]))}];let reviewCount=0;
for(const [date,path]of [['2026-11-12','output/content-abccplusd-grid-20261112/results.json'],['2026-11-13','output/content-diversity-20261113/results.json']]){
 const run=read(path),scores={},cases=[];
 for(const c of run.cases){
  const byVariant={};
  for(const b of c.ballots){
   if(!['opening','link'].includes(b.metric)||!['click','skip'].includes(b.decision))continue;
   const s=byVariant[b.variant]??={opening:{yes:0,n:0},link:{yes:0,n:0}};s[b.metric].n++;if(b.decision==='click')s[b.metric].yes++;
  }
  const vectors=Object.fromEntries(Object.entries(byVariant).map(([v,s])=>[v,personaVector(s)]));
  const rubric_vectors=Object.fromEntries(Object.entries(c.drafts).filter(([,d])=>d.review).map(([v,d])=>{reviewCount++;return[v,rubricVector(d.review)];}));
  cases.push({id:c.id,product_id:c.productId,channel:c.channel,vectors,rubric_vectors});
  for(const[v,s]of Object.entries(byVariant))for(const m of ['opening','link']){const a=(scores[v]??={opening:{yes:0,n:0},link:{yes:0,n:0}})[m];a.yes+=s[m].yes;a.n+=s[m].n;}
 }
 rounds.push({date,source:path,cases,vectors:Object.fromEntries(Object.entries(scores).map(([v,s])=>[v,personaVector(s)]))});
}
const pairs=[['A','D'],['C','C+'],['C+','C+·D']];
for(const[r,i]of rounds.map((x,i)=>[x,i]))r.comparison=comparePersonaVectors(r.vectors[pairs[i][0]],r.vectors[pairs[i][1]],{matched:true});
const result={method:'Saved persona observations and B rubric checks encoded without new model calls. No missing item imputation; no cross-round pooled uplift.',vector_implementation_date:'2026-12-10',review_vectors:reviewCount,rounds};
fs.writeFileSync(new URL('../var/content-vector-20261210/replay.json',import.meta.url),JSON.stringify(result,null,2));
console.log(JSON.stringify({review_vectors:reviewCount,rounds:rounds.map(r=>({date:r.date,link_delta:r.comparison.deltas?.find(d=>d?.id==='link')}))}));
