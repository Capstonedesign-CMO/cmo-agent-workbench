"""Render the example diagrams used by the Kakao action cards. Requires Pillow."""
import argparse
import json
from pathlib import Path
import subprocess

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
FONTS = '/System/Library/Fonts/AppleSDGothicNeo.ttc'
PALETTES = {
    'AD': ('#ecf3ff', '#e0ebfc', '#23598e'),
    'OB': ('#eff4f0', '#e0f1e6', '#28694e'),
    'CH': ('#f1effa', '#ece5f9', '#614c87'),
    'OP': ('#f8f1e6', '#f8ecd6', '#835529'),
    'PR': ('#faeef3', '#f9e4ef', '#8e3d61'),
}
FAMILY_LABELS = {'AD': '광고', 'OB': '점검', 'CH': '스토어 전시', 'OP': '재고', 'PR': '고객 혜택'}


def render(action, step, index, total, font_path, output):
    background, highlight, accent = PALETTES[action[:2]]
    image = Image.new('RGB', (800, 800), background)
    draw = ImageDraw.Draw(image)

    def text(x, y, value, size, color='#192a26', bold=False, width=640):
        face = 6 if bold and font_path == FONTS else 0
        font = ImageFont.truetype(font_path, size, index=face)
        while draw.textlength(value, font=font) > width:
            size -= 1
            font = ImageFont.truetype(font_path, size, index=face)
        draw.text((x, y), value, font=font, fill=color, anchor='lt')

    draw.rounded_rectangle((44, 45, 756, 755), 36, fill='#ffffff')
    draw.rounded_rectangle((80, 80, 248, 132), 26, fill=highlight)
    text(102, 93, f'STEP  {index:02d} / {total:02d}', 23, accent, True)
    text(550, 94, '크모 · 안내 예시', 22, '#52675d', width=160)
    text(80, 162, step['title'], 49, bold=True)
    text(80, 235, f"{FAMILY_LABELS[action[:2]]} · 이 단계에서 확인할 항목", 27, accent)
    for row_index, (label, value) in enumerate(step['rows']):
        y = 309 + row_index * 107
        fill = highlight if row_index == len(step['rows']) - 1 else background
        draw.rounded_rectangle((80, y, 720, y + 88), 18, fill=fill)
        draw.ellipse((101, y + 24, 142, y + 65), fill=accent)
        text(115, y + 33, str(row_index + 1), 22, '#ffffff', True)
        text(161, y + 27, label, 29, bold=True, width=248)
        text(416, y + 29, value, 26, '#405b51', width=275)
    text(80, 681, '실제 값과 조건은 크모 근거 카드에서 확인하세요.', 24, '#52675d')
    image.save(output / (step['image'] + '.png'), optimize=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--font', default=FONTS, help='Path to a Korean font file')
    args = parser.parse_args()
    guides = json.loads(subprocess.check_output([
        'node', '--input-type=module', '-e',
        "import {actionGuides} from './deploy/cloudflare/kakao-guides.mjs'; console.log(JSON.stringify(actionGuides));",
    ], cwd=ROOT, text=True))
    output = ROOT / 'deploy/cloudflare/kakao-assets/kakao-guide'
    output.mkdir(parents=True, exist_ok=True)
    for action, steps in guides.items():
        for index, step in enumerate(steps, 1):
            if 'rows' in step:
                render(action, step, index, len(steps), args.font, output)


if __name__ == '__main__':
    main()
