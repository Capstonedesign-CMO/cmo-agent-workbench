import test from 'node:test';import assert from 'node:assert/strict';
import {rubricVector,personaVector,comparePersonaVectors} from '../content-evaluation-vector.mjs';
import {bReviewResult} from '../content-lab-b.mjs';
test('checks encode 0..1, preserve missing masks and do not turn unreviewed gates into passed ones',()=>{
 const v=rubricVector({code:[{id:'EV-F01',verdict:'pass'},{id:'EV-P02',verdict:'2'},{id:'EV-S01',verdict:'not_applicable'}]});
 assert.equal(v.values[v.ids.indexOf('EV-F01')],1);assert.equal(v.values[v.ids.indexOf('EV-P02')],.5);assert.equal(v.values[v.ids.indexOf('EV-S01')],null);
 assert.equal(v.axes.factuality.value,null);assert.equal(v.axes.channel_fit.observed,1);assert.notEqual(v.eligibility,'passed');
});
test('a failure dominates duplicate model/code passes and cannot be outweighed by averages',()=>{
 const review=bReviewResult([{id:'EV-F01',verdict:'fail'},{id:'EV-F02',verdict:'pass'}]);assert.equal(review.status,'failed');assert.equal(review.evaluation_vector.eligibility,'blocked');
 const v=rubricVector({code:[{id:'EV-F01',verdict:'fail'}],items:[{id:'EV-F01',verdict:'pass'},{id:'EV-C01',verdict:'3'}]});assert.equal(v.values[v.ids.indexOf('EV-F01')],0);assert.deepEqual(v.failed_gates,['EV-F01']);
});
test('invalid denominators and unanswered items are masked; observed no-click is zero',()=>{
 const v=personaVector({opening:{yes:0,n:100},link:{yes:1,n:0}});assert.deepEqual(v.values,[0,null]);assert.deepEqual(v.mask,[true,false]);
 assert.deepEqual(personaVector({opening:{yes:101,n:100}}).mask,[false,false]);
});
test('matched descriptive differences retain denominators and do not combine cohorts or imply significance',()=>{
 const a=personaVector({opening:{yes:59,n:500},link:{yes:69,n:500}}),b=personaVector({opening:{yes:90,n:500},link:{yes:96,n:500}});
 assert.equal(comparePersonaVectors(a,b).status,'not_comparable');const c=comparePersonaVectors(a,b,{matched:true});assert.deepEqual(c.deltas[1],{id:'link',percentage_points:5.4,n:500});assert.equal(c.causal,false);
 assert.equal(comparePersonaVectors(a,personaVector({link:{yes:96,n:800}}),{matched:true}).status,'not_comparable');
});
