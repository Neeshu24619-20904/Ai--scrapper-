from datetime import datetime
from typing import Literal
from pydantic import BaseModel, HttpUrl, Field


class OpportunityItem(BaseModel):
    source: Literal["codeforces", "unstop", "devpost", "gsoc", "kaggle", "github"]
    external_id: str
    title: str
    category: Literal["cp_contest", "hackathon", "open_source", "ml_competition", "grant"]
    url: HttpUrl
    starts_at: datetime | None = None
    deadline_at: datetime | None = None
    duration_minutes: int | None = None
    tags: list[str] = Field(default_factory=list)
    embedding_text: str
