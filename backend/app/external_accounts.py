"""Signing in with the accounts of another system whose users live in a PostgreSQL database, such as 4CAT.

Off unless ``STEPTHROUGH_EXTERNAL_ACCOUNTS`` is on. Off, nothing here connects anywhere, and neither the PostgreSQL
driver nor bcrypt is imported: the server behaves as it did before this module existed.

On, the other system's database offers a view with two columns, ``name`` and ``password`` (a bcrypt hash), which a
read-only role may read. Stepthrough keeps its own account for every person, as projects, tags, expiry and usage hang
on it; only the password check moves, and no password or hash is copied. An account's ``password_source`` says where
its password lives:

- ``local``: in Stepthrough, as before. Administrators, shared and visitor accounts are always local, so they can sign
  in while the other database is down, and the other system never makes anyone an administrator.
- ``external``: in the other system. A sign-in reads that one name's hash from the view and checks the password here.
  Changing the password, and invite and reset links, are refused with a pointer to the other system; switching the
  account off, its tags and its deletion date work as for any account.

The other system's password never opens a local account of the same name: that sign-in is refused and logged, and an
administrator may switch the account to external on purpose. Names are compared ignoring case, as 4CAT does.

A bcrypt check costs about a quarter of a second of processor time, so only a few run at once and the rest wait their
turn. A name the view does not have is checked against a made-up hash of the same cost, so the answer takes as long
and does not tell which names exist.

Sessions of external accounts keep a fingerprint of the hash they were opened with. About every ten minutes the names
of the accounts with open sessions are looked up again (``account_routes.recheck_external_sessions``); a name gone
from the view, or a changed hash, ends the session. While the database cannot be reached, sign-ins through it fail
with a clear message, open sessions continue, and Stepthrough's own accounts sign in as usual. An administrator can
also pause sign-ins through it without a restart (``server_settings``); paused, Stepthrough does not contact the
database at all.

Configuration, from environment variables:

- ``STEPTHROUGH_EXTERNAL_ACCOUNTS``: ``on`` switches it on; off by default.
- ``STEPTHROUGH_EXTERNAL_ACCOUNTS_DATABASE``: the connection string, for example
  ``postgresql://stepthrough_reader@db.example.org:5432/fourcat?sslmode=verify-full``. The password may be in it, or
  in ``PGPASSWORD`` or a password file (``PGPASSFILE``), which the PostgreSQL driver reads by itself.
- ``STEPTHROUGH_EXTERNAL_ACCOUNTS_VIEW``: the view, optionally with its schema; ``stepthrough_users`` by default.
- ``STEPTHROUGH_EXTERNAL_ACCOUNTS_LABEL``: what people call the other system, in messages; ``4CAT`` by default.
- ``STEPTHROUGH_EXTERNAL_ACCOUNTS_WEBSITE``: where people change their password there (optional).
"""

from __future__ import annotations

import hashlib
import logging
import os
import re
import threading
import time
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Literal, Protocol

LOCAL = "local"
EXTERNAL = "external"
PasswordSource = Literal["local", "external"]

DEFAULT_VIEW = "stepthrough_users"
DEFAULT_LABEL = "4CAT"
# A view's name, optionally with its schema: plain identifiers only, so it can be quoted safely.
VIEW_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,62}(\.[A-Za-z_][A-Za-z0-9_]{0,62})?$")

CONNECT_TIMEOUT_SECONDS = 5
STATEMENT_TIMEOUT_MS = 5000
# After the database could not be reached, sign-ins do not try it again for this long, so that a class signing in
# during an outage is not kept waiting for a connection that will not come.
RETRY_AFTER_SECONDS = 30
RECHECK_SECONDS = 10 * 60
# How long a sign-in waits for its turn at a bcrypt check before it is asked to try again.
QUEUE_SECONDS = 15
# bcrypt uses the first 72 bytes of a password; newer versions of the package refuse longer ones instead.
BCRYPT_MAX_BYTES = 72
# A bcrypt hash: its version, its cost (04 to 31, as bcrypt allows) and 53 characters of salt and hash.
BCRYPT_RE = re.compile(r"^\$2[aby]\$(0[4-9]|[12][0-9]|3[01])\$[./A-Za-z0-9]{53}$")
DEFAULT_COST = 12
# The made-up hash for names the view does not have takes the cost of a hash that let someone in, within these
# bounds: an odd hash in the view must not make every refusal slow, or fail.
LEARNED_COST_MIN = 4
LEARNED_COST_MAX = 16
# Names are looked up in batches of at most this many when sessions are checked again.
RECHECK_BATCH = 500

