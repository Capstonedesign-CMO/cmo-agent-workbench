"""Product detail parsing, adapted from the team's TextOnly/clean implementation.
Source: cmo-main.zip/decision_agent/material_content.py (2026-10-04).
Preserve block order and image references for subsequent local OCR; do not execute HTML.
"""
import re
import unicodedata
from html.parser import HTMLParser


def clean_text(text):
    text = unicodedata.normalize('NFC', str(text))
    text = re.sub(r'https?://[^\s<>]+', '[URL 제거]', text, flags=re.I)
    text = re.sub(r'[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}', '[이메일 제거]', text)
    text = re.sub(r'(?<!\d)(?:0(?:10|1[16789]|2|[3-6][1-5]|70))[ -]?\d{3,4}[ -]?\d{4}(?!\d)', '[연락처 제거]', text)
    text = ''.join(c for c in text if not unicodedata.category(c).startswith('C') or c in '\n\t')
    return re.sub(r'[ \t]+', ' ', text).strip()


class DetailParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.hidden = []
        self.blocks = []
        self.parts = []

    def flush(self):
        text = clean_text(' '.join(self.parts))
        if text:
            self.blocks.append({'type': 'text', 'text': text})
        self.parts = []

    def handle_starttag(self, tag, attrs):
        if tag in ('script', 'style', 'noscript', 'svg', 'iframe', 'object', 'template'):
            self.hidden.append(tag)
        elif tag not in ('br', 'hr', 'img', 'input', 'meta', 'link', 'source', 'embed', 'wbr') and self.hidden:
            self.hidden.append(tag)
        if self.hidden:
            return
        if tag in ('p', 'div', 'li', 'br', 'tr', 'section', 'h1', 'h2', 'h3', 'img'):
            self.flush()
        if tag == 'img':
            attrs = dict(attrs)
            url = attrs.get('src') or attrs.get('data-src')
            if url and url.startswith(('https://', 'http://')):
                self.blocks.append({'type': 'image', 'source_url': url, 'alt': clean_text(attrs.get('alt', ''))})

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        self.handle_endtag(tag)

    def handle_endtag(self, tag):
        if tag in self.hidden:
            self.hidden = self.hidden[:len(self.hidden)-1-self.hidden[::-1].index(tag)]
        if not self.hidden and tag in ('p', 'div', 'li', 'tr', 'section', 'h1', 'h2', 'h3'):
            self.flush()

    def handle_data(self, data):
        if not self.hidden:
            self.parts.append(data)


def parse_detail_html(html):
    if not isinstance(html, str) or len(html) > 1_000_000:
        raise ValueError('HTML은 100만 자 이하의 문자열이어야 합니다')
    parser = DetailParser()
    parser.feed(html)
    parser.close()
    parser.flush()
    return {'text': '\n'.join(b['text'] for b in parser.blocks if b['type'] == 'text'),
            'blocks': parser.blocks, 'input_mode': 'raw_html', 'html_character_count': len(html)}
