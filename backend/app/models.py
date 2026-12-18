from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field, model_validator

CandidateStatus = Literal["pending", "accepted", "rejected"]
CandidateOrigin = Literal["detected", "manual"]
RunStatus = Literal["queued", "running", "awaiting_fallback", "completed", "failed", "cancelled"]
DetectorMode = Literal["content", "adaptive"]
ExportMode = Literal["accepted", "all"]
ExportPart = Literal["codebook", "pathway", "images", "text", "json"]
PathwayDetail = Literal["screens", "steps"]
# scene_v1 and hybrid_v2 are retired: their stored runs still load, review and export, but only stable_v3 runs.
AnalysisEngine = Literal["scene_v1", "hybrid_v2", "stable_v3"]
RecordingType = Literal["phone", "desktop"]
ScrollMode = Literal["each_stop", "merge"]
AnalysisPreset = Literal["subtle_ui", "balanced", "noise_resistant"]
OcrBackend = Literal["paddleocr"]
OcrStatus = Literal["checking", "available", "unavailable", "off"]
TransitionType = Literal[
    "navigation",
    "scroll",
    "feed_card_swap",
    "modal",
    "modal_close",
    "content_update",
    "small_ui_change",
    "text_entry",
    "opening_screen",
    "unknown",
]
RunPhase = Literal[
    "queued",
    "probing",
    "primary_scan",
    "primary_extract",
    "awaiting_fallback",
    "fallback_scan",
    "fallback_extract",
    "exporting",
    "completed",
    "failed",
    "cancelled",
]
RunEventLevel = Literal["info", "warning", "error", "success"]


class HealthResponse(BaseModel):
    # The app's version, and for builds of the main branch which one (`edge 80892ff`); None for releases.
    version: str
    build: str | None = None
    ffmpeg_available: bool
    ffprobe_available: bool
    ocr_status: OcrStatus
    ocr_available: bool | None
    missing_tools: list[str]
    message: str
    ocr_message: str


class ProjectCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)


class ProjectUpdate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    previous_name: str | None = Field(default=None, max_length=120)


class VisitorLimits(BaseModel):
    keep_hours: int
    upload_limit_bytes: int
    storage_limit_bytes: int | None = None
    storage_used_bytes: int | None = None


PasswordSourceName = Literal["local", "external"]


class UserResponse(BaseModel):
    id: str
    name: str
    display_name: str | None = None
    tags: list[str] = []
    is_admin: bool = False
    # The date (YYYY-MM-DD) from which this account and the projects only it owns are deleted.
    delete_after: str | None = None
    # For a visitor account: its limits (app/visitors.py).
    visitor: VisitorLimits | None = None
    # The largest video and the largest project file this account may bring in, so the app can say so before
    # sending one.
    upload_limit_bytes: int | None = None
    project_file_limit_bytes: int | None = None
    # Where the password lives: ``local`` or ``external`` (another system, such as 4CAT; app/external_accounts.py).
    # Left out while signing in with external accounts is off and the account is local, as before it existed.
    password_source: PasswordSourceName | None = Field(default=None, exclude_if=lambda value: value is None)


AuthModeName = Literal["none", "password"]
LinkPurpose = Literal["invite", "reset"]


class ExternalAccountsInfo(BaseModel):
    """Signing in with another system's accounts, for the login page and the account panel."""

    # What people call the other system, such as 4CAT, and where they change their password there.
    label: str
    website: str | None = None
    # Administrators paused sign-ins through it for now.
    paused: bool = False


class SessionResponse(BaseModel):
    """How this server recognises people, and who is logged in (``None``: nobody, so show the login page)."""

    mode: AuthModeName
    user: UserResponse | None = None
    # Logins are on but no account has a password yet, so nobody can log in: the login page explains what to do.
    setup_needed: bool = False
    # Only while people may sign in with another system's accounts; left out otherwise.
    external_accounts: ExternalAccountsInfo | None = Field(default=None, exclude_if=lambda value: value is None)


class LoginRequest(BaseModel):
    name: str = Field(max_length=200)
    password: str = Field(max_length=1024)


class LinkRequest(BaseModel):
    token: str = Field(max_length=200)