logger = logging.getLogger("stepthrough.accounts")


class ExternalAccountsUnavailable(Exception):
    """The other system's database could not be asked. The message is for administrators and the server log."""


@dataclass(frozen=True)
class ExternalConfig:
    database: str
    view: str = DEFAULT_VIEW
    label: str = DEFAULT_LABEL
    website: str | None = None


def _flag(raw: str) -> bool:
    value = raw.strip().lower()
    if value in ("", "0", "false", "no", "off"):
        return False
    if value in ("1", "true", "yes", "on"):
        return True
    raise ValueError(f"Invalid STEPTHROUGH_EXTERNAL_ACCOUNTS `{raw}`. Use `on` or `off`.")


def config_from_env(environ: Mapping[str, str] = os.environ) -> ExternalConfig | None:
    """The configuration, or ``None`` when signing in with external accounts is off (the default)."""
    if not _flag(environ.get("STEPTHROUGH_EXTERNAL_ACCOUNTS", "")):
        return None
    database = (environ.get("STEPTHROUGH_EXTERNAL_ACCOUNTS_DATABASE") or "").strip()
    if not database:
        raise ValueError(
            "STEPTHROUGH_EXTERNAL_ACCOUNTS is on, but STEPTHROUGH_EXTERNAL_ACCOUNTS_DATABASE is empty. Give the "
            "connection string of the database with the view, for example "
            "postgresql://stepthrough_reader@db.example.org:5432/fourcat?sslmode=verify-full."
        )
    view = (environ.get("STEPTHROUGH_EXTERNAL_ACCOUNTS_VIEW") or DEFAULT_VIEW).strip()
    if not VIEW_RE.match(view):
        raise ValueError(f"Invalid STEPTHROUGH_EXTERNAL_ACCOUNTS_VIEW `{view}`. Use a view's name, or schema.view.")
    label = " ".join((environ.get("STEPTHROUGH_EXTERNAL_ACCOUNTS_LABEL") or DEFAULT_LABEL).split())[:40] or DEFAULT_LABEL
    website = (environ.get("STEPTHROUGH_EXTERNAL_ACCOUNTS_WEBSITE") or "").strip().rstrip("/") or None
    if website and not website.lower().startswith(("https://", "http://")):
        raise ValueError(f"Invalid STEPTHROUGH_EXTERNAL_ACCOUNTS_WEBSITE `{website}`. Give a web address.")
    return ExternalConfig(database=database, view=view, label=label, website=website)


# ── the view ─────────────────────────────────────────────────────────────────────────────────────────────────


class Directory(Protocol):
    """Where the other system's names and hashes are read from: PostgreSQL, or a stand-in in tests."""

    def rows(self, names: Sequence[str]) -> dict[str, list[tuple[str, str | None]]]:
        """For each name asked, the ``(name, password)`` rows of the view whose name equals it, ignoring case.
        Raises ``ExternalAccountsUnavailable`` when the database cannot be asked."""
        ...

    def count(self) -> int:
        """How many rows the view has, to show administrators that the connection works."""
        ...


