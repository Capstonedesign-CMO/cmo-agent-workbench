import base64
import hashlib
import hmac
import re
import time
from decimal import Decimal
import bcrypt
import httpx
from .settings import Settings


class CollectorError(RuntimeError):
    def __init__(self, code, stage, status=None):
        self.code, self.stage, self.status = code, stage, status
        super().__init__(f'{stage}: {code}' + (f' (HTTP {status})' if status else ''))

    def public(self):
        return {'code': self.code, 'stage': self.stage, 'http_status': self.status}


def error_code(response):
    try:
        code = response.json().get('code', '')
        # Only known gateway codes; never echo arbitrary response text or credentials.
        return code if code in {'GW.AUTHN', 'GW.RATE_LIMIT', 'GW.QUOTA_LIMIT'} else 'UPSTREAM_HTTP_ERROR'
    except (ValueError, AttributeError):
        return 'UPSTREAM_HTTP_ERROR'


class NaverClients:
    def __init__(self, settings: Settings, client=None, clock=time.time, monotonic=time.monotonic, sleep=time.sleep):
        self.settings = settings
        self.client = client or httpx.Client(timeout=httpx.Timeout(40, connect=10), follow_redirects=False,
                                            trust_env=False, transport=httpx.HTTPTransport(local_address='0.0.0.0'))
        self.owns_client = client is None
        self.clock, self.monotonic, self.sleep = clock, monotonic, sleep
        self.token, self.token_until, self.next_request = '', 0, 0

    def close(self):
        if self.owns_client:
            self.client.close()

    def _request(self, method, url, stage, *, headers=None, **kwargs):
        for attempt in range(self.settings.retry_count + 1):
            self.sleep(max(0, self.next_request - self.monotonic()))
            self.next_request = self.monotonic() + self.settings.request_interval
            try:
                response = self.client.request(method, url, headers=headers() if callable(headers) else headers, **kwargs)
            except httpx.TransportError:
                if attempt == self.settings.retry_count:
                    raise CollectorError('NETWORK_ERROR', stage) from None
                self.sleep(2 ** attempt)
                continue
            if response.is_success:
                try:
                    return response.json(parse_float=Decimal)
                except ValueError:
                    raise CollectorError('INVALID_JSON', stage, response.status_code) from None
            code = error_code(response)
            retryable = response.status_code in {429, 502, 503, 504} and code != 'GW.QUOTA_LIMIT'
            if retryable and attempt < self.settings.retry_count:
                try:
                    delay = min(30, max(1, float(response.headers.get('Retry-After', 2 ** attempt))))
                except ValueError:
                    delay = 2 ** attempt
                self.sleep(delay)
                continue
            raise CollectorError(code, stage, response.status_code)

    def commerce_token(self, force=False):
        if self.token and self.monotonic() < self.token_until and not force:
            return self.token
        if self.settings.missing('commerce'):
            raise CollectorError('CREDENTIALS_MISSING', 'commerce.auth')
        timestamp = str(int(self.clock() * 1000))
        try:
            hashed = bcrypt.hashpw(f'{self.settings.commerce_client_id}_{timestamp}'.encode(),
                                   self.settings.commerce_client_secret.get_secret_value().encode())
        except ValueError:
            raise CollectorError('INVALID_COMMERCE_SECRET', 'commerce.auth') from None
        body = {'client_id': self.settings.commerce_client_id, 'timestamp': timestamp,
                'client_secret_sign': base64.b64encode(hashed).decode(),
                'grant_type': 'client_credentials', 'type': self.settings.commerce_type}
        if self.settings.commerce_type == 'SELLER':
            body['account_id'] = self.settings.commerce_account_id
        result = self._request('POST', 'https://api.commerce.naver.com/external/v1/oauth2/token',
                               'commerce.auth', data=body)
        try:
            token, expires = result['access_token'], int(result['expires_in'])
            if not isinstance(token, str) or not token or expires <= 0:
                raise ValueError()
        except (KeyError, TypeError, ValueError):
            raise CollectorError('INVALID_TOKEN_RESPONSE', 'commerce.auth') from None
        self.token, self.token_until = token, self.monotonic() + max(0, expires - 60)
        return token

    def commerce(self, method, path, **kwargs):
        allowed = (method == 'POST' and path == '/v1/products/search') or (method == 'GET' and (
            path in {'/v1/pay-order/seller/product-orders', '/v1/contents/qnas', '/v1/pay-user/inquiries',
                     '/v2/tags/recommend-tags', '/v2/tags/restricted-tags', '/v1/pay-settle/settle/case'}
            or re.fullmatch(r'/v2/products/origin-products/[0-9]+', path)))
        if not allowed:
            raise CollectorError('READ_ONLY_ENDPOINT_REQUIRED', 'commerce.request')
        for attempt in range(2):
            token = self.commerce_token(force=attempt == 1)
            try:
                return self._request(method, 'https://api.commerce.naver.com/external' + path,
                                     'commerce' + path, headers={'Authorization': 'Bearer ' + token}, **kwargs)
            except CollectorError as exc:
                if not (attempt == 0 and exc.status == 401 and exc.code == 'GW.AUTHN'):
                    raise

    def searchad(self, path, params=None):
        return self.searchad_request('GET', path, params=params)

    def searchad_request(self, method, path, **kwargs):
        allowed_get = path in {'/ncc/campaigns', '/ncc/adgroups', '/ncc/ads', '/stats',
                              '/ncc/keywords', '/ncc/targets', '/keywordstool', '/stat-reports'} or bool(
            re.fullmatch(r'/stat-reports/[0-9]+', path) or
            re.fullmatch(r'/ncc/adgroups/[A-Za-z0-9_-]+/restricted-keywords', path))
        allowed_post = path == '/stat-reports' or bool(re.fullmatch(
            r'/(?:estimate/(?:average-position-bid|median-bid|exposure-minimum-bid|performance)/(?:id|keyword)|npla-estimate/average-position-bid/id)', path))
        if not ((method == 'GET' and allowed_get) or (method == 'POST' and allowed_post)):
            raise CollectorError('READ_ONLY_ENDPOINT_REQUIRED', 'searchad.request')
        if self.settings.missing('searchad'):
            raise CollectorError('CREDENTIALS_MISSING', 'searchad.auth')
        def headers():
            timestamp = str(int(self.clock() * 1000))
            signature = base64.b64encode(hmac.new(self.settings.searchad_secret.get_secret_value().encode(),
                f'{timestamp}.{method}.{path}'.encode(), hashlib.sha256).digest()).decode()
            return {'X-Timestamp': timestamp, 'X-API-KEY': self.settings.searchad_license.get_secret_value(),
                    'X-Customer': self.settings.searchad_customer_id, 'X-Signature': signature,
                    'Content-Type': 'application/json'}
        return self._request(method, 'https://api.searchad.naver.com' + path,
                             'searchad' + path, headers=headers, **kwargs)

    def download_report(self, url):
        from urllib.parse import urlsplit
        target = urlsplit(url)
        host = target.hostname or ''
        if (target.scheme != 'https' or not (host == 'naver.com' or host.endswith('.naver.com'))
                or target.port not in (None, 443) or target.username or target.password):
            raise CollectorError('UNTRUSTED_REPORT_DOWNLOAD_HOST', 'searchad.report')
        # Signed download URLs receive no credential headers and no redirects.
        self.sleep(max(0, self.next_request - self.monotonic()))
        self.next_request = self.monotonic() + self.settings.request_interval
        with self.client.stream('GET', url, follow_redirects=False) as response:
            if response.status_code != 200:
                raise CollectorError('REPORT_DOWNLOAD_FAILED', 'searchad.report', response.status_code)
            chunks, size = [], 0
            for chunk in response.iter_bytes():
                size += len(chunk)
                if size > self.settings.max_report_bytes:
                    raise CollectorError('REPORT_TOO_LARGE', 'searchad.report')
                chunks.append(chunk)
        body = b''.join(chunks)
        if body.startswith(b'\x1f\x8b'):
            import gzip
            from io import BytesIO
            with gzip.GzipFile(fileobj=BytesIO(body)) as stream:
                body = stream.read(self.settings.max_report_bytes + 1)
            if len(body) > self.settings.max_report_bytes:
                raise CollectorError('REPORT_TOO_LARGE', 'searchad.report')
        return body.decode('utf-8-sig')

    def outbound_ipv4(self):
        # This transport is also used for NAVER requests; environment proxy variables are ignored.
        result = self._request('GET', 'https://api.ipify.org?format=json', 'egress.check')
        import ipaddress
        try:
            address = ipaddress.ip_address(result['ip'])
            if not isinstance(address, ipaddress.IPv4Address):
                raise ValueError()
        except (ValueError, KeyError, TypeError):
            raise CollectorError('INVALID_EGRESS_IPV4', 'egress.check') from None
        if self.settings.expected_ipv4 and str(address) != self.settings.expected_ipv4:
            raise CollectorError('EGRESS_IP_MISMATCH', 'egress.check')
        return str(address)