class LinkDetailsResponse(BaseModel):
    name: str
    display_name: str | None = None
    purpose: LinkPurpose


class LinkPasswordRequest(BaseModel):
    token: str = Field(max_length=200)
    password: str = Field(max_length=1024)


class OwnNameUpdate(BaseModel):
    # Empty takes it away: the others then see the name the account signs in with.
    display_name: str | None = Field(max_length=200)


class PasswordChangeRequest(BaseModel):
    current_password: str = Field(max_length=1024)
    new_password: str = Field(max_length=1024)


class UserLinkResponse(BaseModel):
    """A one-time link to set a password. The page builds the address as ``<its own origin>/#link=<token>``."""

    token: str
    purpose: LinkPurpose
    expires_at: str


class AdminUserResponse(UserResponse):
    is_builtin: bool = False
    is_disabled: bool = False
    has_password: bool = False
    # An unused link is waiting for this person (``invite`` or ``reset``), or ``None``.
    open_link: LinkPurpose | None = None
    notes: str | None = None
    project_count: int = 0
    created_at: str
    last_seen_at: str | None = None


class AdminUserCreate(BaseModel):
    name: str = Field(max_length=200)
    display_name: str | None = Field(default=None, max_length=200)
    tags: list[str] = []
    delete_after: str | None = None
    notes: str | None = Field(default=None, max_length=2000)
    # ``external``: signs in with another system's password, so no link is made.
    password_source: PasswordSourceName = "local"


class AdminUserCreated(BaseModel):
    user: AdminUserResponse
    link: UserLinkResponse | None = None


class AdminUserUpdate(BaseModel):
    """Only the fields that are sent change; send ``delete_after: null`` to keep an account for good."""

    display_name: str | None = Field(default=None, max_length=200)
    tags: list[str] | None = None
    is_disabled: bool | None = None
    delete_after: str | None = None
    notes: str | None = Field(default=None, max_length=2000)
    # Where the password lives from now on. To ``external``: the Stepthrough password, open links and sessions go.
    # To ``local``: sessions go, and the account needs a link to choose a password.
    password_source: PasswordSourceName | None = None


class ExternalAccountsStatus(BaseModel):
    """For administrators: the other system, its view, and how its database last answered."""

    label: str
    website: str | None = None
    view: str
    paused: bool
    # None: not asked since the server started.
    reachable: bool | None = None
    problem: str | None = None
    checked_at: str | None = None
    # How many names the view has, after a check.
    names: int | None = None


class UserImportCreated(BaseModel):
    name: str
    link: UserLinkResponse | None = None


class UserImportProblem(BaseModel):
    row: int
    name: str | None = None
    message: str


class UserImportResponse(BaseModel):
    created: list[UserImportCreated] = []
    existing: list[str] = []
    errors: list[UserImportProblem] = []
    # Passwords from the list are kept as given; these would be refused as new passwords.
    weak_passwords: list[str] = []


class UserDeletedResponse(BaseModel):
    deleted_projects: list[str] = []


class ProjectTransferRequest(BaseModel):
    to_user_id: str


class ProjectTransferResponse(BaseModel):
    moved: int


class ProjectResponse(BaseModel):
    id: str
    name: str
    slug: str
    created_at: str
    recording_count: int = 0
    run_count: int = 0
    last_activity_at: str
    # When someone last changed something in it, and who (their display name; none for changes from before this was
    # recorded, or in the app without logins).
    modified_at: str
    modified_by_name: str | None = None
    # When it is deleted, for a project only visitor accounts own (app/visitors.py).
    deletes_at: str | None = None
    # What the person asking may do with it, how many are in it, and whether it can be shared (app/sharing.py).
    role: Literal["viewer", "editor", "owner"] = "owner"
    member_count: int = 1
    can_share: bool = False


class ProjectMember(BaseModel):
    """Someone in a project, as the others in it see them."""

    id: str  # the account's id, or `tag:<name>` for everyone with a tag
    kind: Literal["account", "tag"] = "account"
    name: str  # the display name, or else the name they sign in with
    role: Literal["viewer", "editor", "owner"]
    is_you: bool = False
    joined_at: str