class PostgresDirectory:
    """Reads the view over a short connection of its own for every question: sign-ins are rare enough, and nothing is
    left open to go stale between them. The connection is read-only, with short timeouts."""

    def __init__(self, database: str, view: str) -> None:
        import psycopg  # only when external accounts are on
        from psycopg import sql
        from psycopg.conninfo import conninfo_to_dict

        self._psycopg = psycopg
        self._params: dict[str, Any] = conninfo_to_dict(database)
        self._params.setdefault("connect_timeout", str(CONNECT_TIMEOUT_SECONDS))
        self._params.setdefault("application_name", "stepthrough")
        # Every statement in a read-only transaction that may take at most a few seconds, whatever the role allows.
        options = f"-c default_transaction_read_only=on -c statement_timeout={STATEMENT_TIMEOUT_MS}"
        self._params["options"] = f"{self._params.get('options', '')} {options}".strip()
        view_name = sql.Identifier(*view.split("."))
        # The names asked come in as one array; each comes back with the rows that match it, so a name that differs
        # in case or in its characters from the view's still finds its way back to the account that asked.
        self._rows_query = sql.SQL(
            "SELECT q.asked, v.name, v.password FROM unnest(%s::text[]) AS q(asked) "
            "JOIN {view} AS v ON lower(v.name) = lower(q.asked)"
        ).format(view=view_name)
        self._count_query = sql.SQL("SELECT count(*) FROM {view}").format(view=view_name)

    def _run(self, query: Any, params: tuple[Any, ...] = ()) -> list[tuple[Any, ...]]:
        try:
            with self._psycopg.connect(**self._params) as conn:
                conn.read_only = True
                with conn.cursor() as cursor:
                    cursor.execute(query, params)
                    return list(cursor.fetchall())
        except self._psycopg.Error as error:
            # The message names the host and the problem, never the password.
            raise ExternalAccountsUnavailable(f"{type(error).__name__}: {str(error).strip() or 'no details'}") from None

    def rows(self, names: Sequence[str]) -> dict[str, list[tuple[str, str | None]]]:
        found: dict[str, list[tuple[str, str | None]]] = {name: [] for name in names}
        for asked, name, password in self._run(self._rows_query, (list(names),)):
            found.setdefault(asked, []).append((name, password))
        return found

    def count(self) -> int:
        return int(self._run(self._count_query)[0][0])


# ── checking passwords ───────────────────────────────────────────────────────────────────────────────────────


Outcome = Literal["match", "no_match", "ambiguous", "unavailable", "busy"]


@dataclass(frozen=True)
class Check:
    outcome: Outcome
    # With a match: the name as the other system has it, and the fingerprint of its hash for the session.
    name: str | None = None
    fingerprint: str | None = None

    @property
    def matched(self) -> bool:
        return self.outcome == "match"


def fingerprint(password_hash: str) -> str:
    """What a session keeps of the hash it was opened with: enough to notice a change, useless for anything else."""
    return hashlib.sha256(password_hash.encode()).hexdigest()[:32]


def _usable(password_hash: str | None) -> bool:
    return bool(password_hash) and BCRYPT_RE.match(password_hash or "") is not None


