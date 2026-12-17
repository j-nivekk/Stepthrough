"""Signing in with the accounts of another system (app/external_accounts.py) against a real PostgreSQL: the view, the
read-only role and its rights, as docs/wiki/Signing-In-with-4CAT-Accounts.md sets them up, in a made-up database
shaped like 4CAT's.

Skipped unless a PostgreSQL answers at STEPTHROUGH_TEST_POSTGRES (by default the throwaway container below). It needs
a superuser, makes a database and a role of its own with random names, and drops both afterwards. Start one with:

    docker run -d --rm --name stepthrough-test-postgres -e POSTGRES_PASSWORD=throwaway \\
        -p 127.0.0.1:55432:5432 postgres:17

and stop it with `docker stop stepthrough-test-postgres` (``--rm`` removes it, with its data)."""

from __future__ import annotations

import os
import secrets
from collections.abc import Iterator
from dataclasses import dataclass

import pytest

psycopg = pytest.importorskip('psycopg')
bcrypt = pytest.importorskip('bcrypt')

from fastapi.testclient import TestClient  # noqa: E402
from psycopg import sql  # noqa: E402
from psycopg.conninfo import conninfo_to_dict, make_conninfo  # noqa: E402

from app import account_routes, accounts, external_accounts, main, server_settings  # noqa: E402
from app.accounts import LoginLimiter  # noqa: E402
from app.account_routes import recheck_external_sessions  # noqa: E402
from app.external_accounts import ExternalAccounts, ExternalAccountsUnavailable, ExternalConfig, PostgresDirectory  # noqa: E402
from app.repository import find_user_by_name, get_password_hash  # noqa: E402
from app.user_admin import create_account  # noqa: E402

SERVER = os.environ.get('STEPTHROUGH_TEST_POSTGRES', 'postgresql://postgres:throwaway@127.0.0.1:55432/postgres')
ADMIN_PASSWORD = 'correct horse battery'


def _server_answers() -> str | None:
    try:
        with psycopg.connect(SERVER, connect_timeout=2):
            return None
    except psycopg.Error as error:
        return f'{type(error).__name__}: {error}'.strip()


_problem = _server_answers()
if _problem is not None:
    pytest.skip(f'no PostgreSQL to test against at STEPTHROUGH_TEST_POSTGRES ({_problem})', allow_module_level=True)


def bcrypt_hash(password: str) -> str:
    """A hash as 4CAT makes them ($2b$), but cheap: cost 4 instead of 12."""
    return bcrypt.hashpw(password.encode(), bcrypt.gensalt(4)).decode()


# A made-up 4CAT: the columns of its users table (4CAT's backend/database.sql), its two built-in users with no
# password, two people who can sign in, one switched off, one invited who never set a password, and two names that
# differ only in case, which 4CAT's own table allows.
USERS_TABLE = """
CREATE TABLE users (
  name              TEXT UNIQUE PRIMARY KEY,
  password          TEXT,
  register_token    TEXT DEFAULT '',
  timestamp_created INTEGER DEFAULT 0,
  timestamp_token   INTEGER DEFAULT 0,
  timestamp_seen    INTEGER DEFAULT 0,
  userdata          TEXT DEFAULT '{}',
  is_deactivated    BOOLEAN DEFAULT FALSE,
  tags              JSONB DEFAULT '[]'
)
"""
PEOPLE = [
    ('anonymous', '', False),
    ('autologin', '', False),
    ('anna@example.org', 'anna in 4cat', False),
    ('bob@example.org', 'bob in 4cat', False),
    ('carol@example.org', 'carol in 4cat', True),
    ('erin@example.org', None, False),
    ('Dan@example.org', 'dan in 4cat', False),
    ('dan@example.org', 'the other dan', False),
]

# As the wiki page has it, for the database's owner to run.
VIEW = """
CREATE VIEW stepthrough_users WITH (security_barrier) AS
  SELECT name, password
  FROM users
  WHERE NOT is_deactivated
    AND password LIKE '$2%'
"""


@dataclass
class Made:
    owner: str  # the superuser, in the made-up database
    reader: str  # the read-only role, as Stepthrough would connect
    reader_role: str


