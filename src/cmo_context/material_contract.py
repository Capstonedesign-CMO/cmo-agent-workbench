from typing import Literal
from pydantic import BaseModel, Field

class ProductFact(BaseModel):
    key: str
    label: str
    values: list[str]
    unit: str | None = None
    status: Literal['api_observed','review_confirmed']
    evidence_refs: list[str] = Field(min_length=1)

class ProductFactsArtifact(BaseModel):
    schema_version: Literal['product-facts-0.1.0']
    policy_version: str
    policy_digest: str
    product_id: str
    channel_product_id: str
    observed_at: str | None
    artifact_id: str
    source_snapshot_id: str | None = None
    coverage: dict = Field(default_factory=dict)
    facts: list[ProductFact]
    excluded_fields: list[str]
    pending_review_fields: list[str]
    missing_fields: list[str]
    evidence: dict
    scope: str
