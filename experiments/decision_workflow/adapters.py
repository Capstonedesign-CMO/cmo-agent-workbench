"""Small local adapter from received v0.3 domain data to common planning types.

Only these explicitly reviewed templates are supported. Unknown actions are not
silently mapped to a default. This is not implementation of all 51 case rules.
"""
from pathlib import Path
import json
from cmo_context.decision_pipeline import Candidate, Context, AcceptanceSpec
R=Path(__file__).resolve().parents[2]
# Quantitative case detection precedes this boundary. Semantic booleans in the
# synthetic cases are stated premises, not claims about real-store observations.
REQUIREMENTS={
 'AD01':('ad_link_verified','ad_data_complete','sale_available','stock_sufficient','budget_approved'),
 'AD02':('ad_link_verified','ad_data_complete','sale_available','sufficient_ad_sample','ad_mature'),
 'AD11':('ad_link_verified','ad_data_complete','exposure_stable','sale_available'),
 'AD15':('ad_link_verified','sale_unavailable_confirmed','ad_enabled'),
 'CT02':('information_edit_allowed','product_facts_verified'),
 'CT03':('information_edit_allowed','tag_room_verified','product_facts_verified'),
 'CT04':('inquiry_gap_verified','information_edit_allowed','product_facts_verified'),
 'CT06':('exposure_not_low','information_edit_allowed','product_facts_verified'),
 'CT10':('customer_notice_needed','information_edit_allowed'),
 'PR04':('margin_approved','stock_sufficient','benefit_edit_allowed','sale_available'),
 'PR08':('bundle_possible','stock_sufficient','sale_available'),
 'CH06':('inquiry_gap_verified','message_edit_allowed'),
 'CH07':('sale_available','product_facts_verified','channel_context_known','content_permission_approved'),
 'OP01':('late_dispatch_verified','seller_can_handle'),
 'OP03':('stock_shortage_verified','seller_can_handle'),
 'OP04':('stock_available_verified','seller_resume_approved'),
 'OP05':('quality_claims_verified','seller_can_handle'),
 'OB01':('no_urgent_operations','review_wait_reason'),
 'OB03':('data_problem_confirmed',),
}

def catalog():
 return json.loads((R/'config/decision-v2/catalog.v03.json').read_text())

def candidates(context):
 out=[]
 for a in catalog()['actions']:
  aid=a['id']
  if aid not in REQUIREMENTS or not set(a['case_ids']).intersection(context.assigned_cases):continue
  if aid=='OB01':kind='observation';payload={'metrics':['same_period_metrics'],'review_after_days':7}
  elif aid=='OB03':kind='data_check';payload={'checks':['상품·광고 연결과 해당 기간 자료 검증']}
  elif a['family']=='OP':kind='operational_task';payload={'steps':[a['name'],a['execution_target_description']]}
  elif aid=='CH07':kind='content_task';payload={'brief':a['what'],'channel':'검증된 채널 조건에 따라 지정'}
  else:kind='setting_change';payload={'target':a['execution_target_description'],'proposal':a['name'],'intensity':'seller_approved_range' if a['requires_intensity'] else None}
  out.append(Candidate(aid,a['family'],a['name'],tuple(a['case_ids']),context.evidence_refs,REQUIREMENTS[aid],kind,payload,{'metric_description':a['follow_up_description']}))
 return out

def read_cases():
 body=json.loads((R/'config/action-eval-v2/cases.json').read_text())
 for row in body['cases']:
  context=Context(**row['context']);a=row['acceptance']
  spec=AcceptanceSpec(frozenset(a['acceptable']),{k:tuple(v) for k,v in a['conditional'].items()},frozenset(a['forbidden']),a['rationale'])
  yield row,context,spec
