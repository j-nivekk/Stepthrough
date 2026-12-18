from __future__ import annotations

import json
import sqlite3
from contextlib import contextmanager
from pathlib import Path
from uuid import uuid4

from .config import DB_PATH, ensure_app_dirs
from .utils import utc_now

SCHEMA = """
CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    slug TEXT NOT NULL,
    created_at TEXT NOT NULL,
    -- When someone last changed anything in it, and who (a user id); see repository.record_change.
    modified_at TEXT,
    modified_by TEXT
);

CREATE TABLE IF NOT EXISTS recordings (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    filename TEXT NOT NULL,
    slug TEXT NOT NULL,
    source_path TEXT NOT NULL,
    duration_ms INTEGER NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    fps REAL NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS detection_runs (
    id TEXT PRIMARY KEY,
    recording_id TEXT NOT NULL REFERENCES recordings(id) ON DELETE CASCADE,
    status TEXT NOT NULL,
    phase TEXT NOT NULL DEFAULT 'queued',
    analysis_engine TEXT NOT NULL DEFAULT 'scene_v1',
    analysis_preset TEXT NOT NULL DEFAULT 'balanced',
    analysis_advanced TEXT,
    analysis_stable TEXT,
    analysis_config TEXT,
    detector_mode TEXT NOT NULL,
    tolerance REAL NOT NULL,
    min_scene_gap_ms INTEGER NOT NULL,
    sample_fps REAL,
    allow_high_fps_sampling INTEGER NOT NULL DEFAULT 0,
    extract_offset_ms INTEGER NOT NULL,
    progress REAL NOT NULL DEFAULT 0,
    message TEXT,
    candidate_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    started_at TEXT,
    completed_at TEXT,
    updated_at TEXT NOT NULL,
    export_bundle_id TEXT,
    -- When a pathway figure of it was first downloaded, for the progress report (app/progress.py).
    figure_downloaded_at TEXT,
    -- Its number among the runs of its recording, given once and kept: renaming or deleting a run changes no number.
    run_number INTEGER,
    -- A name someone gave it; without one it is called by its number.
    name TEXT,
    -- When someone last changed it (started, renamed, reviewed, ended it), and who (a user id); the analysis at
    -- work changes `updated_at` only.
    modified_at TEXT,
    modified_by TEXT,
    -- The coding scheme its steps are tagged with: one of its project's, exactly when the project has one. Tags of
    -- another scheme stay on its steps, hidden, until it switches back (app/coding.py).
    coding_scheme_id TEXT REFERENCES coding_schemes(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS candidate_frames (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES detection_runs(id) ON DELETE CASCADE,
    recording_id TEXT NOT NULL REFERENCES recordings(id) ON DELETE CASCADE,
    detector_index INTEGER NOT NULL,
    candidate_origin TEXT NOT NULL DEFAULT 'detected',
    timestamp_ms INTEGER NOT NULL,
    timestamp_tc TEXT NOT NULL,
    image_path TEXT NOT NULL,
    scene_score REAL NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending',
    title TEXT,
    notes TEXT,
    image_hash TEXT,
    perceptual_hash TEXT,
    histogram_signature TEXT,
    ocr_text TEXT,
    revisit_group_id TEXT,
    similar_to_candidate_id TEXT,
    similarity_distance REAL,
    score_breakdown TEXT,
    -- The reviewer's say on which screen the step shows, for the pathway. `screen_link`: NULL (decided
    -- automatically), 'new' (a screen of its own) or the id of another step that shows the same screen.
    -- `screen_kind`: NULL (automatic), 'screen' or 'popup'.
    screen_link TEXT,
    screen_kind TEXT,
    -- Where the box of this step goes in the pathway figure: NULL (automatic), 'continue' (on the row of the box it
    -- was reached from) or 'below' (on a row of its own); the box's first step with a say decides.
    pathway_row TEXT,
    -- The reviewer's say that after this step the user went back to an earlier screen, with no step of its own for it:
    -- NULL, or the id of an earlier step that shows that screen.
    returns_to TEXT,
    -- What the engine found (since 1.2.0): the earlier step that shows the same screen, NULL when there is none, and why
    -- (or that it is another screen). Both NULL: an engine that did not look, or a step added by hand.
    same_screen_as TEXT,
    same_screen_reason TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    -- Reading the text of the screenshot (app/text_reading.py). `text_state`: NULL (not asked for, or read by a version
    -- before 1.5.0), 'waiting', 'read' or 'failed'. `text_reading`: what was read, as JSON: the engine, the size of the
    -- screenshot and its lines with their places; `ocr_text` has the same text in one piece. Last, as it can be large.
    text_state TEXT,
    text_reading TEXT,
    UNIQUE(run_id, detector_index)
);

CREATE TABLE IF NOT EXISTS export_bundles (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES detection_runs(id) ON DELETE CASCADE,
    output_dir TEXT NOT NULL,
    zip_path TEXT NOT NULL,
    item_count INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    retained INTEGER NOT NULL DEFAULT 0
);

-- The phases of a run: named stretches of the recording, kept as where each one starts (services/pathway.py). A
-- name holds until the next start; an empty name ends the phase before it.
CREATE TABLE IF NOT EXISTS run_phases (
    run_id TEXT NOT NULL REFERENCES detection_runs(id) ON DELETE CASCADE,
    start_ms INTEGER NOT NULL,
    name TEXT NOT NULL,
    PRIMARY KEY (run_id, start_ms)
);

CREATE TABLE IF NOT EXISTS run_events (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES detection_runs(id) ON DELETE CASCADE,
    phase TEXT NOT NULL,
    level TEXT NOT NULL,
    message TEXT NOT NULL,
    progress REAL,
    created_at TEXT NOT NULL
);

-- A project's coding schemes (app/coding.py), in order: each has ordered dimensions, each with ordered tags, applied
-- to steps. The first one is the one the `/coding-scheme` routes act on.
CREATE TABLE IF NOT EXISTS coding_schemes (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    description TEXT,
    position INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    modified_at TEXT,
    modified_by TEXT
);

-- `project_id` stays filled beside `scheme_id`, so that a version before 1.5.12 can still read the database.
CREATE TABLE IF NOT EXISTS tag_dimensions (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    short_name TEXT,
    description TEXT,
    multiple INTEGER NOT NULL DEFAULT 1,
    position INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    scheme_id TEXT REFERENCES coding_schemes(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS tags (
    id TEXT PRIMARY KEY,
    dimension_id TEXT NOT NULL REFERENCES tag_dimensions(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    description TEXT,
    position INTEGER NOT NULL,
    created_at TEXT NOT NULL
);

-- Tags given to steps. `tagged_by` is a user id without a foreign key, so deleting an account keeps its coding.
CREATE TABLE IF NOT EXISTS step_tags (
    step_id TEXT NOT NULL REFERENCES candidate_frames(id) ON DELETE CASCADE,
    tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    tagged_by TEXT,
    tagged_at TEXT NOT NULL,
    PRIMARY KEY (step_id, tag_id)
);

-- People who use the app. `name` is what they log in with (any case); `tags` is a JSON list, and the `admin` tag
-- makes an administrator. `password_hash` is empty until they set a password from their invitation link.
-- `delete_after` is a date (YYYY-MM-DD) from which the account and the projects only it owns are deleted.
-- `password_source` says where the password lives: `local` (here) or `external` (in another system, such as 4CAT,
-- whose view is asked at every sign-in; app/external_accounts.py). An external account has no `password_hash`.
-- The standalone app has one built-in user (LOCAL_USER_ID) and no login.
CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name TEXT,
    tags TEXT NOT NULL DEFAULT '[]',
    is_disabled INTEGER NOT NULL DEFAULT 0,
    delete_after TEXT,
    notes TEXT,
    password_hash TEXT,
    created_at TEXT NOT NULL,
    last_seen_at TEXT,
    password_source TEXT NOT NULL DEFAULT 'local'
);

-- Logged-in browsers. The cookie holds a random token; only its SHA-256 is stored, so a copy of the database
-- cannot be used to log in. `external_fingerprint`: for an external account, a fingerprint of the hash the other
-- system had when the session began; a change ends the session (app/external_accounts.py).
CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    external_fingerprint TEXT
);

-- One-time links to set a password: `invite` for a new account, `reset` for a forgotten password. At most one per
-- user; like sessions, only the token's SHA-256 is stored.
CREATE TABLE IF NOT EXISTS user_links (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    purpose TEXT NOT NULL CHECK (purpose IN ('invite', 'reset')),
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
);

-- Who may open a project. `member` is a user id, or `tag:<name>` for everyone with that tag.
-- Recordings, runs, steps and exports follow their project.
CREATE TABLE IF NOT EXISTS project_members (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    member TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'owner' CHECK (role IN ('owner', 'editor', 'viewer')),
    created_at TEXT NOT NULL,
    PRIMARY KEY (project_id, member)
);

-- Owners can look up an open invite again, so its code is kept readable, without the dash.
CREATE TABLE IF NOT EXISTS project_invites (
    project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    code TEXT NOT NULL UNIQUE,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
);

-- Analysis settings that someone saved to start new runs from: their own defaults (`project_id` NULL), or theirs
-- for one project. `settings` is a run's settings as JSON. They belong to the account, so they follow it to every
-- computer, and go with the account or the project.
CREATE TABLE IF NOT EXISTS saved_run_settings (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
    settings TEXT NOT NULL,
    saved_at TEXT NOT NULL
);

-- What an administrator changed while the server runs (app/server_settings.py); a value as JSON.
CREATE TABLE IF NOT EXISTS server_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

-- How the app is used, for the teaching team (app/usage.py); deleted after the keeping time.
CREATE TABLE IF NOT EXISTS usage_events (
    at TEXT NOT NULL,
    account_id TEXT,
    browser TEXT,
    kind TEXT NOT NULL,
    detail TEXT
);
CREATE INDEX IF NOT EXISTS idx_usage_events_at ON usage_events(at);

-- Bytes in and out per hour, account ('' before a login) and kind (app/traffic.py); deleted with the usage events.
CREATE TABLE IF NOT EXISTS traffic (
    hour TEXT NOT NULL,
    account_id TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL,
    requests INTEGER NOT NULL,
    bytes_in INTEGER NOT NULL,
    bytes_out INTEGER NOT NULL,
    PRIMARY KEY (hour, account_id, category)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_saved_run_settings_scope ON saved_run_settings(user_id, IFNULL(project_id, ''));
CREATE INDEX IF NOT EXISTS idx_saved_run_settings_project ON saved_run_settings(project_id);
CREATE INDEX IF NOT EXISTS idx_project_members_member ON project_members(member);
CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_recordings_project_id ON recordings(project_id);
CREATE INDEX IF NOT EXISTS idx_runs_recording_id ON detection_runs(recording_id);
CREATE INDEX IF NOT EXISTS idx_export_bundles_run_id ON export_bundles(run_id);
CREATE INDEX IF NOT EXISTS idx_candidates_run_id ON candidate_frames(run_id);
CREATE INDEX IF NOT EXISTS idx_run_events_run_id ON run_events(run_id, created_at);
CREATE INDEX IF NOT EXISTS idx_tag_dimensions_project_id ON tag_dimensions(project_id);
CREATE INDEX IF NOT EXISTS idx_tags_dimension_id ON tags(dimension_id);
CREATE INDEX IF NOT EXISTS idx_step_tags_tag_id ON step_tags(tag_id);
"""


