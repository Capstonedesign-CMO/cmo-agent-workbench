"""Build additive relational projections of the service ERD. No archive is removed."""
from pathlib import Path
import json,re
ROOT=Path(__file__).resolve().parents[1]
parts=['-- Service ERD v2: typed relational indexes beside immutable runtime archives.\n-- Existing IDs, JSON bodies, and collector protocol are preserved.']
def sql(s):parts.append(s.strip()+'\n')
sql('''
CREATE TABLE stores (store_id TEXT PRIMARY KEY,name TEXT NOT NULL,store_url TEXT,brand_profile_json TEXT NOT NULL DEFAULT '{}',updated_at TEXT);
CREATE TABLE api_connections (connection_id TEXT PRIMARY KEY,store_id TEXT NOT NULL REFERENCES stores(store_id),provider TEXT NOT NULL CHECK(provider IN ('commerce','searchad')),credential_ref TEXT,connection_status TEXT NOT NULL,last_success_at TEXT,UNIQUE(store_id,provider));
CREATE TABLE products (store_id TEXT NOT NULL REFERENCES stores(store_id),product_id TEXT NOT NULL,name TEXT NOT NULL,representative_image_url TEXT,sale_status TEXT,last_collected_at TEXT,PRIMARY KEY(store_id,product_id));
CREATE TABLE snapshots (snapshot_id TEXT PRIMARY KEY,store_id TEXT NOT NULL REFERENCES stores(store_id),collected_at TEXT,source_refs_json TEXT NOT NULL,manifest_json TEXT NOT NULL,quality_json TEXT NOT NULL);
CREATE TABLE product_snapshots (snapshot_id TEXT NOT NULL REFERENCES snapshots(snapshot_id),store_id TEXT NOT NULL,product_id TEXT NOT NULL,facts_json TEXT NOT NULL,PRIMARY KEY(snapshot_id,store_id,product_id),FOREIGN KEY(store_id,product_id) REFERENCES products(store_id,product_id));
CREATE TABLE metric_observations (observation_id TEXT PRIMARY KEY,snapshot_id TEXT NOT NULL REFERENCES snapshots(snapshot_id),store_id TEXT NOT NULL,product_id TEXT,observed_date TEXT NOT NULL,metric_code TEXT NOT NULL,scope_json TEXT NOT NULL,value TEXT,unit TEXT NOT NULL,quality_status TEXT NOT NULL,last_seen_snapshot_id TEXT REFERENCES snapshots(snapshot_id),last_seen_at TEXT,FOREIGN KEY(store_id,product_id) REFERENCES products(store_id,product_id));
CREATE INDEX metric_observations_product_date ON metric_observations(store_id,product_id,observed_date,metric_code,snapshot_id);
CREATE UNIQUE INDEX observation_same_value ON metric_observations(store_id,COALESCE(product_id,''),observed_date,metric_code,unit,COALESCE(value,''),quality_status,COALESCE(json_extract(scope_json,'$.basis'),''),COALESCE(json_extract(scope_json,'$.field'),''),COALESCE(json_extract(scope_json,'$.period.start'),''),COALESCE(json_extract(scope_json,'$.period.end'),''));
CREATE TRIGGER observation_initial_sighting AFTER INSERT ON metric_observations BEGIN UPDATE metric_observations SET last_seen_snapshot_id=NEW.snapshot_id,last_seen_at=(SELECT collected_at FROM snapshots WHERE snapshot_id=NEW.snapshot_id) WHERE observation_id=NEW.observation_id; END;
CREATE TABLE ad_product_links (link_id TEXT PRIMARY KEY,store_id TEXT NOT NULL,product_id TEXT NOT NULL,ad_id TEXT NOT NULL,valid_from TEXT NOT NULL,valid_to TEXT NOT NULL,verification_status TEXT NOT NULL,evidence TEXT,revision INTEGER,source TEXT NOT NULL,FOREIGN KEY(store_id,product_id) REFERENCES products(store_id,product_id),CHECK(valid_from<=valid_to));
CREATE TABLE tasks (task_id TEXT PRIMARY KEY,store_id TEXT NOT NULL REFERENCES stores(store_id),product_id TEXT,task_type TEXT NOT NULL CHECK(task_type IN ('decision','content')),subject_scope TEXT NOT NULL CHECK(subject_scope IN ('product','store')),channel TEXT,brief_json TEXT NOT NULL,created_at TEXT,FOREIGN KEY(store_id,product_id) REFERENCES products(store_id,product_id));
CREATE TABLE question_sets (question_set_id TEXT PRIMARY KEY,task_id TEXT NOT NULL REFERENCES tasks(task_id),context_id TEXT REFERENCES contexts(id),questions_json TEXT NOT NULL,policy_version TEXT,created_at TEXT);
CREATE TABLE question_answers (answer_id TEXT PRIMARY KEY,question_set_id TEXT NOT NULL REFERENCES question_sets(question_set_id),question_key TEXT NOT NULL,value_json TEXT NOT NULL,answered_at TEXT);
CREATE TABLE seller_conditions (condition_id TEXT PRIMARY KEY,store_id TEXT NOT NULL REFERENCES stores(store_id),product_id TEXT,answer_id TEXT REFERENCES question_answers(answer_id),conditions_json TEXT NOT NULL,valid_from TEXT,valid_to TEXT,FOREIGN KEY(store_id,product_id) REFERENCES products(store_id,product_id));
CREATE TABLE operation_events (event_id TEXT PRIMARY KEY,store_id TEXT NOT NULL REFERENCES stores(store_id),product_id TEXT,execution_id TEXT REFERENCES executions(id),occurred_at TEXT,kind TEXT NOT NULL,change_json TEXT NOT NULL,source TEXT NOT NULL,FOREIGN KEY(store_id,product_id) REFERENCES products(store_id,product_id));
CREATE TABLE proposals (proposal_id TEXT PRIMARY KEY,generation_id TEXT NOT NULL REFERENCES generations(id),local_proposal_id TEXT NOT NULL,action_code TEXT NOT NULL,payload_json TEXT NOT NULL,UNIQUE(generation_id,local_proposal_id));
CREATE TABLE content_versions (content_version_id TEXT PRIMARY KEY,generation_id TEXT NOT NULL REFERENCES generations(id),parent_version_id TEXT REFERENCES content_versions(content_version_id),channel TEXT NOT NULL,content_json TEXT NOT NULL,author_type TEXT NOT NULL,created_at TEXT);
CREATE TABLE publications (publication_id TEXT PRIMARY KEY,execution_id TEXT NOT NULL REFERENCES executions(id),content_version_id TEXT NOT NULL REFERENCES content_versions(content_version_id),channel TEXT NOT NULL,post_url TEXT NOT NULL,published_at TEXT NOT NULL,tracking_ref TEXT,confirmation_status TEXT NOT NULL);
CREATE TABLE channel_observations (channel_observation_id TEXT PRIMARY KEY,publication_id TEXT NOT NULL REFERENCES publications(publication_id),metric_code TEXT NOT NULL CHECK(metric_code IN ('views','clicks','reactions')),value TEXT NOT NULL,unit TEXT NOT NULL,window_json TEXT NOT NULL,source TEXT NOT NULL CHECK(source IN ('seller','import','channel_api')),collected_at TEXT NOT NULL,evidence TEXT NOT NULL,idempotency_key TEXT NOT NULL UNIQUE);
CREATE TABLE metric_comparisons (comparison_id TEXT PRIMARY KEY,review_id TEXT NOT NULL REFERENCES performance_reviews(id),metric_code TEXT NOT NULL,scope_json TEXT NOT NULL,baseline_value TEXT,followup_value TEXT,difference TEXT,change_percent TEXT,unit TEXT,evidence_refs_json TEXT NOT NULL,quality_json TEXT NOT NULL,UNIQUE(review_id,metric_code));
CREATE TABLE context_cases (context_id TEXT NOT NULL REFERENCES contexts(id),case_id TEXT NOT NULL REFERENCES cases(id),case_version TEXT,selection_reason TEXT,case_snapshot_json TEXT NOT NULL,PRIMARY KEY(context_id,case_id));
CREATE TABLE eval_cases (eval_case_id TEXT PRIMARY KEY,context_id TEXT REFERENCES contexts(id),dataset_version TEXT NOT NULL,split TEXT NOT NULL CHECK(split IN ('train','validation','test')),expected_checks_json TEXT NOT NULL);
CREATE TABLE eval_runs (eval_run_id TEXT PRIMARY KEY,dataset_version TEXT NOT NULL,condition TEXT NOT NULL,model_version TEXT,judge_config_json TEXT NOT NULL,started_at TEXT);
CREATE TABLE eval_results (eval_result_id TEXT PRIMARY KEY,eval_run_id TEXT NOT NULL REFERENCES eval_runs(eval_run_id),eval_case_id TEXT NOT NULL REFERENCES eval_cases(eval_case_id),generation_id TEXT REFERENCES generations(id),code_checks_json TEXT NOT NULL,judge_scores_json TEXT NOT NULL,human_review_json TEXT NOT NULL,efficiency_json TEXT NOT NULL);
CREATE TABLE domain_documents (document_id TEXT PRIMARY KEY,version TEXT NOT NULL,topic TEXT NOT NULL,channel TEXT,source_url TEXT,content_ref TEXT NOT NULL,review_status TEXT NOT NULL,reviewed_at TEXT);
CREATE TABLE policy_versions (policy_version TEXT PRIMARY KEY,policy_kind TEXT NOT NULL,rules_json TEXT NOT NULL,document_refs_json TEXT NOT NULL,digest TEXT,created_at TEXT);
CREATE TABLE runtime_links (record_kind TEXT NOT NULL,record_id TEXT NOT NULL,task_id TEXT NOT NULL REFERENCES tasks(task_id),context_id TEXT REFERENCES contexts(id),condition_id TEXT REFERENCES seller_conditions(condition_id),generation_id TEXT REFERENCES generations(id),PRIMARY KEY(record_kind,record_id));
CREATE TRIGGER generation_context_guard BEFORE INSERT ON generations WHEN NOT EXISTS(SELECT 1 FROM contexts WHERE id=NEW.context_id) BEGIN SELECT RAISE(ABORT,'generation context missing'); END;
CREATE TABLE decision_targets (decision_id TEXT PRIMARY KEY REFERENCES decisions(id),proposal_id TEXT REFERENCES proposals(proposal_id),content_version_id TEXT REFERENCES content_versions(content_version_id),CHECK((proposal_id IS NOT NULL)+(content_version_id IS NOT NULL)=1));
INSERT INTO stores(store_id,name) VALUES ('imwood','아임우드');
''')
# Triggers are generated from one source; the same expressions backfill existing rows.
projections=[]
def project(table,body,when='INSERT',name=None):
 name=name or table
 projections.append((table,body,name))
 for action in ['INSERT','UPDATE']:
  sql(f'CREATE TRIGGER service_{name}_{action.lower()} AFTER {action} ON {table} BEGIN\n{body}\nEND;')
