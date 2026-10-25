import hashlib
import json
import threading
import time
import httpx
from cmo_context.domain import DomainPolicy, load_policy
from .clients import CollectorError


class PolicySource:
    def __init__(self, settings, client=None, clock=time.monotonic):
        self.settings, self.client, self.clock = settings, client, clock
        self.lock, self.cached, self.until = threading.Lock(), None, 0

    def __call__(self):
        if not self.settings.workbench_url:
            return load_policy(self.settings.policy_path)
        with self.lock:
            if self.cached and self.clock() < self.until:
                return self.cached
            if not self.settings.workbench_password.get_secret_value():
                raise CollectorError('WORKBENCH_PASSWORD_MISSING', 'policy.sync')
            client = self.client or httpx.Client(timeout=15, follow_redirects=False, trust_env=False,
                                                transport=httpx.HTTPTransport(local_address='0.0.0.0'))
            try:
                origin = self.settings.workbench_url
                response = client.post(origin + '/auth/login', headers={'Origin': origin},
                                       json={'password': self.settings.workbench_password.get_secret_value()})
                response.raise_for_status()
                response = client.get(origin + '/domain/settings')
                response.raise_for_status()
                body = response.json()['policy']
                policy = DomainPolicy.model_validate(body)
                digest = hashlib.sha256(json.dumps(body, sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:24]
                self.cached, self.until = (policy, digest), self.clock() + 60
                return self.cached
            except (httpx.HTTPError, KeyError, TypeError, ValueError):
                raise CollectorError('DOMAIN_POLICY_SYNC_FAILED', 'policy.sync') from None
            finally:
                if self.client is None:
                    client.close()
