import hashlib
import json
from decimal import Decimal
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol


class DataError(ValueError):
    """Invalid or internally inconsistent provider input."""


class ProductNotFound(LookupError):
    pass


@dataclass(frozen=True)
class RawSnapshot:
    manifest: dict[str, Any]
    payloads: dict[str, Any]
    snapshot_id: str


class SnapshotProvider(Protocol):
    def load(self) -> RawSnapshot: ...


class FileSnapshotProvider:
    """Replace files/provider without changing adapters or the public context DTO."""

    def __init__(self, directory: Path):
        self.directory = directory.resolve()

    def load(self) -> RawSnapshot:
        manifest = json.loads((self.directory / "manifest.json").read_text())
        if manifest.get("capture_format_version") != "1.0.0":
            raise DataError("unsupported capture_format_version")
        if manifest.get("source_mode") not in {"mock", "capture"}:
            raise DataError("source_mode must be mock or capture")
        if not manifest.get("store_id"):
            raise DataError("store_id is required")
        payloads = {}
        for entry in manifest["files"]:
            name = entry["file"]
            path = (self.directory / name).resolve()
            if not path.is_relative_to(self.directory):
                raise DataError("manifest file path escapes data directory")
            payloads[name] = json.loads(path.read_text(), parse_float=Decimal)
        canonical = json.dumps({"manifest": manifest, "payloads": payloads},
                               sort_keys=True, ensure_ascii=False, separators=(",", ":"), default=str)
        digest = hashlib.sha256(canonical.encode()).hexdigest()[:24]
        return RawSnapshot(manifest, payloads, "snap_" + digest)