# The standalone app's only user, and the owner of every project made before there were users.
LOCAL_USER_ID = "local"
LOCAL_USER_NAME = "local"
ADMIN_TAG = "admin"
SHARED_TAG = "shared"
# A visitor account works as a shared one, with limits on top (app/visitors.py). It never carries the shared tag as
# well, and neither tag goes on an administrator (user_admin.account_tags).
VISITOR_TAG = "visitor"


def acts_as_shared(tags: list[str] | tuple[str, ...]) -> bool:
    """Whether an account with these tags is used by many people at once: a shared account, or a visitor one."""
    return ADMIN_TAG not in tags and (SHARED_TAG in tags or VISITOR_TAG in tags)

# Runs write progress from their own threads while requests read and write too. A writer waits this long for
# another to finish instead of failing at once with "database is locked" (sqlite3's default is 5 s).
BUSY_TIMEOUT_SECONDS = 30


def get_connection() -> sqlite3.Connection:
    ensure_app_dirs()
    conn = sqlite3.connect(DB_PATH, check_same_thread=False, timeout=BUSY_TIMEOUT_SECONDS)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


@contextmanager
def connect() -> sqlite3.Connection:
    conn = get_connection()
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def _table_columns(conn: sqlite3.Connection, table_name: str) -> set[str]:
    return {row[1] for row in conn.execute(f"PRAGMA table_info({table_name})").fetchall()}


