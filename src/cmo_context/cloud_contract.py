"""Cloud-only browser OCR request contract; local Python OCR is unchanged."""
from typing import Literal
from pydantic import BaseModel, Field


class OCRLine(BaseModel):
    text: str = Field(max_length=2000)
    confidence: float = Field(ge=0, le=1)
    box: list[float] = Field(min_length=4, max_length=4)


class BrowserOCRImage(BaseModel):
    image_id: str
    status: Literal["completed", "failed"]
    lines: list[OCRLine] = Field(default_factory=list, max_length=1500)
    width: int = Field(default=0, ge=0, le=30000)
    height: int = Field(default=0, ge=0, le=100000)
    error: str | None = Field(default=None, max_length=300)