class ProjectInvite(BaseModel):
    code: str  # as people read it: XXXX-XXXX
    expires_at: str


class ProjectSharing(BaseModel):
    """Who is in a project. The invite is there for owners only, while one is open."""

    role: Literal["viewer", "editor", "owner"]
    members: list[ProjectMember]
    invite: ProjectInvite | None = None


class ProjectInviteRequest(BaseModel):
    expires_in_hours: int = Field(default=168, ge=1, le=720)


class ProjectMemberUpdate(BaseModel):
    role: Literal["editor", "owner"]


class InviteCodeRequest(BaseModel):
    code: str = Field(min_length=1, max_length=64)


class InviteDetails(BaseModel):
    """What a code leads to, before joining."""

    project_name: str
    invited_by: str | None = None
    expires_at: str
    already_member: bool = False
    # The account has no display name, so the others would see `your_name`, the name it signs in with.
    needs_display_name: bool = False
    your_name: str


class JoinProjectRequest(InviteCodeRequest):
    # Only used when the account has none yet.
    display_name: str | None = Field(default=None, max_length=200)


class HybridAdvancedSettings(BaseModel):
    sample_fps_override: float | None = Field(default=None, gt=0)
    min_dwell_ms: int | None = Field(default=None, ge=0, le=60_000)
    settle_window_ms: int | None = Field(default=None, ge=0, le=60_000)
    proposal_threshold: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False)
    settle_threshold: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False)
    ocr_trigger_threshold: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False)
    enable_ocr: bool = True
    ocr_backend: OcrBackend | None = "paddleocr"

    @model_validator(mode="after")
    def normalize(self) -> "HybridAdvancedSettings":
        if not self.enable_ocr:
            self.ocr_backend = None
        elif self.ocr_backend is None:
            self.ocr_backend = "paddleocr"
        return self


class IgnoreRegion(BaseModel):
    """A box the stable engine ignores, as shares (0 to 1) of the working copy's width and height."""

    x: float = Field(ge=0.0, lt=1.0, allow_inf_nan=False)
    y: float = Field(ge=0.0, lt=1.0, allow_inf_nan=False)
    width: float = Field(gt=0.0, le=1.0, allow_inf_nan=False)
    height: float = Field(gt=0.0, le=1.0, allow_inf_nan=False)

    @model_validator(mode="after")
    def clip(self) -> "IgnoreRegion":
        self.width = round(min(self.width, 1.0 - self.x), 4)
        self.height = round(min(self.height, 1.0 - self.y), 4)
        self.x, self.y = round(self.x, 4), round(self.y, 4)
        return self


class StableSettings(BaseModel):
    """Settings of the stable-screen engine. ``None`` means "use the recording type's default"."""

    recording_type: RecordingType = "phone"
    min_dwell_ms: int | None = Field(default=None, ge=100, le=10_000)
    min_change_percent: float | None = Field(default=None, ge=0.01, le=25.0, allow_inf_nan=False)
    ignore_regions: list[IgnoreRegion] = Field(default_factory=list, max_length=16)
    ignore_status_bar: bool | None = None
    scroll_mode: ScrollMode = "each_stop"
    group_typing: bool = True
    include_opening_screen: bool = True
    enable_ocr: bool = False
    sensitivity: float | None = Field(default=None, ge=1.0, le=20.0, allow_inf_nan=False)
    sample_fps: float | None = Field(default=None, ge=2.0, le=30.0, allow_inf_nan=False)


class RunSettings(BaseModel):
    analysis_engine: AnalysisEngine = "stable_v3"
    analysis_preset: AnalysisPreset = "balanced"
    advanced: HybridAdvancedSettings | None = None
    stable: StableSettings | None = None
    tolerance: float = Field(default=50, ge=1, le=100)
    min_scene_gap_ms: int = Field(default=900, ge=0, le=60_000)
    sample_fps: float | None = Field(default=4.0, gt=0)
    allow_high_fps_sampling: bool = False
    detector_mode: DetectorMode = "content"
    extract_offset_ms: int = Field(default=200, ge=0, le=10_000)

    @model_validator(mode="after")
    def normalize(self) -> "RunSettings":
        if self.analysis_engine == "stable_v3":
            self.advanced = None
            if self.stable is None:
                self.stable = StableSettings()
            return self
        self.stable = None
        if self.analysis_engine == "scene_v1":
            self.advanced = None
        elif self.advanced is None:
            self.advanced = HybridAdvancedSettings()
        return self


