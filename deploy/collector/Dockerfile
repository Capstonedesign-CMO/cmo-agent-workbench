FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1
WORKDIR /app
RUN groupadd --gid 10001 cmo && useradd --uid 10001 --gid cmo --no-create-home cmo
COPY pyproject.toml /app/
COPY setup.py MANIFEST.in /app/
COPY src/cmo_context /app/src/cmo_context
COPY config /app/config
COPY deploy/cloudflare/migrations/0002_execution_feedback.sql /app/deploy/cloudflare/migrations/0002_execution_feedback.sql
RUN pip install '.[collector]' && mkdir /data && chown 10001:10001 /data
USER 10001:10001
ENV CMO_DATA_DIR=/data CMO_POLICY_PATH=/app/config/domain.v1.json
EXPOSE 8088
CMD ["uvicorn", "cmo_context.collector.api:create_app", "--factory", "--host", "0.0.0.0", "--port", "8088", "--workers", "1", "--no-access-log", "--no-proxy-headers"]
