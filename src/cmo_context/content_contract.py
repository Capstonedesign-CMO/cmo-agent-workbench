"""Channel content contracts; Cloudflare routes implement the current content MVP."""
from typing import Literal
from pydantic import BaseModel, ConfigDict, Field, HttpUrl

class Strict(BaseModel):
    model_config = ConfigDict(extra='forbid')

class ContentBrief(Strict):
    channel: Literal['blog', 'threads', 'x', 'daangn']
    goal: Literal['introduce', 'purchase', 'offer']
    audience: str = Field(default='', max_length=200)
    focus: str = Field(default='', max_length=500)
    tone: Literal['calm', 'friendly'] = 'calm'
    store_facts: str = Field(default='', max_length=3000)
    verified_offer: str = Field(default='', max_length=1000)
    offer_confirmed: bool = False
    landing_url: HttpUrl | None = None

class ContentCreate(Strict):
    target_type: Literal['product', 'store']
    product_id: str | None = Field(default=None, min_length=1, max_length=80)
    brief: ContentBrief
    idempotency_key: str = Field(min_length=8, max_length=100, pattern=r'^[a-zA-Z0-9_-]+$')

class ContentClaim(Strict):
    text: str = Field(min_length=1, max_length=500)
    source_ref: str = Field(min_length=1, max_length=100)
    source_quote: str = Field(min_length=1, max_length=1000)

class ContentOutput(Strict):
    title: str = Field(max_length=120)
    body: str = Field(min_length=1, max_length=6000)
    hashtags: list[str] = Field(max_length=8)
    claims: list[ContentClaim] = Field(max_length=30)
    warnings: list[str] = Field(max_length=6)

class ContentVersionCreate(Strict):
    expected_revision: int = Field(ge=0)
    title: str = Field(max_length=120)
    body: str = Field(min_length=1, max_length=6000)
    hashtags: list[str] = Field(max_length=8)
    idempotency_key: str = Field(min_length=8, max_length=100, pattern=r'^[a-zA-Z0-9_-]+$')

class ContentPublication(Strict):
    version_id: str = Field(min_length=1, max_length=100)
    posted_at: str = Field(min_length=10, max_length=40)
    url: HttpUrl
    confirmed: Literal[True]
    idempotency_key: str = Field(min_length=8, max_length=100, pattern=r'^[a-zA-Z0-9_-]+$')