@pytest.fixture(scope='module')
def fourcat() -> Iterator[Made]:
    suffix = secrets.token_hex(4)
    database = f'stepthrough_test_{suffix}'
    role = f'stepthrough_test_reader_{suffix}'
    role_password = secrets.token_urlsafe(16)
    with psycopg.connect(SERVER, autocommit=True) as server:
        server.execute(sql.SQL('CREATE DATABASE {}').format(sql.Identifier(database)))
    owner = make_conninfo(SERVER, dbname=database)
    reader = make_conninfo(SERVER, dbname=database, user=role, password=role_password)
    try:
        with psycopg.connect(owner, autocommit=True) as conn:
            conn.execute(USERS_TABLE)
            with conn.cursor() as cursor:
                cursor.executemany(
                    'INSERT INTO users (name, password, is_deactivated) VALUES (%s, %s, %s)',
                    [(name, bcrypt_hash(password) if password else password, off) for name, password, off in PEOPLE],
                )
            conn.execute(VIEW)
            role_id = sql.Identifier(role)
            conn.execute(sql.SQL('CREATE ROLE {} LOGIN PASSWORD {} CONNECTION LIMIT 10').format(role_id, sql.Literal(role_password)))
            conn.execute(sql.SQL('ALTER ROLE {} SET default_transaction_read_only = on').format(role_id))
            conn.execute(sql.SQL('GRANT CONNECT ON DATABASE {} TO {}').format(sql.Identifier(database), role_id))
            conn.execute(sql.SQL('GRANT USAGE ON SCHEMA public TO {}').format(role_id))
            conn.execute(sql.SQL('GRANT SELECT ON stepthrough_users TO {}').format(role_id))
        yield Made(owner=owner, reader=reader, reader_role=role)
    finally:
        with psycopg.connect(SERVER, autocommit=True) as server:
            server.execute(sql.SQL('DROP DATABASE IF EXISTS {} WITH (FORCE)').format(sql.Identifier(database)))
            server.execute(sql.SQL('DROP ROLE IF EXISTS {}').format(sql.Identifier(role)))


def owner_runs(made: Made, statement: str, params: tuple = ()) -> None:
    with psycopg.connect(made.owner, autocommit=True) as conn:
        conn.execute(statement, params)


# ── the view and the role ────────────────────────────────────────────────────────────────────────────────────


def test_the_view_lists_only_people_who_can_sign_in(fourcat: Made) -> None:
    directory = PostgresDirectory(fourcat.reader, 'stepthrough_users')
    assert directory.count() == 4  # anna, bob and both dans
    found = directory.rows(['ANNA@example.org', 'carol@example.org', 'erin@example.org', 'anonymous', 'nobody@example.org', 'dan@example.org'])
    assert [name for name, _hash in found['ANNA@example.org']] == ['anna@example.org']
    assert found['ANNA@example.org'][0][1].startswith('$2b$04$')
    assert found['carol@example.org'] == []  # switched off in 4CAT
    assert found['erin@example.org'] == []  # never set a password
    assert found['anonymous'] == []  # 4CAT's own, without a password
    assert found['nobody@example.org'] == []
    assert sorted(name for name, _hash in found['dan@example.org']) == ['Dan@example.org', 'dan@example.org']


def test_the_role_reads_the_view_and_nothing_else(fourcat: Made) -> None:
    with psycopg.connect(fourcat.reader, autocommit=True) as conn:
        assert conn.execute('SHOW default_transaction_read_only').fetchone() == ('on',)
        assert conn.execute('SELECT count(*) FROM stepthrough_users').fetchone() == (4,)
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            conn.execute('SELECT name, password FROM users')
        with pytest.raises(psycopg.errors.ReadOnlySqlTransaction):
            conn.execute('CREATE TEMP TABLE kept (x int)')
        with pytest.raises((psycopg.errors.ReadOnlySqlTransaction, psycopg.errors.InsufficientPrivilege)):
            conn.execute("INSERT INTO users (name) VALUES ('mallory@example.org')")
        # Even with read-only switched off for its own transaction, it may change nothing.
        conn.execute('SET default_transaction_read_only = off')
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            conn.execute("UPDATE stepthrough_users SET password = 'x'")
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            conn.execute('CREATE TABLE public.kept (x int)')


def test_a_wrong_role_password_or_view_name_is_an_outage_with_a_reason(fourcat: Made) -> None:
    wrong = make_conninfo(fourcat.reader, password='not the password')
    with pytest.raises(ExternalAccountsUnavailable, match='OperationalError') as caught:
        PostgresDirectory(wrong, 'stepthrough_users').count()
    assert 'not the password' not in str(caught.value)
    with pytest.raises(ExternalAccountsUnavailable, match='UndefinedTable'):
        PostgresDirectory(fourcat.reader, 'no_such_view').rows(['anna@example.org'])
    params = conninfo_to_dict(fourcat.reader)
    with pytest.raises(ExternalAccountsUnavailable, match='OperationalError'):
        PostgresDirectory(make_conninfo(fourcat.reader, port=1, host=params.get('host', '127.0.0.1')), 'stepthrough_users').count()


