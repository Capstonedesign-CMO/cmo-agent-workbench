"""Audit frozen forecast truth and replay the new contract without model calls."""
from pathlib import Path
import csv,json,hashlib,sys,collections
R=Path(__file__).resolve().parents[2];sys.path[:0]=[str(R),str(R/'src')]
from cmo_context.decision_pipeline import plan,assess,PrioritySelector,digest
from experiments.decision_workflow.adapters import read_cases,candidates,REQUIREMENTS
O=R/'output/decision-contract-20261028'
def write(path,value):path.write_text(json.dumps(value,ensure_ascii=False,indent=2,allow_nan=False)+'\n')
def main():
 O.mkdir(parents=True,exist_ok=True)
 source=R/'var/deploy/product-identity-multi-20261012/catalog.json'
 pred=R/'output/midterm-evidence-20261027/forecast/predictions.csv'
 protocol=json.loads((pred.parent/'protocol.json').read_text())
 assert protocol['sha256']==hashlib.sha256(source.read_bytes()).hexdigest()
 raw=json.loads(source.read_text());products={p['product_id']:p for p in raw['items']}
 rows=list(csv.DictReader(pred.open()));truth_by_day={};by_method=collections.Counter();by_window=collections.defaultdict(list)
 for row in rows:
  pid=row['product_id'];cut=int(row['cut']);product=products[pid];days=product['weeks'];holdout=days[cut:cut+14]
  found=[v for v in holdout if v['week']==row['date']];assert len(found)==1
  y=float(found[0]['units']);actual=float(row['actual']);assert y==actual
  key=(pid,row['date'])
  if key in truth_by_day:assert truth_by_day[key]==actual
  truth_by_day[key]=actual;by_method[row['method']]+=1
  by_window[(pid,cut,row['method'])].append((row['date'],actual))
 assert all(len(v)==14 and len({d for d,y in v})==14 for v in by_window.values())
 truth={'source_sha256':protocol['sha256'],'source_period':[raw['collection_start'],raw['sales_period_end']],
  'n_products':len(products),'prediction_rows_checked':len(rows),'distinct_product_days_checked':len(truth_by_day),
  'forecast_windows_checked':len(by_window),'methods':dict(by_method),'observations_equal_saved_source':True,
  'truth_outlier_policy':'none; no deletion, smoothing or replacement of observed test quantities',
  'postprocessing':protocol['postprocessing'],'largest_actual_test_day_units':max(truth_by_day.values()),
  'truth_sha256':digest(sorted((p,d,y) for (p,d),y in truth_by_day.items())),
  'separate_questions':{'quantity_forecast':'score predictions against observed initial quantities',
  'anomaly_ground_truth':'seller/expert urgency labels not yet available',
  'large_order_sensitivity':'separate with/without-largest-order signal; do not replace forecast test truth'},
  'model_calls':0}
 write(O/'forecast-truth-audit.json',truth)
 results=[]
 for row,context,spec in read_cases():
  cs=candidates(context);bundle=plan(context,cs,PrioritySelector());score=assess(bundle,spec,context)
  allowed_set=sorted(set(spec.acceptable)|{k for k,vs in spec.conditional.items() if all(context.facts.get(v) is True for v in vs)})
  results.append({'id':row['id'],'level':row['level'],'accepted_under_context':allowed_set,'conditional':dict(spec.conditional),
   'forbidden':sorted(spec.forbidden),'label_rationale':spec.rationale,'score':score,'bundle':bundle,
   'label_independence':'explicit developer judgment based on draft catalog; not independent expert labels'})
 labels=R/'config/action-eval-v2/cases.json'
 summary={'protocol':'predeclared 6 single + 6 combination conditions; common precheck, selector, final check, output',
  'labels_sha256':hashlib.sha256(labels.read_bytes()).hexdigest(),'catalog_version':'0.3','case_count':len(results),
  'supported_action_templates':sorted(REQUIREMENTS),'supported_count':len(REQUIREMENTS),'all_50_actions_active':False,
  'rule_consistency':{'success':sum(r['score']['set_success'] for r in results),'total':len(results),
    'interpretation':'local engineering consistency, not Jev/GPT performance or marketing optimality'},
  'new_jev_runs':0,'new_gpt_runs':0,'complex_case_evaluation':'pending','production_routes_modified':False,'rows':results}
 write(O/'action-set-replay.json',summary)
 # Produce a neutral request manifest showing that no gold labels enter selection.
 write(O/'protocol.json',{'truth':truth,'action_set':{k:v for k,v in summary.items() if k!='rows'},
 'fixed_parts':['source snapshot and context','case/catalog version','eligible action contracts','validation','result format'],
 'replaceable_parts':['input representation','forecast estimator','candidate ranking selector','action-specific presentation'],
 'do_not_claim':['posthoc labels are independent gold','12 synthetic cases demonstrate complex marketing quality','saved forecast accuracy proves anomaly precision','the full production service has already adopted this workflow']})
 print(json.dumps({'forecast_rows':len(rows),'distinct_product_days':len(truth_by_day),'n_action_cases':len(results),'rule_consistency':summary['rule_consistency'],'new_model_calls':0},ensure_ascii=False))
if __name__=='__main__':main()
