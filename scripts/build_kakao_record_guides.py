"""Render original, square chat-input illustrations for Kakao's record help."""
from pathlib import Path
import json
import subprocess
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'deploy/cloudflare/kakao-assets/kakao-guide'
FONT = '/System/Library/Fonts/AppleSDGothicNeo.ttc'

def render(guide):
    applied = guide['mode'] == 'applied'
    image = Image.new('RGB', (1000, 1000), '#edf3ee')
    d = ImageDraw.Draw(image)
    def text(x, y, value, size=34, bold=False, color='#172e25'):
        f = ImageFont.truetype(FONT, size, index=6 if bold else 0)
        d.multiline_text((x, y), value, font=f, fill=color, spacing=14)
    def box(x, y, right, bottom, fill='#ffffff'):
        d.rounded_rectangle((x, y, right, bottom), radius=22, fill=fill)
    def wrap(value, width=660, size=32):
        f = ImageFont.truetype(FONT, size, index=0)
        lines, line = [], ''
        for char in value:
            if d.textlength(line + char, font=f) > width:
                lines.append(line)
                line = ''
            line += char
        if line:
            lines.append(line)
        assert len(lines) <= 5, value
        return '\n'.join(lines)
    label = '적용했어요' if applied else '확인 내용 남기기'
    text(60, 38, 'CMO  ·  기록 방법 예시', 30, True, '#28654a')
    text(60, 90, '바꾼 내용, 이렇게 남겨요' if applied else '확인한 내용, 이렇게 남겨요', 47, True)
    box(44, 177, 956, 916, '#becfd9')
    text(77, 205, '① 안내 카드의 버튼 누르기', 33, True)
    box(77, 263, 605, 327)
    text(106, 275, label, 34, True)
    text(77, 365, '② 내 내용을 채팅으로 전송 · 아래는 가상 예시', 30, True)
    box(190, 425, 922, 663, '#fee500')
    text(220, 449, wrap(guide['example']), 32)
    if applied:
        text(77, 692, '③ 실제 적용일을 선택하면 저장', 33, True)
        box(77, 748, 610, 810)
        text(103, 760, '실제 적용일을 선택해 주세요.', 30)
        box(365, 834, 618, 894, '#fee500')
        text(404, 845, '오늘 적용', 32, True)
    else:
        text(77, 692, '③ 저장 완료 안내 확인', 33, True)
        box(77, 748, 745, 884)
        text(104, 772, '확인 기록을 남겼어요.\n설정 변경 기록과는 구분해요.', 32)
    text(60, 946, '그림은 작성 예시예요. 실제 확인한 내용으로 바꿔 보내주세요.', 27, color='#39574a')
    OUT.mkdir(parents=True, exist_ok=True)
    image.save(OUT / (guide['image'] + '.png'), optimize=True)

if __name__ == '__main__':
    code = """import {ACTION_CATALOG} from './deploy/cloudflare/generated/action-catalog-v05.mjs';
import {sellerRecordGuide} from './deploy/cloudflare/kakao-record-guide.mjs';
const guides=[...ACTION_CATALOG.actions.map(a=>a.id),'UNKNOWN'].flatMap(id=>['checked','applied'].map(mode=>sellerRecordGuide({action_id:id,action:{}},mode)));
guides.push(sellerRecordGuide({action_id:'OB02',action:{steps:['품절 여부 확인']}},'checked'));
console.log(JSON.stringify(guides));"""
    guides = json.loads(subprocess.check_output(['node', '--input-type=module', '-e', code], cwd=ROOT, text=True))
    for guide in guides:
        render(guide)
    print(f'Rendered {len(guides)} action-specific record illustrations')