def store(body='NEW.body',fallback="'imwood'"):
 return f"COALESCE(json_extract({body},'$.store_id'),{fallback})"
def ensure_product(sid,pid,name="'상품 정보 미확보'",image='NULL',status='NULL',at='NULL'):
 return f"INSERT INTO products SELECT {sid},{pid},COALESCE({name},'상품 정보 미확보'),{image},{status},{at} WHERE {pid} IS NOT NULL ON CONFLICT(store_id,product_id) DO NOTHING;"
sid=store();pid="json_extract(NEW.body,'$.product.product_id')";ctx='NEW.id'
project('contexts',f'''
INSERT INTO stores(store_id,name) VALUES ({sid},{sid}) ON CONFLICT DO NOTHING;
{ensure_product(sid,pid,"json_extract(NEW.body,'$.product.name')","json_extract(NEW.body,'$.product.representative_image_url')")}
INSERT INTO tasks SELECT 'task_'||NEW.id,{sid},{pid},'decision',CASE WHEN {pid} IS NULL THEN 'store' ELSE 'product' END,NULL,'{{}}',json_extract(NEW.body,'$.created_at') WHERE true ON CONFLICT DO NOTHING;
INSERT INTO question_sets VALUES ('qs_'||NEW.id,'task_'||NEW.id,NEW.id,COALESCE(json_extract(NEW.body,'$.missing_information'),'[]'),json_extract(NEW.body,'$.policy_version'),json_extract(NEW.body,'$.created_at')) ON CONFLICT DO NOTHING;
INSERT INTO question_answers SELECT 'ans_'||NEW.id||'_'||j.key,'qs_'||NEW.id,j.key,json_quote(j.value),json_extract(NEW.body,'$.created_at') FROM json_each(NEW.body,'$.seller_conditions') j WHERE true ON CONFLICT DO NOTHING;
INSERT INTO seller_conditions VALUES ('cond_'||NEW.id,{sid},{pid},NULL,COALESCE(json_extract(NEW.body,'$.seller_conditions'),'{{}}'),json_extract(NEW.body,'$.created_at'),NULL) ON CONFLICT DO NOTHING;
INSERT INTO runtime_links VALUES ('context',NEW.id,'task_'||NEW.id,NEW.id,'cond_'||NEW.id,NULL) ON CONFLICT DO NOTHING;
INSERT INTO context_cases SELECT NEW.id,j.value->>'$.case_id',NULL,'입력에 실제 제공된 사례',j.value FROM json_each(NEW.body,'$.past_cases') j WHERE EXISTS(SELECT 1 FROM cases c WHERE c.id=j.value->>'$.case_id') ON CONFLICT DO NOTHING;
''')
project('generations', '''
INSERT INTO proposals SELECT NEW.id||':'||(j.value->>'$.proposal_id'),NEW.id,j.value->>'$.proposal_id',j.value->>'$.action_code',j.value FROM json_each(NEW.body,'$.result.proposals') j WHERE j.value->>'$.proposal_id' IS NOT NULL ON CONFLICT DO NOTHING;
INSERT INTO runtime_links SELECT 'generation',NEW.id,l.task_id,l.context_id,l.condition_id,NEW.id FROM runtime_links l WHERE l.record_kind='context' AND l.record_id=NEW.context_id ON CONFLICT DO NOTHING;
''')
project('collector_snapshots',f'''
INSERT INTO stores(store_id,name) VALUES ({sid},{sid}) ON CONFLICT DO NOTHING;
INSERT INTO snapshots VALUES (json_extract(NEW.body,'$.snapshot_id'),{sid},json_extract(NEW.body,'$.collected_at'),json_array(NEW.id),NEW.body,json_object('status',NEW.status)) ON CONFLICT(snapshot_id) DO UPDATE SET collected_at=excluded.collected_at,manifest_json=excluded.manifest_json,quality_json=excluded.quality_json;
INSERT INTO ad_product_links SELECT 'auto:'||NEW.id||':'||(a.value->>'$.ad_id'),{sid},a.value->>'$.product_link.product_id',a.value->>'$.ad_id',a.value->>'$.product_link.valid_from',a.value->>'$.product_link.valid_to',a.value->>'$.product_link.verification',a.value->>'$.product_link.evidence',json_extract(NEW.body,'$.mapping_revision'),'collector' FROM json_each(NEW.body,'$.ad_inventory') a WHERE EXISTS(SELECT 1 FROM products p WHERE p.store_id={sid} AND p.product_id=a.value->>'$.product_link.product_id') ON CONFLICT DO NOTHING;
INSERT INTO api_connections SELECT {sid}||':'||p.value,{sid},p.value,NULL,CASE WHEN NEW.status='published' THEN 'collection_succeeded' ELSE 'collecting' END,CASE WHEN NEW.status='published' THEN json_extract(NEW.body,'$.collected_at') END FROM json_each('["commerce","searchad"]') p WHERE true ON CONFLICT(connection_id) DO UPDATE SET connection_status=excluded.connection_status,last_success_at=COALESCE(excluded.last_success_at,api_connections.last_success_at);
''')
msid="COALESCE((SELECT store_id FROM snapshots WHERE snapshot_id=json_extract(NEW.body,'$.context.snapshot_id')),'imwood')"
snap="json_extract(NEW.body,'$.context.snapshot_id')"
metrics=[]
# Archive retains all 180-day series. Relational observations index the exact period
# aggregates used for decisions, without copying every daily source/alias into D1.
for path,prefix in [('orders','orders'),('advertising.metrics','advertising')]:
 for field in ['previous','recent']:
  period=f"CASE WHEN m.key='recent_short_initial_quantity' THEN '{'previous_short' if field=='previous' else 'recent_short'}' ELSE '{field}' END"
  metrics.append(f"""INSERT INTO metric_observations(observation_id,snapshot_id,store_id,product_id,observed_date,metric_code,scope_json,value,unit,quality_status) SELECT {snap}||':'||NEW.product_id||':{prefix}.'||m.key||':{field}',{snap},{msid},NEW.product_id,COALESCE(json_extract(NEW.body,'$.context.periods.recent.end'),substr((SELECT collected_at FROM snapshots WHERE snapshot_id={snap}),1,10)),'{prefix}.'||m.key,json_object('basis','period_aggregate','source_ref',NEW.snapshot_id,'metric_ref','/analysis/{path.replace('.', '/')}/'||m.key,'field','{field}','period',json_extract(NEW.body,'$.context.periods.'||({period})),'evidence_refs',json_extract(m.value,'$.evidence_refs')),CAST(m.value->>'$.{field}' AS TEXT),m.value->>'$.unit',CASE WHEN m.value->>'$.{field}' IS NULL THEN 'unavailable' ELSE 'complete' END FROM json_each(NEW.body,'$.context.analysis.{path}') m WHERE m.type='object' AND m.value->>'$.unit' IS NOT NULL AND {snap} IS NOT NULL ON CONFLICT DO NOTHING;""")
