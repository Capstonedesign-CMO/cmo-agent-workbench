"""Copy the current workbench and selected experiment artifacts to gateway assets."""
import argparse
import json
from pathlib import Path
import re
import shutil

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "src/cmo_context/web"
CLOUD = ROOT / "deploy/cloudflare/public"
LAB = ROOT / "config/content-lab"
EXPERIMENT = ROOT / "output/content-sol-click-abcd-five-20261111"
REPORT = "크모_Sol_ABCD_상품당_100명_비교_결과보고서.html"
VARIANTS = {
    "A": ("기존 작성 방식", "a-baseline.md"),
    "B": ("후킹·본문·CTA", "b-pure.md"),
    "C": ("채널별 레퍼런스", "c-reference.md"),
    "C+": ("레퍼런스 원문 발췌 추가", "c-reference.md"),
    "D": ("파소나", "d-pasona.md"),
}
REPORT_DATA = ("protocol-100.json", "summary-100.json", "posts-100.json")


def build_workbench_assets(public=CLOUD, *, require_report=False):
    assets = public / "workbench-assets"
    for name in ("workspace", "content-lab"):
        shutil.copytree(WEB / name, assets / name, dirs_exist_ok=True)
    lab = assets / "content-lab"
    guides = {key: {"label": label, "guideline": (LAB / filename).read_text(encoding="utf-8")}
              for key, (label, filename) in VARIANTS.items()}
    for filename, key in (("b-principles.json", "principles_version"), ("b-evaluation.json", "rubric_version")):
        shutil.copyfile(LAB / filename, lab / filename)
        guides["B"][key] = json.loads((LAB / filename).read_text(encoding="utf-8"))["version"]
    guides["B"]["guideline"] = (LAB / "b-principles.json").read_text(encoding="utf-8")
    (lab / "setup-guides.json").write_text(json.dumps(guides, ensure_ascii=False), encoding="utf-8")
    report = EXPERIMENT / REPORT
    if not report.is_file():
        if require_report:
            raise FileNotFoundError(report)
        target = lab / "reports"
        target.mkdir(exist_ok=True)
        (target / "sol-abcd-100.html").write_text(
            '<!doctype html><html lang="ko"><meta charset="utf-8">'
            '<title>콘텐츠 비교 기록</title><main><h1>콘텐츠 비교 기록</h1>'
            '<p>현재 환경에 이전 실험 보고서가 없습니다.</p>'
            '<p><a href="/content/lab">홍보 지침 실험 열기</a></p></main></html>',
            encoding="utf-8",
        )
        return
    target = lab / "reports"
    target.mkdir(exist_ok=True)
    for filename in REPORT_DATA:
        shutil.copyfile(EXPERIMENT / filename, target / filename)
    html = report.read_text(encoding="utf-8")
    for filename in ("inputs-100.json", "ballots-100.json", "requests.jsonl"):
        html = re.sub(rf' · <a href="{re.escape(filename)}">[^<]+</a>', "", html)
    for filename in REPORT_DATA:
        html = html.replace(f'href="{filename}"', f'href="/workbench-assets/content-lab/reports/{filename}"')
    html = html.replace("<header><p>CMO 콘텐츠 실험</p>", '<header><p><a style="color:#d9ebe0" href="/content/lab">← 콘텐츠 실험</a></p>')
    (target / "sol-abcd-100.html").write_text(html, encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--public", type=Path, default=CLOUD)
    parser.add_argument("--require-report", action="store_true")
    args = parser.parse_args()
    build_workbench_assets(args.public, require_report=args.require_report)
