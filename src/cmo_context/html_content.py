import re
from html.parser import HTMLParser
from urllib.parse import urlparse


class ContentParser(HTMLParser):
    """Text-only extraction; not a browser, OCR tool, or HTML renderer."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self.images: list[str] = []
        self.hidden: list[str] = []

    def handle_starttag(self, tag, attrs):
        if tag in {"script", "style", "noscript", "template"}:
            self.hidden.append(tag)
        if self.hidden:
            return
        attrs = dict(attrs)
        if tag == "img":
            src = attrs.get("src", "")
            if urlparse(src).scheme in {"https", "http"} and src not in self.images:
                self.images.append(src)
        if tag in {"p", "div", "li", "br", "tr", "h1", "h2", "h3", "section"}:
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if self.hidden:
            if self.hidden[-1] == tag:
                self.hidden.pop()
            return
        if tag in {"p", "div", "li", "tr", "h1", "h2", "h3", "section"}:
            self.parts.append("\n")

    def handle_data(self, data):
        if not self.hidden:
            self.parts.append(data)


def extract_content(html: str | None, max_chars: int):
    if html is None:
        return None, [], "missing"
    parser = ContentParser()
    parser.feed(html)
    text = "\n".join(
        re.sub(r"\s+", " ", line).strip()
        for line in "".join(parser.parts).splitlines() if line.strip()
    )
    status = "truncated" if len(text) > max_chars else "available"
    return text[:max_chars], parser.images, status