project('collector_products',f'''
INSERT INTO products VALUES ({msid},NEW.product_id,COALESCE(json_extract(NEW.body,'$.context.product.name'),'상품 정보 미확보'),json_extract(NEW.body,'$.context.product.representative_image_url'),json_extract(NEW.body,'$.context.product.sale_status'),(SELECT collected_at FROM snapshots WHERE snapshot_id={snap})) ON CONFLICT(store_id,product_id) DO UPDATE SET name=excluded.name,representative_image_url=excluded.representative_image_url,sale_status=excluded.sale_status,last_collected_at=excluded.last_collected_at WHERE products.last_collected_at IS NULL OR excluded.last_collected_at>=products.last_collected_at;
INSERT INTO product_snapshots SELECT {snap},{msid},NEW.product_id,json_extract(NEW.body,'$.context.product') WHERE {snap} IS NOT NULL ON CONFLICT DO NOTHING;
{chr(10).join(metrics)}
''')
project('store_planning_versions', '''
INSERT INTO stores(store_id,name) VALUES (NEW.store_id,NEW.store_id) ON CONFLICT DO NOTHING;
INSERT INTO ad_product_links SELECT 'mapping:'||NEW.store_id||':'||NEW.revision||':'||j.key,NEW.store_id,j.value->>'$.product_id',j.value->>'$.ad_id',j.value->>'$.valid_from',j.value->>'$.valid_to',COALESCE(j.value->>'$.verification','seller_confirmed'),j.value->>'$.evidence',NEW.revision,'seller' FROM json_each(NEW.body,'$.settings.ad_product_links') j WHERE EXISTS(SELECT 1 FROM products p WHERE p.store_id=NEW.store_id AND p.product_id=j.value->>'$.product_id') ON CONFLICT DO NOTHING;
''')
project('product_seller_state', '''
INSERT INTO stores(store_id,name) VALUES ('imwood','아임우드') ON CONFLICT DO NOTHING;
INSERT INTO products SELECT 'imwood',NEW.product_id,'상품 정보 미확보',NULL,NULL,NULL WHERE true ON CONFLICT DO NOTHING;
INSERT INTO tasks VALUES ('seller_'||NEW.product_id||'_'||NEW.revision,'imwood',NEW.product_id,'decision','product',NULL,'{}',json_extract(NEW.body,'$.updated_at')) ON CONFLICT DO NOTHING;
INSERT INTO question_sets VALUES ('sellerqs_'||NEW.product_id||'_'||NEW.revision,'seller_'||NEW.product_id||'_'||NEW.revision,NULL,COALESCE(json_extract(NEW.body,'$.pattern_answers'),'[]'),NULL,json_extract(NEW.body,'$.updated_at')) ON CONFLICT DO NOTHING;
INSERT INTO question_answers SELECT 'sellerans_'||NEW.product_id||'_'||NEW.revision||'_'||j.key,'sellerqs_'||NEW.product_id||'_'||NEW.revision,j.key,json_quote(j.value),json_extract(NEW.body,'$.updated_at') FROM json_each(NEW.body,'$.seller_conditions') j WHERE true ON CONFLICT DO NOTHING;
INSERT INTO question_answers SELECT 'patternans_'||NEW.product_id||'_'||NEW.revision||'_'||j.key,'sellerqs_'||NEW.product_id||'_'||NEW.revision,'pattern_'||j.key,j.value,j.value->>'$.answered_at' FROM json_each(NEW.body,'$.pattern_answers') j WHERE true ON CONFLICT DO NOTHING;
INSERT INTO question_answers SELECT 'pairans_'||NEW.product_id||'_'||NEW.revision||'_'||j.key,'sellerqs_'||NEW.product_id||'_'||NEW.revision,'pair_'||j.key,j.value,j.value->>'$.answered_at' FROM json_each(NEW.body,'$.association_answers') j WHERE true ON CONFLICT DO NOTHING;
INSERT INTO seller_conditions VALUES ('sellercond_'||NEW.product_id||'_'||NEW.revision,'imwood',NEW.product_id,NULL,COALESCE(json_extract(NEW.body,'$.seller_conditions'),'{}'),json_extract(NEW.body,'$.updated_at'),NULL) ON CONFLICT DO NOTHING;
UPDATE seller_conditions SET valid_to=json_extract(NEW.body,'$.updated_at') WHERE store_id='imwood' AND product_id=NEW.product_id AND condition_id LIKE 'sellercond_%' AND condition_id!='sellercond_'||NEW.product_id||'_'||NEW.revision AND valid_to IS NULL;
INSERT INTO operation_events SELECT 'calendar_'||NEW.product_id||'_'||j.value->>'$.id'||'_'||NEW.revision,'imwood',NEW.product_id,NULL,j.value->>'$.date','calendar',j.value,'seller' FROM json_each(NEW.body,'$.events') j WHERE true ON CONFLICT DO NOTHING;
''')
project('decisions', '''
INSERT INTO stores(store_id,name) VALUES (NEW.store_id,NEW.store_id) ON CONFLICT DO NOTHING;
INSERT INTO decision_targets SELECT NEW.id,p.proposal_id,NULL FROM proposals p WHERE p.generation_id=NEW.generation_id AND p.local_proposal_id=NEW.proposal_id ON CONFLICT DO NOTHING;
''')
project('executions', '''
INSERT INTO stores(store_id,name) VALUES (NEW.store_id,NEW.store_id) ON CONFLICT DO NOTHING;
INSERT INTO products SELECT NEW.store_id,NULLIF(NEW.product_id,''),'상품 정보 미확보',NULL,NULL,NULL WHERE NULLIF(NEW.product_id,'') IS NOT NULL ON CONFLICT DO NOTHING;
INSERT INTO operation_events SELECT 'execution_'||NEW.id,NEW.store_id,NULLIF(NEW.product_id,''),NEW.id,json_extract(NEW.body,'$.executed_at'),'execution',NEW.body,'seller' WHERE json_extract(NEW.body,'$.state')='executed' ON CONFLICT(event_id) DO UPDATE SET occurred_at=excluded.occurred_at,change_json=excluded.change_json;
''')
project('performance_reviews', '''
INSERT INTO metric_comparisons SELECT NEW.id||':'||j.key,NEW.id,j.key,json_object('before_start',json_extract(NEW.body,'$.before_start'),'before_end',json_extract(NEW.body,'$.before_end'),'after_start',json_extract(NEW.body,'$.after_start'),'after_end',json_extract(NEW.body,'$.after_end'),'source',json_extract(NEW.body,'$.source'),'snapshot_id',json_extract(NEW.body,'$.snapshot_id')),CAST(j.value->>'$.previous' AS TEXT),CAST(j.value->>'$.recent' AS TEXT),CAST(j.value->>'$.difference' AS TEXT),CAST(j.value->>'$.change_percent' AS TEXT),j.value->>'$.unit',json_array(json_extract(NEW.body,'$.evidence')),json_object('status',j.value->>'$.status','outcome_type',json_extract(NEW.body,'$.outcome_type')) FROM json_each(NEW.body,'$.comparison') j WHERE true ON CONFLICT DO NOTHING;
''')
# Mirror content into the common generation lineage, without changing original content records.
project('content_generations', '''
INSERT INTO stores(store_id,name) VALUES (NEW.store_id,NEW.store_id) ON CONFLICT DO NOTHING;
INSERT INTO products SELECT NEW.store_id,NEW.product_id,COALESCE(json_extract(NEW.body,'$.input.facts.product_name'),'상품 정보 미확보'),NULL,NULL,NULL WHERE NEW.product_id IS NOT NULL ON CONFLICT DO NOTHING;
INSERT INTO contexts SELECT 'brandctx_'||NEW.id,json_object('context_id','brandctx_'||NEW.id,'store_id',NEW.store_id,'created_at',json_extract(NEW.body,'$.created_at'),'seller_conditions',json_object(),'brand_profile',json_extract(NEW.body,'$.input.facts')) WHERE NEW.context_id IS NULL ON CONFLICT DO NOTHING;
INSERT INTO generations SELECT NEW.id,COALESCE(NEW.context_id,'brandctx_'||NEW.id),json_set(NEW.body,'$.generation_id',NEW.id,'$.context_id',COALESCE(NEW.context_id,'brandctx_'||NEW.id),'$.result.type','content','$.record_kind','content') WHERE true ON CONFLICT(id) DO UPDATE SET body=excluded.body;
INSERT INTO tasks VALUES ('task_'||NEW.id,NEW.store_id,NEW.product_id,'content',CASE WHEN NEW.product_id IS NULL THEN 'store' ELSE 'product' END,json_extract(NEW.body,'$.input.brief.channel'),COALESCE(json_extract(NEW.body,'$.input.brief'),'{}'),json_extract(NEW.body,'$.created_at')) ON CONFLICT DO NOTHING;
INSERT INTO runtime_links VALUES ('content',NEW.id,'task_'||NEW.id,COALESCE(NEW.context_id,'brandctx_'||NEW.id),NULL,NEW.id) ON CONFLICT DO NOTHING;
''')
project('content_draft_versions', '''
INSERT INTO content_versions SELECT NEW.id,NEW.generation_id,NEW.parent_version_id,json_extract(g.body,'$.input.brief.channel'),NEW.body,json_extract(NEW.body,'$.author_type'),json_extract(NEW.body,'$.created_at') FROM content_generations g WHERE g.id=NEW.generation_id ON CONFLICT DO NOTHING;
''')
# Only an explicit reported publication creates an executed action. Drafts do not imply execution.
project('content_publications', '''
INSERT INTO decisions SELECT 'dec_'||NEW.id,v.generation_id,NEW.version_id,COALESCE(g.product_id,''),g.store_id,'publication_decision_'||NEW.id,json_object('id','dec_'||NEW.id,'generation_id',v.generation_id,'context_id',COALESCE(g.context_id,'brandctx_'||g.id),'product_id',g.product_id,'store_id',g.store_id,'content_version_id',NEW.version_id,'choice','accept','reason','검증된 문안의 실제 게시를 판매자가 기록','created_at',json_extract(NEW.body,'$.created_at'),'proposal',json_object('title','콘텐츠 게시','action_code','PUBLISH_CONTENT'),'request',json_object('idempotency_key','publication_decision_'||NEW.id)) FROM content_versions v JOIN content_generations g ON g.id=v.generation_id WHERE v.content_version_id=NEW.version_id ON CONFLICT DO NOTHING;
INSERT INTO decision_targets VALUES ('dec_'||NEW.id,NULL,NEW.version_id) ON CONFLICT DO NOTHING;
INSERT INTO executions SELECT 'exe_'||NEW.id,'dec_'||NEW.id,COALESCE(g.product_id,''),g.store_id,1,'publication_execution_'||NEW.id,json_object('id','exe_'||NEW.id,'decision_id','dec_'||NEW.id,'generation_id',g.id,'context_id',COALESCE(g.context_id,'brandctx_'||g.id),'product_id',g.product_id,'store_id',g.store_id,'revision',1,'state','executed','executed_at',json_extract(NEW.body,'$.posted_at'),'change_description','콘텐츠 게시: '||json_extract(NEW.body,'$.url'),'concurrent_changes',json_array(),'proposal',json_object('title','콘텐츠 게시','action_code','PUBLISH_CONTENT'),'content_version_id',NEW.version_id,'created_at',json_extract(NEW.body,'$.created_at')) FROM content_versions v JOIN content_generations g ON g.id=v.generation_id WHERE v.content_version_id=NEW.version_id ON CONFLICT DO NOTHING;
INSERT INTO execution_verifications VALUES ('ver_'||NEW.id,'exe_'||NEW.id,'publication_confirmation_'||NEW.id,json_object('id','ver_'||NEW.id,'execution_id','exe_'||NEW.id,'method','seller_confirmation','result','confirmed','evidence','판매자가 게시 URL과 날짜를 제출','created_at',json_extract(NEW.body,'$.created_at'))) ON CONFLICT DO NOTHING;
INSERT INTO publications VALUES (NEW.id,'exe_'||NEW.id,NEW.version_id,json_extract(NEW.body,'$.channel'),json_extract(NEW.body,'$.url'),json_extract(NEW.body,'$.posted_at'),NULL,'seller_reported') ON CONFLICT DO NOTHING;
''')
for kind,table,field in [('domain','domain_policy_versions','policy'),('harness','harness_policy_versions','settings'),('content','content_policy_versions','settings')]:
 project(table,f"INSERT INTO policy_versions SELECT '{kind}-r'||NEW.revision,'{kind}',COALESCE(json_extract(NEW.body,'$.{field}'),'{{}}'),'[]',COALESCE(json_extract(NEW.body,'$.policy_digest'),json_extract(NEW.body,'$.digest')),json_extract(NEW.body,'$.created_at') WHERE true ON CONFLICT DO NOTHING;")