class SavedRunSettingsResponse(BaseModel):
    """Settings someone saved to start new runs from: their own defaults (``project_id`` None) or theirs for one
    project."""

    project_id: str | None
    settings: RunSettings
    saved_at: str


class RecordingImportResponse(BaseModel):
    id: str
    project_id: str
    filename: str
    slug: str
    source_url: str
    duration_ms: int
    duration_tc: str
    width: int
    height: int
    fps: float
    created_at: str


class RunUpdate(BaseModel):
    # Empty takes the name away, so the run is called by its number again.
    name: str = Field(max_length=120)
    # The name the browser showed ("" for none), to notice a rename made in another browser meanwhile.
    previous_name: str | None = Field(default=None, max_length=120)


class RecordingUpdate(BaseModel):
    filename: str = Field(min_length=1, max_length=240)
    previous_filename: str | None = Field(default=None, max_length=240)


class ExportRequest(BaseModel):
    mode: ExportMode | Literal["auto"] = "accepted"
    include: list[ExportPart] | None = None


TextState = Literal["waiting", "read", "failed", "earlier"]


class RunText(BaseModel):
    """How far the reading of a run's text is (app/text_reading.py), in steps. ``earlier``: read by a version before
    1.5.0. ``problem``: why it was not read, when it could not be."""

    waiting: int = 0
    read: int = 0
    failed: int = 0
    earlier: int = 0
    problem: str | None = None
    seconds_left: float | None = None  # about how long until what waits is read; None where it cannot be said


class StepText(BaseModel):
    candidate_id: str
    state: TextState | None = None
    text: str | None = None


class RunStepText(StepText):
    """A step's text and where its lines are, in pixels of the screenshot: text, x, y, width, height.
    Compact on purpose, without scores, as a run can have tens of thousands of lines."""

    width: int | None = None
    height: int | None = None
    lines: list[tuple[str, int, int, int, int]] = Field(default_factory=list)


class RunTextResponse(BaseModel):
    summary: RunText
    steps: list[RunStepText]


class TextLine(BaseModel):
    """A line of text on a screenshot, and where it is, in pixels of the screenshot."""

    text: str
    x: int
    y: int
    width: int
    height: int
    score: float


class StepTextDetail(StepText):
    engine: str | None = None
    width: int | None = None
    height: int | None = None
    lines: list[TextLine] = Field(default_factory=list)


class DetectionRunSummary(BaseModel):
    id: str
    recording_id: str
    # Its number among the runs of its recording, which stays when it is renamed or another run is deleted.
    run_number: int | None = None
    name: str | None = None
    status: RunStatus
    phase: RunPhase
    analysis_engine: AnalysisEngine = "scene_v1"
    analysis_preset: AnalysisPreset = "balanced"
    advanced: HybridAdvancedSettings | None = None
    stable: StableSettings | None = None
    analysis_config: dict[str, Any] | None = None
    engine_version: str | None = None
    detector_mode: DetectorMode
    tolerance: float
    min_scene_gap_ms: int
    sample_fps: float | None
    allow_high_fps_sampling: bool
    extract_offset_ms: int
    progress: float
    message: str | None = None
    candidate_count: int = 0
    accepted_count: int = 0
    rejected_count: int = 0
    created_at: str
    started_at: str | None = None
    completed_at: str | None = None
    updated_at: str
    # When someone last changed it, and who, as for a project; the analysis at work changes `updated_at` only.
    modified_at: str | None = None
    modified_by_name: str | None = None
    export_bundle_id: str | None = None
    # The coding scheme of the project this run uses (None while the project has none).
    coding_scheme_id: str | None = None
    coding_scheme_name: str | None = None
    # About how long a queued or running analysis waits for a slot, and until it is done (app/estimates.py); None where
    # there is nothing to go by.
    seconds_to_start: float | None = None
    seconds_left: float | None = None
    text: RunText = Field(default_factory=RunText)
    is_abortable: bool
    is_deletable: bool


