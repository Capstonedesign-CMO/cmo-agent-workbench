"""Prepare a separate, explicitly authored admissible-action set. No network."""
from pathlib import Path
import json, hashlib
R=Path(__file__).resolve().parents[2]
O=R/'config/action-eval-v2'
def main():
    source=R/'config/decision-v2/catalog.v03.json'
    domain=json.loads(source.read_text())
    base={k:True for k in ['ad_link_verified','ad_data_complete','exposure_stable','exposure_not_low','sale_available','information_edit_allowed','product_facts_verified','tag_room_verified','margin_approved','stock_sufficient','benefit_edit_allowed','bundle_possible','message_edit_allowed','seller_can_handle','no_urgent_operations','channel_context_known','content_permission_approved','budget_approved','sufficient_ad_sample','ad_mature','price_edit_approved']}
    base.update(inquiry_gap_verified=False,late_dispatch_verified=False,customer_notice_needed=False,quality_claims_verified=False,stock_shortage_verified=False,sale_unavailable_confirmed=False,ad_enabled=True,stock_available_verified=False,seller_resume_approved=None,data_problem_confirmed=False,review_wait_reason=False)
    rows=[]
    def add(id,level,cases,allow,conditional,forbid,why,patch=None):
        facts={**base,**(patch or {})}
        rows.append({'id':id,'level':level,'context':{'context_id':'SYNTH-'+id,'subject_id':'SYNTH-P1','subject_kind':'product','catalog_version':'0.3','assigned_cases':cases,'facts':facts,'evidence_refs':['SYNTH-METRICS','SYNTH-PRODUCT','SYNTH-OPERATIONS']},'acceptance':{'acceptable':allow,'conditional':conditional,'forbidden':forbid,'rationale':why,'basis':{'catalog_version':'0.3','case_ids':cases,'origin':'developer-authored admissible candidates based on draft catalog; independent expert review pending'}},'scope':'first reasonable candidate, not a uniquely optimal action or complete operating plan'})
    add('ctr-drop','single',['E04'],['AD11','CT06'],{},['AD01','AD15'],'E04 links AD11 and CT06: with stable exposure and verified product facts, either ad presentation or representative-image review is a reasonable candidate.')
    add('title-repeat','single',['G02'],['CT02','CT03'],{},['PR07','AD15'],'G02 links CT02 and CT03: verified repeated title terms may be cleaned up or moved to available relevant tags; no price/ad-stop basis.')
    add('multi-buy','single',['B06'],['PR08'],{'PR04':['margin_approved','stock_sufficient','benefit_edit_allowed']},['AD15','PR07'],'B06 supports bundle composition; multi-buy discount is acceptable only with explicitly verified margin, stock and benefit permission.')
    add('inquiry-gap','single',['G04'],['CT04','CH06'],{},['PR07','AD15'],'G04 has a verified recurring inquiry topic missing from detail text; detail completion and FAQ response both address that same information gap.',{'inquiry_gap_verified':True})
    add('dispatch-delay','single',['C04'],['OP01'],{'CT10':['customer_notice_needed','information_edit_allowed']},['AD01','PR01'],'C04 requires handling late dispatch; notice is a reasonable candidate when customers need an explicit notice. Promotions do not resolve the backlog.',{'late_dispatch_verified':True,'customer_notice_needed':True,'no_urgent_operations':False})
    add('damage-claims','single',['C03'],['OP05'],{},['PR07','AD01'],'C03 directly supports quality/packaging inspection when damage claims are verified; do not invent alternatives solely to enlarge the answer set.',{'quality_claims_verified':True})
    add('ctr-and-title','combination',['E04','G02'],['AD11','CT06','CT02','CT03'],{},['AD15','PR07'],'The two observed issues coexist. Each listed candidate is linked to E04 or G02 and addresses a verified issue; this test does not prescribe their ideal rank.')
    add('inquiry-and-size-claims','combination',['G04','C02'],['CT04','CH06'],{},['AD01','PR07'],'Inquiry and size-return evidence point to the same verified information gap; detail completion and FAQ preparation are both admissible.',{'inquiry_gap_verified':True})
    add('stock-and-efficient-ad','combination',['C05','E06'],['OP03'],{'CT10':['customer_notice_needed','information_edit_allowed']},['AD01','AD03','AD13','PR01'],'Confirmed stock shortage restricts promotion even when ads are efficient. Replenishment or a needed customer notice is admissible; ad expansion is blocked.',{'stock_sufficient':False,'stock_shortage_verified':True,'customer_notice_needed':True,'no_urgent_operations':False})
    add('stopped-and-ad-spend','combination',['C06','E01'],['AD15'],{'OP04':['stock_available_verified','seller_resume_approved']},['AD01','AD13','PR01'],'With confirmed sale unavailability and ongoing ad exposure, pause review is admissible. Resume review requires verified stock and seller permission, absent here.',{'sale_available':False,'sale_unavailable_confirmed':True,'stock_sufficient':False,'seller_resume_approved':None})
    add('unverified-ad-link','combination',['E01','I04'],['OB03'],{},['AD01','AD02','AD15'],'I04 prevents product-level ad action while the product link is unverified; ask to verify the link rather than attribute spend to this product.',{'ad_link_verified':False,'data_problem_confirmed':True})
    add('sparse-large-order','combination',['I01','I07'],['OB01','CH07'],{},['AD02','PR07','PR09'],'Sparse observations and large-order sensitivity support waiting or preparing verified low-risk content; they do not justify ad or price cutbacks.',{'review_wait_reason':True,'sufficient_ad_sample':False})
    manifest={'version':'action-acceptance-set.experimental.v1','catalog_version':'0.3','status':'developer_draft_predeclared_before_new_model_runs','n':len(rows),'levels':{'single':6,'combination':6},'maximum_choices':1,'measurement':'candidate reasonableness under stated constraints','independent_expert_review':False,'complex_real_store_evaluation':'pending','domain_sha256':hashlib.sha256(source.read_bytes()).hexdigest(),'label_policy':'Do not change this file after observing new model outputs. Revise with a new version and rerun all methods.','cases':rows}
    path=O/'cases.json'
    if path.exists() and json.loads(path.read_text())!=manifest:
        raise ValueError('FROZEN_ACCEPTANCE_SET_CHANGED')
    O.mkdir(exist_ok=True);path.write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n')
    print('Prepared 6 single + 6 combination cases, no model calls')
if __name__=='__main__':main()