project('harness_check_runs', '''
INSERT INTO eval_cases SELECT 'ec_'||NEW.id,json_extract(NEW.body,'$.context_id'),'harness-history-v1','test',json_object('annotation_status','unannotated','source','harness_check_runs','reference',NEW.id) WHERE EXISTS(SELECT 1 FROM contexts WHERE id=json_extract(NEW.body,'$.context_id')) AND json_extract(NEW.body,'$.mode')!='development_request' ON CONFLICT DO NOTHING;
INSERT INTO eval_runs SELECT 'er_'||NEW.id,'harness-history-v1',COALESCE(json_extract(NEW.body,'$.variant'),'manual_test'),json_extract(NEW.body,'$.generation.model'),json_object('harness_revision',json_extract(NEW.body,'$.harness_revision'),'settings',json_extract(NEW.body,'$.settings'),'mode',json_extract(NEW.body,'$.mode')),json_extract(NEW.body,'$.created_at') WHERE EXISTS(SELECT 1 FROM eval_cases WHERE eval_case_id='ec_'||NEW.id) ON CONFLICT DO NOTHING;
INSERT INTO eval_results SELECT 'eres_'||NEW.id,'er_'||NEW.id,'ec_'||NEW.id,NULL,COALESCE(json_extract(NEW.body,'$.code_validation'),'{}'),COALESCE(json_extract(NEW.body,'$.quality_review'),'{}'),'{}',json_object('usage',json_extract(NEW.body,'$.generation.usage'),'latency_ms',json_extract(NEW.body,'$.generation.latency_ms')) WHERE EXISTS(SELECT 1 FROM eval_cases WHERE eval_case_id='ec_'||NEW.id) ON CONFLICT(eval_result_id) DO UPDATE SET code_checks_json=excluded.code_checks_json,judge_scores_json=excluded.judge_scores_json,efficiency_json=excluded.efficiency_json;
''')
# Dependencies determine backfill order. UPDATE fires projection triggers atomically for each record.
for table in ['collector_snapshots','collector_products','collector_snapshots','contexts','generations','store_planning_versions','product_seller_state','decisions','executions','performance_reviews','content_generations','content_draft_versions','content_publications','domain_policy_versions','harness_policy_versions','content_policy_versions','harness_check_runs']:
 sql(f'UPDATE {table} SET body=body;')