class ChangedRegion(BaseModel):
    x: int
    y: int
    width: int
    height: int
    score: float


class ScreenRegion(BaseModel):
    x: int
    y: int
    width: int
    height: int


class MovedRegion(ScreenRegion):
    dy: int
    agreement: float


class CandidateScoreBreakdown(BaseModel):
    visual: float
    text: float
    motion: float
    changed_regions: list[ChangedRegion] = Field(default_factory=list)
    scroll_dx: float | None = None
    scroll_dy: float | None = None
    scroll_confidence: float | None = None
    chrome_change: float | None = None
    content_change: float | None = None
    transition_type: TransitionType | None = None
    dwell_before_ms: int | None = None
    dwell_after_ms: int | None = None
    event_start_ms: int | None = None
    event_end_ms: int | None = None
    grouped_states: int | None = None
    # since engine 1.2.0: how much of the screen before is still there (0 to 1), the areas whose content moved up or
    # down, and where something opened over the screen or went away
    likeness: float | None = None
    moved_regions: list[MovedRegion] = Field(default_factory=list)
    overlay_region: ScreenRegion | None = None


class AnalysisControlMetadataResponse(BaseModel):
    supported: bool
    reason: str | None = None
    note: str | None = None


class StableRecordingTypeMetadataResponse(BaseModel):
    label: str
    description: str
    min_dwell_ms: int
    min_change_percent: float
    ignore_status_bar: bool


class AnalysisMetadataResponse(BaseModel):
    stable_recording_types: dict[RecordingType, StableRecordingTypeMetadataResponse] = Field(default_factory=dict)
    stable_engine_version: str | None = None
    controls_by_engine: dict[AnalysisEngine, dict[str, AnalysisControlMetadataResponse]]


class CandidateFrameResponse(BaseModel):
    id: str
    run_id: str
    recording_id: str
    detector_index: int
    candidate_origin: CandidateOrigin
    timestamp_ms: int
    timestamp_tc: str
    image_path: str
    image_url: str
    scene_score: float
    status: CandidateStatus
    title: str | None = None
    notes: str | None = None
    score_breakdown: CandidateScoreBreakdown | None = None
    revisit_group_id: str | None = None
    similar_to_candidate_id: str | None = None
    similarity_distance: float | None = None
    # What the engine found: the earlier step that shows the same screen, and why (services/screens.py).
    same_screen_as: str | None = None
    same_screen_reason: str | None = None
    # The reviewer's say for the pathway; None leaves it to the automatic grouping.
    screen_link: str | None = None  # "new", or the id of another step that shows the same screen
    screen_kind: Literal["screen", "popup"] | None = None
    # Where the step's box goes in the pathway figure: None (automatic), "continue" or "below" (services/pathway.py).
    pathway_row: Literal["continue", "below"] | None = None
    # After this step the user went back to an earlier screen: the id of a step that shows it.
    returns_to: str | None = None
    # Whether the text of its screenshot has been read (app/text_reading.py); None: not asked for.
    text_state: TextState | None = None
    # Tag ids from the project's coding scheme, ordered by dimension position then tag position.
    tags: list[str] = []
    created_at: str
    updated_at: str


class AcceptedStepResponse(BaseModel):
    step_id: str
    step_index: int
    timestamp_ms: int
    timestamp_tc: str
    image_path: str
    image_url: str
    status: CandidateStatus
    title: str
    notes: str | None = None
    scene_score: float
    score_breakdown: CandidateScoreBreakdown | None = None
    revisit_group_id: str | None = None
    similar_to_step_id: str | None = None
    source_candidate_id: str
    export_filename: str


class PathwayStepResponse(BaseModel):
    step_id: str
    step_index: int
    screen_id: str
    visit: int
    timestamp_ms: int
    timestamp_tc: str
    title: str
    notes: str | None = None
    transition_type: str | None = None
    time_on_screen_ms: int | None = None
    image_path: str
    image_url: str
    grouped_by: str | None = None
    screen_choice: Literal["automatic", "new_screen", "same_screen"] = "automatic"
    kind_choice: Literal["automatic", "screen", "popup"] = "automatic"
    phase: str | None = None
    detour: bool = False
    path_step: str
    returns_to: str | None = None
    source_candidate_id: str


