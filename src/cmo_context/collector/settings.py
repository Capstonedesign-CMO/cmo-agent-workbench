import os
from pathlib import Path
from typing import Literal
from pydantic import BaseModel, Field, SecretStr, ValidationError, model_validator


class Settings(BaseModel):
    store_id: str = 'imwood'
    api_token: SecretStr = SecretStr('')
    commerce_client_id: str = ''
    commerce_client_secret: SecretStr = SecretStr('')
    commerce_type: Literal['SELF', 'SELLER'] = 'SELF'
    commerce_account_id: str = ''
    searchad_license: SecretStr = SecretStr('')
    searchad_secret: SecretStr = SecretStr('')
    searchad_customer_id: str = ''
    data_dir: Path = Path('var/collector')
    policy_path: Path = Path('config/domain.v1.json')
    links_path: Path | None = None
    expected_ipv4: str = ''
    request_interval: float = Field(default=0.3, ge=0.05, le=10)
    retry_count: int = Field(default=2, ge=0, le=3)
    max_pages: int = Field(default=1000, ge=1, le=10000)
    max_ads: int = Field(default=300, ge=1, le=5000)
    max_days: int = Field(default=180, ge=1, le=366)
    extended_ad_stats: bool = True
    collect_extended_sources: bool = True
    report_poll_attempts: int = Field(default=3, ge=1, le=20)
    report_poll_interval: float = Field(default=1, ge=0, le=10)
    max_report_bytes: int = Field(default=10_000_000, ge=1000, le=50_000_000)
    max_extended_rows: int = Field(default=10000, ge=100, le=100000)
    history_days: int = Field(default=56, ge=56, le=366)
    workbench_url: str = ''
    workbench_password: SecretStr = SecretStr('')
    customer_hmac_key: SecretStr = SecretStr('')
    customer_key_version: str = Field(default='v1', pattern=r'^[A-Za-z0-9_-]{1,30}$')

    @model_validator(mode='after')
    def validate_destinations(self):
        if self.history_days > self.max_days:
            raise ValueError('history_days must not exceed max_days')
        if self.customer_hmac_key.get_secret_value() and len(self.customer_hmac_key.get_secret_value()) < 32:
            raise ValueError('customer_hmac_key must contain at least 32 characters')
        if not self.store_id.strip():
            raise ValueError('store_id required')
        if self.expected_ipv4:
            import ipaddress
            if not isinstance(ipaddress.ip_address(self.expected_ipv4), ipaddress.IPv4Address):
                raise ValueError('expected_ipv4 must be IPv4')
        # The shared policy URL is not a generic server-side URL fetcher.
        if self.workbench_url and self.workbench_url != 'https://cmo-agent-workbench.jip-search.workers.dev':
            raise ValueError('workbench_url must be the current CMO workbench origin')
        return self

    @classmethod
    def from_env(cls):
        values = {}
        for key in cls.model_fields:
            value = os.environ.get('CMO_' + key.upper())
            if value is not None and value != '':
                values[key] = value
        try:
            return cls(**values)
        except ValidationError:
            # Model-level validation errors may contain the whole env input mapping.
            raise RuntimeError('Invalid collector environment configuration; check .env fields') from None

    def missing(self, source: str) -> list[str]:
        keys = (['commerce_client_id', 'commerce_client_secret'] if source == 'commerce'
                else ['searchad_license', 'searchad_secret', 'searchad_customer_id'])
        if source == 'commerce' and self.commerce_type == 'SELLER':
            keys.append('commerce_account_id')
        return ['CMO_' + key.upper() for key in keys
                if not (getattr(self, key).get_secret_value() if isinstance(getattr(self, key), SecretStr)
                        else getattr(self, key))]