def _ensure_column(conn: sqlite3.Connection, table_name: str, column_name: str, definition: str) -> None:
    if column_name not in _table_columns(conn, table_name):
        conn.execute(f"ALTER TABLE {table_name} ADD COLUMN {column_name} {definition}")


def _migrate_export_bundles(conn: sqlite3.Connection) -> None:
    if "retained" in _table_columns(conn, "export_bundles"):
        return
    conn.executescript("""
        BEGIN IMMEDIATE;
        ALTER TABLE export_bundles RENAME TO legacy_export_bundles;
        CREATE TABLE export_bundles (
            id TEXT PRIMARY KEY,
            run_id TEXT NOT NULL REFERENCES detection_runs(id) ON DELETE CASCADE,
            output_dir TEXT NOT NULL,
            zip_path TEXT NOT NULL,
            item_count INTEGER NOT NULL,
            created_at TEXT NOT NULL,
            retained INTEGER NOT NULL DEFAULT 0
        );
        INSERT INTO export_bundles (id, run_id, output_dir, zip_path, item_count, created_at)
            SELECT id, run_id, output_dir, zip_path, item_count, created_at FROM legacy_export_bundles;
        UPDATE detection_runs
            SET export_bundle_id = (SELECT id FROM export_bundles WHERE run_id = detection_runs.id)
            WHERE EXISTS (SELECT 1 FROM export_bundles WHERE run_id = detection_runs.id);
        DROP TABLE legacy_export_bundles;
        CREATE INDEX idx_export_bundles_run_id ON export_bundles(run_id);
        COMMIT;
    """)