class PathwayVisitResponse(BaseModel):
    visit: int
    step_ids: list[str]
    arrived_ms: int
    time_on_screen_ms: int | None = None


class PathwayScreenResponse(BaseModel):
    id: str
    index: int
    title: str
    title_step_id: str | None = None
    kind: Literal["screen", "popup"]
    reached_from: str | None = None
    image_step_id: str
    visits: list[PathwayVisitResponse]
    time_on_screen_ms: int | None = None
    row_choice: Literal["automatic", "continue", "below"] = "automatic"
    continues_with: str | None = None
    main: bool = False


class PathwayPassResponse(BaseModel):
    """``origin`` researcher: a return the reviewer added, which no step arrives at."""

    step_id: str | None = None
    step_index: int | None = None
    from_step_id: str
    at_ms: int | None = None
    transition_type: str | None = None
    origin: Literal["recorded", "researcher"] = "recorded"


class PathwayTransitionResponse(BaseModel):
    from_screen: str
    to_screen: str
    kind: Literal["forward", "return"]
    passes: list[PathwayPassResponse]


class PathwayPhaseResponse(BaseModel):
    name: str
    first_step_id: str
    last_step_id: str
    first_step_index: int
    last_step_index: int
    step_count: int
    screen_count: int
    main_step_count: int | None = None
    main_screen_count: int | None = None
    screen_ids: list[str]
    start_ms: int
    end_ms: int | None = None
    duration_ms: int | None = None


class PathwayResponse(BaseModel):
    """The accepted steps of a run as screens and the moves between them; see services/pathway.py."""

    format: str
    detail: PathwayDetail
    step_count: int
    screen_count: int
    main_step_count: int | None = None
    main_screen_count: int | None = None
    steps: list[PathwayStepResponse]
    screens: list[PathwayScreenResponse]
    transitions: list[PathwayTransitionResponse]
    phases: list[PathwayPhaseResponse] = []
    field_notes: dict[str, str]


class ExportBundleResponse(BaseModel):
    id: str
    run_id: str
    output_dir: str
    zip_path: str
    zip_url: str
    item_count: int
    created_at: str


class RunEventResponse(BaseModel):
    id: str
    run_id: str
    phase: RunPhase
    level: RunEventLevel
    message: str
    progress: float | None = None
    created_at: str


class PhaseBoundary(BaseModel):
    """Where a phase of the walkthrough starts in the recording; an empty name starts a stretch outside every phase."""

    start_ms: int = Field(ge=0)
    name: str = Field(max_length=80)


class DetectionRunDetail(BaseModel):
    summary: DetectionRunSummary
    candidates: list[CandidateFrameResponse]
    accepted_steps: list[AcceptedStepResponse]
    events: list[RunEventResponse]
    export_bundle: ExportBundleResponse | None = None
    # so that the step review can say and change which phase each step is in
    phases: list[PhaseBoundary] = []


class RecordingDetailResponse(BaseModel):
    id: str
    project_id: str
    filename: str
    slug: str
    source_url: str
    duration_ms: int
    duration_tc: str
    width: int
    height: int
    fps: float
    created_at: str
    runs: list[DetectionRunSummary]


class PathwayMerge(BaseModel):
    source_candidate_id: str = Field(min_length=1, max_length=64)
    target_candidate_id: str = Field(min_length=1, max_length=64)
    detail: PathwayDetail = "screens"


class CandidateUpdate(BaseModel):
    status: CandidateStatus | None = None
    title: str | None = Field(default=None, max_length=240)
    notes: str | None = Field(default=None, max_length=2_000)
    # In a shared account: the title or notes this browser started from. When someone else saved other text in
    # the meantime, the change is refused rather than written over theirs.
    previous_title: str | None = Field(default=None, max_length=240)
    previous_notes: str | None = Field(default=None, max_length=2_000)
    # Which screen the step shows, for the pathway: "auto", "new", or the id of another step of the run.
    screen_link: str | None = Field(default=None, min_length=1, max_length=64)
    screen_kind: Literal["auto", "screen", "popup"] | None = None
    # Where the box goes in the pathway figure: "auto", on the row of the box it was reached from, or below it.
    pathway_row: Literal["auto", "continue", "below"] | None = None
    # After this step the user went back to an earlier screen: "auto" (no say), or the id of an earlier step on it.
    returns_to: str | None = Field(default=None, min_length=1, max_length=64)


