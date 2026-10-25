import json
from datetime import datetime, timezone
from pathlib import Path
from time import perf_counter
from uuid import uuid4

from .decision_contract import GenerationRecord, Usage
from .generation_storage import GenerationArchive
from .llm_provider import DecisionModel, ProviderError
from .models import Context
from .output_harness import check_output, load_output_policy
from .prompts import PROMPT_VERSION, build_messages, strict_schema
from .gemini_contract import gemini_schema
from .quality_review import quality_review


class GenerationService:
    def __init__(self, model: DecisionModel, archive: GenerationArchive, policy_path: Path):
        self.model = model
        self.archive = archive
        self.policy_path = policy_path

    def generate(self, context: Context) -> GenerationRecord:
        policy, digest = load_output_policy(self.policy_path)
        messages = build_messages(context, policy)
        if len(json.dumps(messages, ensure_ascii=False).encode()) > 120000:
            raise ValueError("LLM context exceeds the configured first-version size limit")
        now = datetime.now(timezone.utc)
        record = GenerationRecord(generation_id="gen_" + uuid4().hex, context_id=context.context_id,
                                  store_id=context.store_id, product_id=context.product.product_id,
                                  status="pending", provider=self.model.provider, model=self.model.model,
                                  prompt_version=PROMPT_VERSION, output_policy_version=policy.version,
                                  output_policy_digest=digest, created_at=now, updated_at=now)
        self.archive.create(record)
        total_start = perf_counter()
        usages = []
        for number in range(1, policy.max_rewrites + 2):
            attempt = {"status": "pending", "messages": list(messages), "raw_output": None,
                       "usage": None, "validation": None, "latency_ms": None,
                       "provider_response_id": None, "error_code": None,
                       "prompt_version": PROMPT_VERSION, "output_policy": policy.model_dump(mode="json"),
                       "output_policy_digest": digest, "output_schema": gemini_schema() if self.model.provider == "gemini" else strict_schema(),
                       "validation_schema": strict_schema()}
            self.archive.save_attempt(record.generation_id, number, attempt)
            started = perf_counter()
            try:
                reply = self.model.generate(messages)
            except ProviderError as exc:
                attempt.update(status="provider_failed", error_code=exc.code,
                               latency_ms=int((perf_counter() - started) * 1000),
                               usage=exc.usage.model_dump(mode="json"), raw_output=exc.raw_text,
                               provider_response_id=exc.response_id)
                usages.append(exc.usage)
                self.archive.save_attempt(record.generation_id, number, attempt)
                record.status = "provider_failed"
                record.error_code = exc.code
                record.attempt_count = number
                break
            except Exception:
                # Preserve the call attempt even if a provider adapter fails unexpectedly.
                attempt.update(status="provider_failed", error_code="MODEL_ADAPTER_ERROR",
                               latency_ms=int((perf_counter() - started) * 1000))
                self.archive.save_attempt(record.generation_id, number, attempt)
                record.status = "provider_failed"
                record.error_code = "MODEL_ADAPTER_ERROR"
                record.attempt_count = number
                break
            attempt["latency_ms"] = int((perf_counter() - started) * 1000)
            attempt["raw_output"] = reply.text
            attempt["provider_response_id"] = reply.provider_response_id
            attempt["usage"] = reply.usage.model_dump(mode="json")
            usages.append(reply.usage)
            body, validation = check_output(reply.text, context, policy)
            if validation.status == "passed":
                review, review_usages = quality_review(self.model, context, body.result, policy.quality_review, policy.interpretation_mode)
                attempt["quality_review"] = review
                usages.extend(review_usages)
                if review["issues"]:
                    from .decision_contract import OutputIssue
                    validation.status = "failed"
                    validation.issues.extend(OutputIssue.model_validate(i) for i in review["issues"])
            else:
                attempt["quality_review"] = {"status": "not_evaluated", "reason": "코드 검사 실패"}
            attempt["validation"] = validation.model_dump(mode="json")
            attempt["status"] = validation.status
            self.archive.save_attempt(record.generation_id, number, attempt)
            record.attempt_count = number
            record.validation = validation
            if validation.status == "passed":
                record.status = "completed"
                record.result = body.result
                break
            record.status = "validation_failed"
            if number <= policy.max_rewrites:
                messages = messages + [{"role": "assistant", "content": reply.text},
                                       {"role": "user", "content": "검증 실패 항목을 수정해 전체 JSON을 다시 작성하세요.\n" + validation.model_dump_json()}]
        record.updated_at = datetime.now(timezone.utc)
        record.latency_ms = int((perf_counter() - total_start) * 1000)
        record.usage = Usage(**{key: (sum(getattr(u, key) for u in usages)
                                     if usages and all(getattr(u, key) is not None for u in usages) else None)
                                for key in Usage.model_fields})
        self.archive.save(record)
        return record