def _migrate_project_members(conn: sqlite3.Connection) -> None:
    schema = conn.execute("SELECT sql FROM sqlite_master WHERE name = 'project_members'").fetchone()[0]
    if "editor" in schema.lower():
        return
    conn.executescript("""
        BEGIN IMMEDIATE;
        ALTER TABLE project_members RENAME TO legacy_project_members;
        CREATE TABLE project_members (
            project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
            member TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'owner' CHECK (role IN ('owner', 'editor', 'viewer')),
            created_at TEXT NOT NULL,
            PRIMARY KEY (project_id, member)
        );
        INSERT INTO project_members (project_id, member, role, created_at)
            SELECT project_id, member, role, created_at FROM legacy_project_members;
        DROP TABLE legacy_project_members;
        CREATE INDEX idx_project_members_member ON project_members(member);
        COMMIT;
    """)


def _number_runs(conn: sqlite3.Connection) -> None:
    """Give runs made before runs had a stored number one: in the order they were made, after any numbered runs of
    the same recording. That is the number the tasks list showed for them, worked out on the page."""
    rows = conn.execute(
        """
        SELECT id, recording_id FROM detection_runs WHERE run_number IS NULL ORDER BY recording_id, created_at, id
        """
    ).fetchall()
    numbers: dict[str, int] = {}
    for run_id, recording_id in rows:
        if recording_id not in numbers:
            numbers[recording_id] = conn.execute(
                "SELECT COALESCE(MAX(run_number), 0) FROM detection_runs WHERE recording_id = ?", (recording_id,)
            ).fetchone()[0]
        numbers[recording_id] += 1
        conn.execute("UPDATE detection_runs SET run_number = ? WHERE id = ?", (numbers[recording_id], run_id))


def _backfill_detection_run_phase(conn: sqlite3.Connection) -> None:
    conn.execute(
        """
        UPDATE detection_runs
        SET phase = CASE status
            WHEN 'completed' THEN 'completed'
            WHEN 'failed' THEN 'failed'
            WHEN 'cancelled' THEN 'cancelled'
            WHEN 'awaiting_fallback' THEN 'awaiting_fallback'
            WHEN 'running' THEN 'primary_scan'
            ELSE 'queued'
        END
        WHERE phase IS NULL OR phase = '' OR phase = 'queued'
        """
    )


def _ensure_local_user(conn: sqlite3.Connection) -> None:
    conn.execute(
        """
        INSERT OR IGNORE INTO users (id, name, display_name, tags, created_at)
        VALUES (?, ?, 'This computer', ?, ?)
        """,
        (LOCAL_USER_ID, LOCAL_USER_NAME, json.dumps([ADMIN_TAG]), utc_now()),
    )


def _adopt_projects_without_members(conn: sqlite3.Connection) -> None:
    """Give projects that nobody may open (all of them, in a database from before users) to the built-in user."""
    conn.execute(
        """
        INSERT INTO project_members (project_id, member, role, created_at)
        SELECT p.id, ?, 'owner', p.created_at
        FROM projects p
        WHERE NOT EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = p.id)
        """,
        (LOCAL_USER_ID,),
    )


