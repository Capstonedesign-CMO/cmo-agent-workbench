import argparse
import json
import os
import secrets
from datetime import date
from pathlib import Path
from cmo_context.service import ContextService
from cmo_context.storage import ContextArchive
from .clients import NaverClients, CollectorError
from .settings import Settings
from .state import CollectorState
from .policy import PolicySource


def main():
    parser = argparse.ArgumentParser(description='CMO fixed-IP NAVER collector')
    commands = parser.add_subparsers(dest='command', required=True)
    init = commands.add_parser('init-env')
    init.add_argument('--output', type=Path, default=Path('deploy/collector/.env'))
    commands.add_parser('doctor')
    commands.add_parser('egress')
    commands.add_parser('publish')
    refresh = commands.add_parser('refresh')
    refresh.add_argument('--recover-interrupted', action='store_true',
                         help='Only for the exclusive CLI runner with the collector API stopped')
    collect = commands.add_parser('collect')
    collect.add_argument('--start', type=date.fromisoformat, required=True)
    collect.add_argument('--end', type=date.fromisoformat, required=True)
    export = commands.add_parser('export-context')
    export.add_argument('product_id')
    export.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    if args.command == 'init-env':
        template = Path('deploy/collector/.env.example').read_text()
        template = template.replace("CMO_API_TOKEN=''", f"CMO_API_TOKEN='{secrets.token_urlsafe(48)}'")
        args.output.parent.mkdir(parents=True, exist_ok=True)
        fd = os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, 'w') as file:
            file.write(template)
        print(f'설정 파일 생성: {args.output} (키 값은 출력하지 않음)')
        return
    settings = Settings.from_env()
    if args.command == 'doctor':
        print(json.dumps({'commerce_missing': settings.missing('commerce'), 'searchad_missing': settings.missing('searchad'),
                          'server_token_ready': len(settings.api_token.get_secret_value()) >= 32,
                          'expected_ipv4': settings.expected_ipv4 or None, 'read_only': True}, ensure_ascii=False, indent=2))
        return
    if args.command == 'egress':
        clients = NaverClients(settings)
        try:
            print(json.dumps({'outbound_ipv4': clients.outbound_ipv4()}))
        finally:
            clients.close()
        return
    if args.command == 'publish':
        from .publish import publish
        print(json.dumps(publish(settings), ensure_ascii=False))
        return
    state = CollectorState(settings)
    if args.command == 'refresh':
        if args.recover_interrupted:
            state.recover()
        from datetime import datetime, timedelta
        from cmo_context.adapters import KST
        from .publish import publish
        policy, _ = PolicySource(settings)()
        days = max(settings.history_days, 2 * policy.comparison_days, 2 * policy.short_days)
        if days > settings.max_days:
            raise CollectorError('COLLECTION_WINDOW_EXCEEDS_LIMIT', 'collection')
        end = datetime.now(KST).date() - timedelta(days=1)
        job = state.start(end - timedelta(days=days - 1), end)
        print(json.dumps({'stage':'collection', **job}), flush=True)
        result = state.run(job['job_id'])
        print(json.dumps(result, ensure_ascii=False), flush=True)
        if result['status'] != 'succeeded':
            raise SystemExit(1)
        print(json.dumps(publish(settings), ensure_ascii=False), flush=True)
        return
    if args.command == 'collect':
        state.recover()  # CLI collection must be run while the API process is stopped.
        job = state.start(args.start, args.end)
        result = state.run(job['job_id'])
        print(json.dumps(result, ensure_ascii=False, indent=2))
        if result['status'] != 'succeeded':
            raise SystemExit(1)
    else:
        service = ContextService(state, settings.policy_path, ContextArchive(settings.data_dir / 'contexts.sqlite3'))
        service.policy_loader = PolicySource(settings)
        context = service.context(args.product_id)
        args.output.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        fd = os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, 'w') as file:
            file.write(context.model_dump_json(indent=2))
        print(f'Context 저장: {args.output}; 현재 워크벤치의 외부 JSON 입력에서 사용 가능')


if __name__ == '__main__':
    try:
        main()
    except CollectorError as exc:
        print(json.dumps(exc.public(), ensure_ascii=False))
        raise SystemExit(1) from None