def test_a_password_check_against_the_view(fourcat: Made) -> None:
    service = ExternalAccounts(ExternalConfig(database=fourcat.reader, label='4CAT'))
    service._cost = 4
    match = service.check('Anna@Example.org', 'anna in 4cat')
    assert (match.outcome, match.name) == ('match', 'anna@example.org')
    assert service.check('anna@example.org', 'anna in stepthrough').outcome == 'no_match'
    assert service.check('carol@example.org', 'carol in 4cat').outcome == 'no_match'
    assert service.check('nobody@example.org', 'anything').outcome == 'no_match'
    assert service.check('DAN@example.org', 'dan in 4cat').outcome == 'ambiguous'
    assert service.fingerprints(['anna@example.org', 'carol@example.org']) == {'anna@example.org': match.fingerprint, 'carol@example.org': None}
    assert service.status()['reachable'] is True


# ── signing in, end to end ───────────────────────────────────────────────────────────────────────────────────


@pytest.fixture()
def server_on(fourcat: Made, client: TestClient, monkeypatch: pytest.MonkeyPatch) -> Iterator[ExternalAccounts]:
    """A shared server with external accounts switched on, reading the made-up 4CAT's view."""
    monkeypatch.setattr(main.app.state, 'auth_mode', 'password')
    monkeypatch.setattr(accounts, 'PASSWORD_ITERATIONS', 1_000)
    monkeypatch.setattr(account_routes, 'login_limiter', LoginLimiter())
    service = ExternalAccounts(ExternalConfig(database=fourcat.reader, label='4CAT', website='https://4cat.example.org'))
    service._cost = 4
    monkeypatch.setattr(external_accounts, '_service', service)
    configured = server_settings._configured_analyses
    server_settings.load(configured)
    yield service
    external_accounts.configure(None)
    server_settings.load(configured)


def sign_in(name: str, password: str) -> tuple[TestClient, int]:
    browser = TestClient(main.app)
    return browser, browser.post('/auth/login', json={'name': name, 'password': password}).status_code


def test_a_first_sign_in_makes_the_account_and_a_changed_password_ends_the_session(fourcat: Made, server_on: ExternalAccounts) -> None:
    create_account('ada', tags=['admin'], password=ADMIN_PASSWORD)
    admin, status = sign_in('ada', ADMIN_PASSWORD)
    assert status == 200
    assert admin.post('/admin/external-accounts/check').json()['names'] == 4
    assert admin.patch('/admin/server-settings', json={'external_accounts_create': True, 'external_accounts_tags': ['course']}).status_code == 200

    assert sign_in('anna@example.org', 'anna in stepthrough')[1] == 401
    anna, status = sign_in('Anna@example.org', 'anna in 4cat')
    assert status == 200
    account = find_user_by_name('anna@example.org')
    assert account is not None and account['password_source'] == 'external' and account['tags'] == '["course"]'
    assert get_password_hash(account['id']) is None  # nothing copied
    assert anna.get('/auth/session').json()['user']['name'] == 'anna@example.org'
    bob, status = sign_in('bob@example.org', 'bob in 4cat')
    assert status == 200
    assert sign_in('carol@example.org', 'carol in 4cat')[1] == 401
    assert sign_in('dan@example.org', 'dan in 4cat')[1] == 401

    assert recheck_external_sessions() == 0  # nothing changed
    owner_runs(fourcat, "UPDATE users SET password = %s WHERE name = 'anna@example.org'", (bcrypt_hash('anna changed it'),))
    owner_runs(fourcat, "UPDATE users SET is_deactivated = TRUE WHERE name = 'bob@example.org'")
    try:
        assert recheck_external_sessions() == 2
        assert anna.get('/auth/session').json()['user'] is None
        assert bob.get('/auth/session').json()['user'] is None
        assert admin.get('/auth/session').json()['user']['name'] == 'ada'
        assert sign_in('anna@example.org', 'anna changed it')[1] == 200
    finally:
        owner_runs(fourcat, "UPDATE users SET password = %s WHERE name = 'anna@example.org'", (bcrypt_hash('anna in 4cat'),))
        owner_runs(fourcat, "UPDATE users SET is_deactivated = FALSE WHERE name = 'bob@example.org'")


def test_when_the_database_cannot_be_reached_administrators_still_sign_in(fourcat: Made, server_on: ExternalAccounts, monkeypatch: pytest.MonkeyPatch) -> None:
    create_account('ada', tags=['admin'], password=ADMIN_PASSWORD)
    create_account('anna@example.org', password_source='external')
    anna, status = sign_in('anna@example.org', 'anna in 4cat')
    assert status == 200
    host = conninfo_to_dict(fourcat.reader).get('host', '127.0.0.1')
    gone = ExternalAccounts(ExternalConfig(database=make_conninfo(fourcat.reader, host=host, port=1), label='4CAT'))
    monkeypatch.setattr(external_accounts, '_service', gone)
    assert sign_in('anna@example.org', 'anna in 4cat')[1] == 503
    assert sign_in('ada', ADMIN_PASSWORD)[1] == 200
    assert recheck_external_sessions() == 0  # open sessions continue
    assert anna.get('/auth/session').json()['user']['name'] == 'anna@example.org'