# The first coding scheme of a project, as everywhere (app/coding.py): the one the `/coding-scheme` routes act on.
_FIRST_SCHEME = "ORDER BY s.position ASC, s.created_at ASC, s.id ASC LIMIT 1"


def _adopt_coding_schemes(conn: sqlite3.Connection) -> None:
    """Put coding that has no scheme in one. Before 1.5.12 a project had one coding scheme, its dimensions, without a
    row of its own: each project with dimensions and no scheme gets one, its dimensions join its first scheme, and so
    do its runs. Also takes in what a version before 1.5.12 added to a database that 1.5.12 had used already."""
    for project_id, first_dimension_at in conn.execute(
        """
        SELECT p.id, (SELECT MIN(d.created_at) FROM tag_dimensions d WHERE d.project_id = p.id)
        FROM projects p
        WHERE EXISTS (SELECT 1 FROM tag_dimensions d WHERE d.project_id = p.id)
          AND NOT EXISTS (SELECT 1 FROM coding_schemes s WHERE s.project_id = p.id)
        """
    ).fetchall():
        conn.execute(
            """
            INSERT INTO coding_schemes (id, project_id, name, description, position, created_at)
            VALUES (?, ?, 'Coding scheme', NULL, 0, ?)
            """,
            (uuid4().hex, project_id, first_dimension_at or utc_now()),
        )
    conn.execute(
        f"""
        UPDATE tag_dimensions
        SET scheme_id = (SELECT s.id FROM coding_schemes s WHERE s.project_id = tag_dimensions.project_id {_FIRST_SCHEME})
        WHERE scheme_id IS NULL
          AND EXISTS (SELECT 1 FROM coding_schemes s WHERE s.project_id = tag_dimensions.project_id)
        """
    )
    conn.execute(
        f"""
        UPDATE detection_runs
        SET coding_scheme_id = (
            SELECT s.id FROM coding_schemes s JOIN recordings r ON r.project_id = s.project_id
            WHERE r.id = detection_runs.recording_id {_FIRST_SCHEME}
        )
        WHERE coding_scheme_id IS NULL
          AND EXISTS (
            SELECT 1 FROM coding_schemes s JOIN recordings r ON r.project_id = s.project_id
            WHERE r.id = detection_runs.recording_id
          )
        """
    )


def reset_db() -> None:
    """Drop all projects and what is in them, and reinitialise the schema. Accounts and logins are kept, so an
    administrator who resets a shared server can still log in afterwards, and so are everyone's own default
    settings; settings saved for a project go with it."""
    ensure_app_dirs()
    with connect() as conn:
        conn.executescript("""
            PRAGMA foreign_keys = OFF;
            DROP TABLE IF EXISTS step_tags;
            DROP TABLE IF EXISTS tags;
            DROP TABLE IF EXISTS tag_dimensions;
            DROP TABLE IF EXISTS coding_schemes;
            DROP TABLE IF EXISTS project_invites;
            DROP TABLE IF EXISTS project_members;
            DROP TABLE IF EXISTS export_bundles;
            DROP TABLE IF EXISTS run_events;
            DROP TABLE IF EXISTS candidate_frames;
            DROP TABLE IF EXISTS detection_runs;
            DROP TABLE IF EXISTS recordings;
            DROP TABLE IF EXISTS projects;
            PRAGMA foreign_keys = ON;
        """)
    init_db()
    with connect() as conn:
        # Dropping `projects` with foreign keys off does not cascade.
        conn.execute("DELETE FROM saved_run_settings WHERE project_id IS NOT NULL")


