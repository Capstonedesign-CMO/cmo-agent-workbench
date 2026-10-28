from copy import deepcopy
import importlib.util
from pathlib import Path
import pytest
from experiments.action_eval.core import *
from experiments.action_eval.run import cases

def state():return deepcopy(cases()[0]['state'])
@pytest.mark.parametrize('key,val',[('cost',-1),('clicks',float('nan')),('conversions',True),('age_hours',float('inf')),('complete','true')])
def test_reject_invalid_inputs(key,val):
 s=state();s[key]=val
 with pytest.raises(ValueError):validate_state(s)
def test_registered_zero_is_not_confirmed_unavailable():
 s=state();s['confirmed_unavailable']=False
 with pytest.raises(ValueError):render_intent('REVIEW_AD_PAUSE',s)
def test_stale_snapshot_cannot_edit():
 s=state();s['age_hours']=49
 with pytest.raises(ValueError):render_intent('REVIEW_AD_PAUSE',s)
def test_wrong_product_and_unknown_budget():
 s=state();s.update(fact_verified=True,fact_product_id='OTHER',information_mismatch=True)
 with pytest.raises(ValueError):render_intent('REVIEW_PRODUCT_INFORMATION',s)
 with pytest.raises(ValueError):render_intent('REVIEW_BUDGET_LIMIT',s)
def test_no_unknown_id_default_on_formal_schema():
 x=render_intent('REVIEW_AD_PAUSE',state())
 with pytest.raises(ValueError):adapt_to_team_contract(x,{'mapping':{}})
 y=adapt_to_team_contract(x,{'to_version':'team.1','mapping':{'REVIEW_AD_PAUSE':'team-review'}})
 assert y['source_intent']['action']['execution_authority']=='preview_only'
def test_gold_never_in_model_request():
 from experiments.action_eval.core import jev_request
 r=jev_request(state())
 assert 'allowed_actions' not in str(r) and 'forbidden_actions' not in str(r)
def test_probability_is_not_truth_and_guard_still_checks():
 s=state();s['confirmed_unavailable']=False
 response={'answers':{'next_action':{'type':'choice','choice':'REVIEW_AD_PAUSE','confidence':1,'probabilities':{k:float(k=='REVIEW_AD_PAUSE') for k in CATALOG}}}}
 with pytest.raises(ValueError):validate_jev_response(response,s)
def test_negative_probability_is_invalid():
 s=state();p={k:0 for k in CATALOG};p['REVIEW_AD_PAUSE']=1.1;p['OBSERVE_ONLY']=-.1
 with pytest.raises(ValueError):validate_jev_response({'answers':{'next_action':{'type':'choice','choice':'REVIEW_AD_PAUSE','confidence':1,'probabilities':p}}},s)
def test_missing_registered_text_cannot_be_replaced():
 s=state();s.update(information_review=True,current_text=None,fact_verified=True,information_mismatch=True)
 with pytest.raises(ValueError):render_intent('REVIEW_PRODUCT_INFORMATION',s)
def test_missing_metric_is_not_zero():
 s=state();s['cost']=None
 assert choose_rule(s)=='CHECK_DATA_SCOPE'
 with pytest.raises(ValueError):render_intent('REVIEW_AD_PAUSE',s)