class PhaseSteps(BaseModel):
    first_step: str = Field(min_length=1, max_length=64)
    last_step: str = Field(min_length=1, max_length=64)


class PhaseUpdate(PhaseSteps):
    """Name the steps from ``first_step`` to ``last_step`` (ids of steps of the run) as one phase; an empty name takes
    them out of every phase. ``replacing`` is the stretch the phase had before, when it is being changed."""

    name: str = Field(max_length=80)
    replacing: PhaseSteps | None = None


class PhaseBoundariesUpdate(BaseModel):
    """Every phase of a run at once, as where each starts: for taking a change back (a browser's undo). With
    ``expected``, only if the phases are still as that browser left them."""

    phases: list[PhaseBoundary] = Field(max_length=2_000)
    expected: list[PhaseBoundary] | None = Field(default=None, max_length=2_000)


class PathwayFigureDownload(BaseModel):
    format: Literal["svg", "png"]


class CandidateStatusUpdate(BaseModel):
    """Accept or reject several steps of one task at once."""

    candidate_ids: list[str] = Field(min_length=1, max_length=5_000)
    status: CandidateStatus


class PresenceUpdate(BaseModel):
    """What this browser is doing that the others of its shared account should see (see live.clean_targets)."""

    targets: list[dict[str, Any]] = Field(default_factory=list, max_length=20)


class ReviewCarryOverPair(BaseModel):
    source_candidate_id: str = Field(min_length=1, max_length=64)
    target_candidate_id: str = Field(min_length=1, max_length=64)


class ReviewCarryOver(BaseModel):
    """Which run to bring the review from, and which of its steps match which step of this run."""

    source_run_id: str = Field(min_length=1, max_length=64)
    pairs: list[ReviewCarryOverPair] = Field(default_factory=list, max_length=20_000)


class ReviewCarryOverResult(BaseModel):
    """What was brought over: counts of what was filled in, steps added again by hand, and reviewed steps of the
    earlier run that have no match here (their review stays with that run)."""

    decisions: int
    titles: int
    notes: int
    screen_choices: int
    added_manual: int
    unmatched: int
    # whether the phases of the earlier run were brought over (only to a run that has none)
    phases: bool = False
    # how many steps were given tags from the earlier run
    tags: int = 0


class TagResponse(BaseModel):
    id: str
    name: str
    description: str | None = None
    step_count: int = 0


class TagDimensionResponse(BaseModel):
    id: str
    name: str
    short_name: str | None = None
    description: str | None = None
    multiple: bool = True
    column: str
    tags: list[TagResponse] = []


class CodingSchemeResponse(BaseModel):
    # None while the project has no coding scheme yet.
    id: str | None = None
    name: str | None = None
    description: str | None = None
    dimensions: list[TagDimensionResponse] = []


class CodingSchemeSummary(BaseModel):
    id: str
    name: str
    description: str | None = None
    position: int
    dimension_count: int = 0
    run_count: int = 0
    # its dimensions' names and how many tags each has, in order: what its stripe is drawn from
    dimension_names: list[str] = []
    tag_counts: list[int] = []


class CodingSchemeListResponse(BaseModel):
    schemes: list[CodingSchemeSummary] = []


class CodingSchemeCreate(BaseModel):
    name: str
    description: str | None = None
    # Another coding scheme of the project whose dimensions and tags the new one starts with.
    copy_of: str | None = None


class CodingSchemeUpdate(BaseModel):
    name: str | None = None
    description: str | None = None
    position: int | None = None


class CodingSchemeCopy(BaseModel):
    # None: the copied scheme's name with " (copy)", made unique in the project.
    name: str | None = None