def init_db() -> None:
    ensure_app_dirs()
    Path(DB_PATH).parent.mkdir(parents=True, exist_ok=True)
    with connect() as conn:
        # Write-ahead logging lets readers carry on while a run writes, and is a property of the file, so set once
        # here. Back the database up with SQLite's backup API (`python -m app.backup`), not by copying the file.
        conn.execute("PRAGMA journal_mode = WAL")
        conn.executescript(SCHEMA)
        _migrate_export_bundles(conn)
        _migrate_project_members(conn)
        _ensure_column(conn, "detection_runs", "phase", "TEXT NOT NULL DEFAULT 'queued'")
        _ensure_column(conn, "detection_runs", "analysis_engine", "TEXT NOT NULL DEFAULT 'scene_v1'")
        _ensure_column(conn, "detection_runs", "analysis_preset", "TEXT NOT NULL DEFAULT 'balanced'")
        _ensure_column(conn, "detection_runs", "analysis_advanced", "TEXT")
        _ensure_column(conn, "detection_runs", "analysis_config", "TEXT")
        _ensure_column(conn, "detection_runs", "analysis_stable", "TEXT")
        _ensure_column(conn, "detection_runs", "allow_high_fps_sampling", "INTEGER NOT NULL DEFAULT 0")
        _ensure_column(conn, "detection_runs", "figure_downloaded_at", "TEXT")
        _ensure_column(conn, "detection_runs", "run_number", "INTEGER")
        _ensure_column(conn, "detection_runs", "name", "TEXT")
        _ensure_column(conn, "detection_runs", "modified_at", "TEXT")
        _ensure_column(conn, "detection_runs", "modified_by", "TEXT")
        _ensure_column(conn, "projects", "modified_at", "TEXT")
        _ensure_column(conn, "projects", "modified_by", "TEXT")
        # A visitor's project an administrator gave more time: kept at least until then (app/visitors.py).
        _ensure_column(conn, "projects", "keep_until", "TEXT")
        _ensure_column(conn, "candidate_frames", "candidate_origin", "TEXT NOT NULL DEFAULT 'detected'")
        _ensure_column(conn, "candidate_frames", "perceptual_hash", "TEXT")
        _ensure_column(conn, "candidate_frames", "ocr_text", "TEXT")
        _ensure_column(conn, "candidate_frames", "score_breakdown", "TEXT")
        _ensure_column(conn, "candidate_frames", "screen_link", "TEXT")
        _ensure_column(conn, "candidate_frames", "screen_kind", "TEXT")
        _ensure_column(conn, "candidate_frames", "pathway_row", "TEXT")
        _ensure_column(conn, "candidate_frames", "returns_to", "TEXT")
        _ensure_column(conn, "candidate_frames", "same_screen_as", "TEXT")
        _ensure_column(conn, "candidate_frames", "same_screen_reason", "TEXT")
        _ensure_column(conn, "candidate_frames", "text_state", "TEXT")
        _ensure_column(conn, "candidate_frames", "text_reading", "TEXT")
        _ensure_column(conn, "recordings", "working_path", "TEXT")
        _ensure_column(conn, "tag_dimensions", "short_name", "TEXT")
        _ensure_column(conn, "tag_dimensions", "scheme_id", "TEXT REFERENCES coding_schemes(id) ON DELETE CASCADE")
        _ensure_column(
            conn, "detection_runs", "coding_scheme_id", "TEXT REFERENCES coding_schemes(id) ON DELETE SET NULL"
        )
        _ensure_column(conn, "users", "notes", "TEXT")
        _ensure_column(conn, "users", "password_hash", "TEXT")
        _ensure_column(conn, "users", "password_source", "TEXT NOT NULL DEFAULT 'local'")
        _ensure_column(conn, "sessions", "external_fingerprint", "TEXT")
        # Indexes on columns added above, so only once they are there.
        conn.execute("CREATE INDEX IF NOT EXISTS idx_coding_schemes_project_id ON coding_schemes(project_id)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_tag_dimensions_scheme_id ON tag_dimensions(scheme_id)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_runs_coding_scheme_id ON detection_runs(coding_scheme_id)")
        _backfill_detection_run_phase(conn)
        _number_runs(conn)
        _ensure_local_user(conn)
        conn.execute(
            """
            UPDATE users
            SET tags = (SELECT json_group_array(value) FROM json_each(users.tags) WHERE value != ?)
            WHERE ? IN (SELECT value FROM json_each(users.tags))
              AND ? IN (SELECT value FROM json_each(users.tags))
            """,
            (SHARED_TAG, SHARED_TAG, ADMIN_TAG),
        )
        # A visitor account is a shared account already, and an administrator neither.
        for tag, beside in ((SHARED_TAG, VISITOR_TAG), (VISITOR_TAG, ADMIN_TAG)):
            conn.execute(
                """
                UPDATE users
                SET tags = (SELECT json_group_array(value) FROM json_each(users.tags) WHERE value != ?)
                WHERE ? IN (SELECT value FROM json_each(users.tags))
                  AND ? IN (SELECT value FROM json_each(users.tags))
                """,
                (tag, tag, beside),
            )
        _adopt_projects_without_members(conn)
        _adopt_coding_schemes(conn)
