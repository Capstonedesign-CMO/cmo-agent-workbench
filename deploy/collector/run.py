"""Run on the collector VM without shell-expanding secret values."""
from pathlib import Path
import json
import os
import re
import shlex
import sys

root = Path(__file__).resolve().parents[2]
os.chdir(root)
sys.path.insert(0, str(root / 'src'))

def main():
    for line in (root / 'deploy/collector/.env').read_text().splitlines():
        match = re.match(r'^\s*(?:export\s+)?(CMO_[A-Za-z0-9_]+)\s*=\s*(.*)$', line)
        if not match:
            continue
        lexer = shlex.shlex(match.group(2), posix=True)
        lexer.whitespace_split, lexer.commenters = True, '#'
        tokens = list(lexer)
        if len(tokens) > 1:
            raise ValueError('Invalid environment format')
        os.environ[match.group(1)] = tokens[0] if tokens else ''
    from cmo_context.collector.cli import main as command
    # All writes through this wrapper share the same process lock.
    # The HTTP collector must remain stopped when using the daily CLI timer.
    if len(sys.argv) > 1 and sys.argv[1] in {'collect', 'refresh', 'publish'}:
        import fcntl
        with (root / 'deploy/collector/.run.lock').open('a') as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                from cmo_context.collector.clients import CollectorError
                raise CollectorError('COLLECTION_ALREADY_RUNNING', 'collection') from None
            command()
    else:
        command()

if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        from cmo_context.collector.clients import CollectorError
        error = exc.public() if isinstance(exc, CollectorError) else {'code': 'COLLECTOR_COMMAND_FAILED', 'error_type': type(exc).__name__}
        print(json.dumps({'status': 'failed', **error}), flush=True)
        sys.exit(1)