class RunCodingSchemeUpdate(BaseModel):
    coding_scheme_id: str = Field(min_length=1, max_length=64)
    # Also tag the steps with the new scheme's tags whose dimension and tag names match those they have in the old one.
    bring_over: bool = False


class HiddenTagsResponse(BaseModel):
    """Tags a run's steps keep in a coding scheme the run no longer uses: not shown or exported, back on a switch back."""

    scheme_id: str
    scheme_name: str
    step_count: int


class RunCodingSchemeResponse(BaseModel):
    coding_scheme_id: str | None = None
    coding_scheme_name: str | None = None
    # how many steps were given tags of the new scheme by bringing them over
    brought_over: int = 0
    hidden: list[HiddenTagsResponse] = []


class SchemeSwitchPreviewResponse(BaseModel):
    """What switching a run to another coding scheme with ``bring_over`` would give, before it is done."""

    # steps that would be given tags in the new scheme
    steps: int = 0
    # tags that would be given, over those steps
    tags: int = 0
    # every dimension and tag the run's steps use in its current scheme has a namesake (any case) in the new one
    same_names: bool = True


class TagDimensionCreate(BaseModel):
    name: str
    short_name: str | None = None
    description: str | None = None
    multiple: bool = True
    tags: list[str] = Field(default_factory=list)


class TagDimensionUpdate(BaseModel):
    name: str | None = None
    short_name: str | None = None
    description: str | None = None
    multiple: bool | None = None
    position: int | None = None
    # In a shared account: what this browser showed before the edit, so someone else's text is not overwritten.
    previous_name: str | None = None
    previous_short_name: str | None = None
    previous_description: str | None = None
    # The dimension ids in the order this browser showed before a move, to place the item reliably alongside edits.
    previous_order: list[str] | None = Field(default=None, max_length=1_000)


class TagCreate(BaseModel):
    name: str
    description: str | None = None


class TagUpdate(BaseModel):
    name: str | None = None
    description: str | None = None
    position: int | None = None
    # In a shared account: what this browser showed before the edit, so someone else's text is not overwritten.
    previous_name: str | None = None
    previous_description: str | None = None
    # The tag ids in the order this browser showed before a move, to place the item reliably alongside edits.
    previous_order: list[str] | None = Field(default=None, max_length=1_000)


class StepTagsUpdate(BaseModel):
    """Add or remove tags on one or more steps of a run; changes are merged rather than replaced."""

    candidate_ids: list[str] = Field(min_length=1, max_length=5_000)
    add: list[str] = Field(default_factory=list)
    remove: list[str] = Field(default_factory=list)


class StepTagsResponse(BaseModel):
    tags: dict[str, list[str]]


class CodebookProblemResponse(BaseModel):
    row: int | None = None
    message: str


class CodebookNewDimensionResponse(BaseModel):
    name: str
    tags_per_step: Literal["several", "one"]
    tags: list[str] = []


class CodebookNewTagsResponse(BaseModel):
    dimension: str
    tags: list[str] = []


class CodebookFilledResponse(BaseModel):
    dimension: str
    tag: str | None = None
    field: Literal["short_name", "description"]
    value: str


class CodebookDifferenceResponse(BaseModel):
    key: str
    dimension: str
    tag: str | None = None
    field: Literal["name", "short_name", "description", "tags_per_step"]
    current: str
    from_file: str
    blocked_by_steps: int = 0


class CodebookMissingResponse(BaseModel):
    dimension: str
    tag: str | None = None
    step_count: int = 0
    maybe_renamed: bool = False


class CodebookCheckResponse(BaseModel):
    dimension_count: int
    tag_count: int
    problems: list[CodebookProblemResponse] = []
    guessed_encoding: bool = False
    ignored_columns: list[str] = []
    seen: str = ""
    new_dimensions: list[CodebookNewDimensionResponse] = []
    new_tags: list[CodebookNewTagsResponse] = []
    filled: list[CodebookFilledResponse] = []
    differences: list[CodebookDifferenceResponse] = []
    missing: list[CodebookMissingResponse] = []


class ManualCandidateCreate(BaseModel):
    timestamp_ms: int = Field(ge=0)