def _default_checks_at_once() -> int:
    """Half the processor's cores, between 2 and 4: enough for a class signing in, while the app keeps the rest."""
    try:
        cores = len(os.sched_getaffinity(0))
    except AttributeError:  # not on macOS and Windows
        cores = os.cpu_count() or 2
    return max(2, min(4, cores // 2))


class ExternalAccounts:
    """Checks passwords against the view, a few at a time, and remembers how the database last answered."""

    def __init__(self, config: ExternalConfig, directory: Directory | None = None, *, checks_at_once: int | None = None) -> None:
        import bcrypt  # only when external accounts are on

        self.config = config
        self.directory: Directory = directory or PostgresDirectory(config.database, config.view)
        self._bcrypt = bcrypt
        self._turns = threading.BoundedSemaphore(checks_at_once or _default_checks_at_once())
        self._lock = threading.Lock()
        self._retry_at = 0.0
        # The cost of the made-up hash, and the made-up hashes by cost, under a lock of their own so that a slow
        # bcrypt never waits for the status, nor the status for bcrypt.
        self._hash_lock = threading.Lock()
        self._cost = DEFAULT_COST
        self._made_up: dict[int, bytes] = {}
        self.reachable: bool | None = None  # not asked yet
        self.problem: str | None = None
        self.checked_at: float | None = None

    @property
    def label(self) -> str:
        return self.config.label

    # The database's state, for administrators and for deciding whether to try it now.

    def _answered(self) -> None:
        with self._lock:
            self.reachable, self.problem, self.checked_at, self._retry_at = True, None, time.time(), 0.0

    def _failed(self, problem: str) -> None:
        with self._lock:
            first = self.reachable is not False
            self.reachable, self.problem, self.checked_at = False, problem, time.time()
            self._retry_at = time.monotonic() + RETRY_AFTER_SECONDS
        if first:
            logger.error("Could not reach the %s database to check passwords: %s", self.label, problem)
        else:
            logger.warning("The %s database still cannot be reached: %s", self.label, problem)

    def _resting(self) -> bool:
        with self._lock:
            return time.monotonic() < self._retry_at

    def rows(self, names: Sequence[str]) -> dict[str, list[tuple[str, str | None]]]:
        try:
            found = self.directory.rows(names)
        except ExternalAccountsUnavailable as error:
            self._failed(str(error))
            raise
        self._answered()
        return found

    def count(self) -> int:
        """Ask the database how many names the view has, whether or not it failed a moment ago."""
        try:
            number = self.directory.count()
        except ExternalAccountsUnavailable as error:
            self._failed(str(error))
            raise
        self._answered()
        return number

    # bcrypt

    def _made_up_hash(self) -> bytes:
        """A hash of a random password at the usual cost, made once per cost. Two made at once for the same cost:
        the first kept wins, both are as good."""
        with self._hash_lock:
            cost = self._cost
            made = self._made_up.get(cost)
        if made is None:
            made = self._bcrypt.hashpw(os.urandom(16).hex().encode(), self._bcrypt.gensalt(cost))
            with self._hash_lock:
                made = self._made_up.setdefault(cost, made)
        return made

    def warm(self) -> None:
        self._made_up_hash()

    def _matches(self, password: str, password_hash: str | None) -> bool:
        """bcrypt's check, against a made-up hash of the usual cost when there is no usable one."""
        secret = password.encode("utf-8")[:BCRYPT_MAX_BYTES]
        if not _usable(password_hash):
            self._bcrypt.checkpw(secret, self._made_up_hash())
            return False
        assert password_hash is not None
        try:
            matched = self._bcrypt.checkpw(secret, password_hash.encode("ascii"))
        except ValueError:
            return False
        cost = int(BCRYPT_RE.match(password_hash).group(1))  # type: ignore[union-attr]
        if matched and LEARNED_COST_MIN <= cost <= LEARNED_COST_MAX:
            # The other system's own cost, now that a real hash of it let someone in.
            with self._hash_lock:
                self._cost = cost
        return matched

    def check(self, name: str, password: str) -> Check:
        """Whether ``password`` is the one the view has for ``name``. Takes as long for a name it does not have."""
        if self._resting():
            return Check("unavailable")
        if not self._turns.acquire(timeout=QUEUE_SECONDS):
            logger.warning("Too many %s sign-ins at once: one was asked to try again.", self.label)
            return Check("busy")
        try:
            try:
                rows = [row for row in self.rows([name]).get(name, []) if _usable(row[1])]
            except ExternalAccountsUnavailable:
                return Check("unavailable")
            if len(rows) > 1:
                # Names that differ only in case: 4CAT's own table allows them, and nobody can tell which is meant.
                self._matches(password, None)
                logger.warning(
                    "The %s view has %d names that match %r ignoring case; signing in as it is refused.",
                    self.label,
                    len(rows),
                    name,
                )
                return Check("ambiguous")
            found_name, password_hash = rows[0] if rows else (None, None)
            if not self._matches(password, password_hash):
                return Check("no_match")
            assert found_name is not None and password_hash is not None
            return Check("match", name=found_name, fingerprint=fingerprint(password_hash))
        finally:
            self._turns.release()

    def fingerprints(self, names: Iterable[str]) -> dict[str, str | None]:
        """For each name, the fingerprint of the hash the view has for it now, or ``None`` if it has none (or more
        than one). No bcrypt here: only whether the hash is still the same."""
        names = sorted(set(names))
        now: dict[str, str | None] = {}
        for start in range(0, len(names), RECHECK_BATCH):
            batch = names[start : start + RECHECK_BATCH]
            found = self.rows(batch)
            for name in batch:
                usable = [password_hash for _found, password_hash in found.get(name, []) if _usable(password_hash)]
                now[name] = fingerprint(usable[0]) if len(usable) == 1 else None  # type: ignore[arg-type]
        return now

    def status(self) -> dict[str, Any]:
        with self._lock:
            return {"reachable": self.reachable, "problem": self.problem, "checked_at": self.checked_at}


# ── the one the server uses ──────────────────────────────────────────────────────────────────────────────────

_service: ExternalAccounts | None = None


def configure(service: ExternalAccounts | None) -> None:
    global _service
    _service = service


# Hosts that are this machine, and the sslmode values with which libpq never talks without encryption.
LOCAL_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})
ENCRYPTED_SSLMODES = frozenset({"require", "verify-ca", "verify-full"})


