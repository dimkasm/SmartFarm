from typing import Annotated, Literal

from pydantic import Field, StringConstraints, TypeAdapter

from app.briefing.models import Fact, Target
from app.responses import Timestamp
from app.schemas import Id, Input, Positive

QuestionText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]
QuestionTopic = Literal["read_overview", "read_water", "read_events", "read_climate"]


class ChatMessage(Input):
    role: Literal["user", "assistant"]
    content: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]


class Question(Input):
    question: QuestionText
    previous_question: QuestionText | None = None
    history: Annotated[list[ChatMessage], Field(max_length=12)] = Field(default_factory=list)
    zone_id: Id | None = None


class AcknowledgeDraft(Input):
    kind: Literal["prepare_acknowledgement"]
    alert_id: Id


class StepDraft(Input):
    kind: Literal["prepare_step"]


class RefillDraft(Input):
    kind: Literal["prepare_refill"]
    quantity_l: Positive


class StopIrrigationDraft(Input):
    kind: Literal["prepare_stop_irrigation"]
    zone_id: Id


Draft = Annotated[AcknowledgeDraft | StepDraft | RefillDraft | StopIrrigationDraft, Field(discriminator="kind")]
draft_adapter = TypeAdapter(Draft)


class Confirmation(Input):
    token: Annotated[str, StringConstraints(min_length=30, max_length=2048)]


class Proposal(Input):
    title: str
    detail: str
    expires_at: Timestamp
    target: Target
    token: str


class Receipt(Input):
    message: str
    status: Literal["completed", "scheduled"]
    target: Target


class Answer(Input):
    farm_id: int
    source: Literal["model", "local"]
    message: str
    evidence: list[Fact]
    proposal: Proposal | None


class ClimateFilter(Input):
    zone: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)] | None = None