sql("INSERT OR IGNORE INTO context_cases SELECT c.id,j.value->>'$.case_id',NULL,'입력에 실제 제공된 사례',j.value FROM contexts c,json_each(c.body,'$.past_cases') j WHERE EXISTS(SELECT 1 FROM cases k WHERE k.id=j.value->>'$.case_id');")
# File references are versioned knowledge; no claim that they are already reviewed training answers.
for id,topic,ref,url in [('onepoint','마케팅 실행 사례','docs/onepoint-marketing-knowledge.md','https://1point.kr/blog/best-practices/'),('decision-domain','의사결정 기준','config/domain.v1.json',None),('output-harness','출력 검증 기준','config/output.v1.json',None),('channel-content','채널 콘텐츠 기준','config/content.v1.json',None)]:
 q=lambda x:"NULL" if x is None else "'"+x.replace("'","''")+"'"
 sql('INSERT INTO domain_documents VALUES ('+','.join(map(q,[id,'repository-v1',topic,None,url,ref,'team_review_required',None]))+');')
text='\n'.join(parts)
text=text.replace('WHERE (d.value', 'WHERE (d.value')
text=re.sub(r"([a-z]+\.value)->>('\$[^']*')",r"(\1->>\2)",text)
text=re.sub(r"(INSERT INTO metric_observations.*?WHERE .*?) ON CONFLICT DO NOTHING;",r"\1 ON CONFLICT DO UPDATE SET last_seen_snapshot_id=excluded.snapshot_id,last_seen_at=(SELECT collected_at FROM snapshots WHERE snapshot_id=excluded.snapshot_id) WHERE metric_observations.last_seen_at IS NULL OR (SELECT collected_at FROM snapshots WHERE snapshot_id=excluded.snapshot_id)>=metric_observations.last_seen_at;",text)

(ROOT/'deploy/cloudflare/migrations/0011_service_erd.sql').write_text(text)