def unencrypted_remote_hosts(database: str, environ: Mapping[str, str] = os.environ) -> list[str]:
    """The hosts in a connection string that are not this machine, if the string does not insist on encryption, so
    that the hashes could cross the network readable; empty when all is well. As libpq does, ``PGHOST``,
    ``PGHOSTADDR`` and ``PGSSLMODE`` count where the string says nothing. No host at all, or a directory, is a Unix
    socket on this machine. Only names hosts: never the rest of the string, which may hold the password."""
    from psycopg.conninfo import conninfo_to_dict

    params = conninfo_to_dict(database)
    sslmode = str(params.get("sslmode") or environ.get("PGSSLMODE") or "prefer").strip().lower()
    if sslmode in ENCRYPTED_SSLMODES:
        return []
    named = f"{params.get('host') or environ.get('PGHOST') or ''},{params.get('hostaddr') or environ.get('PGHOSTADDR') or ''}"
    hosts = [host.strip() for host in named.split(",")]
    return [host for host in hosts if host and not host.startswith(("/", "@")) and host.lower() not in LOCAL_HOSTS]


def configure_from_env(*, for_server: bool = True) -> ExternalAccounts | None:
    """Switch external accounts on if the environment says so. Fails with a clear message if the packages are
    missing, so that a misconfigured server does not start as if all were well. For the server (``for_server``), it
    also warns of a connection that may go unencrypted across the network and makes the made-up hash ahead of the
    first sign-in; the command line only needs to know whether it is on, and its name."""
    config = config_from_env()
    if config is None:
        configure(None)
        return None
    try:
        service = ExternalAccounts(config)
    except ImportError as error:
        raise RuntimeError(
            f"STEPTHROUGH_EXTERNAL_ACCOUNTS is on, but {error.name or 'a package it needs'} is not installed. "
            "Install the packages with `uv sync --group external-accounts`."
        ) from error
    configure(service)
    if not for_server:
        return service
    logger.info("Signing in with %s accounts is on, through the view %s.", config.label, config.view)
    if hosts := unencrypted_remote_hosts(config.database):
        logger.warning(
            "The %s database is on another machine (%s), and STEPTHROUGH_EXTERNAL_ACCOUNTS_DATABASE does not insist on "
            "encryption: the password hashes it sends could be read on the way. Add sslmode=verify-full to it (or at "
            "least sslmode=require).",
            config.label,
            ", ".join(hosts),
        )
    # The made-up hash for names the view does not have costs a check's time to make: make it now, not at a sign-in.
    threading.Thread(target=service.warm, name="stepthrough-external-warm", daemon=True).start()
    return service


def service() -> ExternalAccounts | None:
    """The configured service, or ``None`` when external accounts are off."""
    return _service


def is_on() -> bool:
    return _service is not None
