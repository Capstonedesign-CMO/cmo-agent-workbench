from dataclasses import replace
from copy import deepcopy
import pytest
from cmo_context.decision_pipeline import (
 Context,Candidate,PrioritySelector,FunctionSelector,AcceptanceSpec,plan,assess,
 FunctionForecaster,evaluate_forecast,
)
from experiments.decision_workflow.adapters import read_cases,candidates

def sample():
 _,c,_=next(read_cases())
 return c,candidates(c)

def test_same_contract_with_swappable_selection():
 c,cs=sample();seen=[]
 def select(req):
  seen.append(req.fingerprint)
  return [req.candidates[-1].action_id]
 a=plan(c,cs,PrioritySelector());b=plan(c,cs,FunctionSelector('recorded_test_stub',select))
 assert a.keys()==b.keys()
 assert a['trace']['request_fingerprint']==b['trace']['request_fingerprint']==seen[0]
 assert a['recommendations'][0].keys()==b['recommendations'][0].keys()
 assert a['recommendations'][0]['action_id']!=b['recommendations'][0]['action_id']

def test_two_different_actions_can_both_be_accepted():
 row,c,spec=next(read_cases());cs=candidates(c)
 for aid in ['AD11','CT06']:
  b=plan(c,cs,FunctionSelector('stub',lambda req,a=aid:[a]))
  assert assess(b,spec,c)['set_success']

def test_known_unknown_and_false_preconditions():
 c,cs=sample()
 for value in [False,None,1,'true']:
  bad=replace(c,facts={**dict(c.facts),'ad_link_verified':value})
  b=plan(bad,cs,PrioritySelector())
  assert any(x['action_id']=='AD11' for x in b['excluded_actions'])
  assert not any(x['action_id']=='AD11' for x in b['recommendations'])

@pytest.mark.parametrize('output',[['AD99'],['AD11','AD11'],['AD11','CT06'],'AD11',[True]])
def test_invalid_selector_output_rejected(output):
 c,cs=sample()
 with pytest.raises(ValueError):plan(c,cs,FunctionSelector('bad',lambda req:output))

def test_unverified_candidate_evidence_is_excluded():
 c,cs=sample();cs=[replace(x,evidence_refs=('FOREIGN-PRODUCT',)) for x in cs]
 b=plan(c,cs,PrioritySelector())
 assert not b['recommendations'] and b['status']=='needs_review'
 assert all('UNBOUND_EVIDENCE' in x['reasons'] for x in b['excluded_actions'])

def test_selector_cannot_mutate_context_or_payload():
 c,cs=sample()
 def callback(req):
  with pytest.raises(TypeError):req.context.facts['sale_available']=False
  with pytest.raises(TypeError):req.candidates[0].payload['target']='OTHER'
  return [req.candidates[0].action_id]
 plan(c,cs,FunctionSelector('immutable_test_stub',callback))

def test_labels_are_not_in_selector_request():
 c,cs=sample()
 def callback(req):
  for key in ['acceptable','forbidden','label_basis','rationale']:
   assert key not in repr(req)
  return [req.candidates[0].action_id]
 plan(c,cs,FunctionSelector('test_stub',callback))

def test_conditional_action_only_accepted_when_conditions_are_true():
 row,c,spec=list(read_cases())[2]
 assert 'PR04' not in spec.acceptable and 'PR04' in spec.conditional
 b=plan(c,candidates(c),FunctionSelector('stub',lambda req:['PR04']))
 assert assess(b,spec,c)['set_success']
 bad=replace(c,facts={**dict(c.facts),'margin_approved':None})
 assert not assess({**b,'context_id':bad.context_id},spec,bad)['set_success']
 filtered=plan(bad,candidates(bad),FunctionSelector('stub',lambda req:['PR04']))
 assert filtered['trace']['route']=='code_single_candidate'
 assert all(x['action_id']!='PR04' for x in filtered['recommendations'])

def test_all_declared_cases_have_a_supported_candidate_and_rationale():
 for row,c,spec in read_cases():
  assert spec.rationale and row['level'] in ['single','combination']
  b=plan(c,candidates(c),PrioritySelector())
  assert b['recommendations'] and not assess(b,spec,c)['forbidden_selected']

@pytest.mark.parametrize('kind,payload',[
 ('setting_change',{'target':'setting','proposal':'review'}),
 ('operational_task',{'steps':['stock count']}),
 ('content_task',{'brief':'verified product use'}),
 ('observation',{'metrics':['units'],'review_after_days':7}),
 ('clarification',{'question':'재고 수량의 의미를 확인해 주세요'}),
 ('data_check',{'checks':['ad linkage']}),
])
def test_all_payload_types_use_the_same_result_contract(kind,payload):
 c,_=sample();x=Candidate('OB99','OB','contract test',('E04',),c.evidence_refs,(),kind,payload,{'metric':'units'})
 b=plan(c,[x],PrioritySelector())
 assert b['recommendations'][0]['payload']['kind']==kind
 assert b['recommendations'][0]['execution_authority']=='preview_only'
 assert b['trace']['route']=='code_single_candidate'

def test_forecast_truth_keeps_a_large_actual_spike():
 observed=[0,1000,0]
 seen=[]
 def predict(history,horizon):
  seen.append((history,horizon));return [0]*horizon
 r=evaluate_forecast([1,0,1],observed,FunctionForecaster('zero',predict))
 assert observed==r['actual']==[0,1000,0]
 assert r['total_abs_error']==1000 and r['truth_outlier_policy']=='none'
 assert seen==[((1,0,1),3)]

def test_only_negative_predictions_are_clipped():
 r=evaluate_forecast([1],[2],FunctionForecaster('negative',lambda h,n:[-5]))
 assert r['actual']==[2] and r['prediction']==[0] and r['negative_predictions_clipped']==1

@pytest.mark.parametrize('bad',[None,float('nan'),-1,True])
def test_missing_or_invalid_actuals_are_not_replaced_by_zero(bad):
 with pytest.raises(ValueError):evaluate_forecast([1],[bad],FunctionForecaster('bad',lambda h,n:[0]))

def test_daily_error_is_separate_from_total_cancellation():
 r=evaluate_forecast([1],[0,2],FunctionForecaster('one',lambda h,n:[1,1]))
 assert r['daily_mae']==1 and r['total_abs_error']==0

def test_bundle_cannot_pass_with_one_good_and_one_unaccepted_action():
 c,cs=sample();b=plan(c,cs,FunctionSelector('stub',lambda req:['AD11','CT06']),max_actions=2)
 spec=AcceptanceSpec(frozenset({'AD11'}),{},frozenset(), 'test: only one candidate independently accepted')
 r=assess(b,spec,c)
 assert not r['set_success'] and r['outside_accepted_set']==['CT06']

def test_each_forecaster_uses_the_identical_observed_truth():
 a=evaluate_forecast([0,1],[0,8],FunctionForecaster('zero',lambda h,n:[0,0]))
 b=evaluate_forecast([0,1],[0,8],FunctionForecaster('large',lambda h,n:[100,100]))
 assert a['truth_sha256']==b['truth_sha256'] and a['actual']==b['actual']==[0,8]
 assert a['daily_mae']!=b['daily_mae']
