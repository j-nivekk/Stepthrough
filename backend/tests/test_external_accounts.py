"""Signing in with the accounts of another system, such as 4CAT (app/external_accounts.py), against a stand-in for its
view. tests/test_external_accounts_postgres.py does the same against a real PostgreSQL, where one is running."""

from __future__ import annotations

import logging
import subprocess
import sys
import threading
import time
from collections.abc import Sequence
from datetime import date, timedelta
from pathlib import Path

import bcrypt
import pytest
from fastapi.testclient import TestClient

from app import account_routes, accounts, external_accounts, main, server_settings, user_admin
from app.accounts import LoginLimiter
from app.account_routes import recheck_external_sessions
from app.external_accounts import ExternalAccounts, ExternalAccountsUnavailable, ExternalConfig, config_from_env
from app.repository import find_user_by_name, get_password_hash, list_users
from app.user_admin import AccountError, create_account
from app import users as users_cli

ADMIN_PASSWORD = 'correct horse battery'
LOCAL_PASSWORD = 'a long enough password'
WEBSITE = 'https://4cat.example.org'


def bcrypt_hash(password: str) -> str:
    """A hash as 4CAT makes them, but cheap: cost 4 instead of 12."""
    return bcrypt.hashpw(password.encode()[:72], bcrypt.gensalt(4)).decode()


class FakeView:
    """Stands in for the view: names and their hashes, matched ignoring case as PostgreSQL's lower() does. ``down``
    makes it fail as an unreachable database does; ``asked`` keeps every list of names it was asked for."""

    def __init__(self, users: dict[str, str | None]) -> None:
        self.users = dict(users)
        self.down = False
        self.asked: list[list[str]] = []
        self.gate: threading.Event | None = None

    def rows(self, names: Sequence[str]) -> dict[str, list[tuple[str, str | None]]]:
        self.asked.append(list(names))
        if self.gate is not None:
            self.gate.wait(5)
        if self.down:
            raise ExternalAccountsUnavailable('OperationalError: connection refused')
        return {name: [(known, hashed) for known, hashed in self.users.items() if known.lower() == name.lower()] for name in names}

    def count(self) -> int:
        if self.down:
            raise ExternalAccountsUnavailable('OperationalError: connection refused')
        return len(self.users)


@pytest.fixture()
def passwords(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    """A shared server: people log in with a password."""
    monkeypatch.setattr(main.app.state, 'auth_mode', 'password')
    monkeypatch.setattr(accounts, 'PASSWORD_ITERATIONS', 1_000)
    monkeypatch.setattr(account_routes, 'login_limiter', LoginLimiter())
    return client


@pytest.fixture()
def view(passwords: TestClient, monkeypatch: pytest.MonkeyPatch) -> FakeView:
    """External accounts switched on, with 4CAT's name, against a stand-in view of three people."""
    fake = FakeView(
        {
            'Anna@Example.org': bcrypt_hash('anna in 4cat'),
            'bob@example.org': bcrypt_hash('bob in 4cat'),
            'anonymous': '',  # 4CAT's built-in users have an empty password
        }
    )
    service = ExternalAccounts(ExternalConfig(database='postgresql://unused', label='4CAT', website=WEBSITE), fake)
    service._cost = 4  # the made-up hash as cheap as the others
    monkeypatch.setattr(external_accounts, '_service', service)
    configured = server_settings._configured_analyses
    server_settings.load(configured)
    yield fake
    external_accounts.configure(None)
    server_settings.load(configured)


def browser() -> TestClient:
    return TestClient(main.app)


def make_admin() -> None:
    create_account('ada', tags=['admin'], password=ADMIN_PASSWORD)


def admin_browser() -> TestClient:
    make_admin()
    admin = browser()
    assert admin.post('/auth/login', json={'name': 'ada', 'password': ADMIN_PASSWORD}).status_code == 200
    return admin


def sign_in(client: TestClient, name: str, password: str):
    return client.post('/auth/login', json={'name': name, 'password': password})


def set_settings(admin: TestClient, **changes) -> dict:
    response = admin.patch('/admin/server-settings', json=changes)
    assert response.status_code == 200, response.text
    return response.json()


# ── off ──────────────────────────────────────────────────────────────────────────────────────────────────────


def test_off_by_default_the_server_answers_as_before(passwords: TestClient) -> None:
    assert external_accounts.service() is None
    assert passwords.get('/auth/session').json() == {'mode': 'password', 'user': None, 'setup_needed': True}
    admin = admin_browser()
    me = admin.get('/auth/session').json()
    assert 'external_accounts' not in me and 'password_source' not in me['user']
    assert all('password_source' not in row for row in admin.get('/admin/users').json())
    settings = admin.get('/admin/server-settings').json()
    assert not [key for key in settings if key.startswith('external')]
    assert admin.patch('/admin/server-settings', json={'external_accounts_create': True}).status_code == 422
    assert admin.get('/admin/external-accounts').status_code == 404
    # an account cannot be made external, nor switched to it
    assert admin.post('/admin/users', json={'name': 'eve', 'password_source': 'external'}).status_code == 422
    bob = admin.post('/admin/users', json={'name': 'bob'}).json()['user']
    assert admin.patch(f'/admin/users/{bob["id"]}', json={'password_source': 'external'}).status_code == 422


def test_off_neither_package_is_imported(tmp_path) -> None:
    """The PostgreSQL driver and bcrypt are not even loaded while it is off, at startup or at a login."""
    code = (
        'import sys\n'
        'from fastapi.testclient import TestClient\n'
        'import app.main as main\n'
        'with TestClient(main.app) as client:\n'
        '    client.post("/auth/login", json={"name": "nobody", "password": "x"})\n'
        'print(sorted(name for name in ("psycopg", "bcrypt") if name in sys.modules))\n'
    )
    env = {
        'PATH': '/usr/bin:/bin',
        'STEPTHROUGH_DATA_ROOT': str(tmp_path),
        'STEPTHROUGH_DEPLOYMENT': 'server',
        'STEPTHROUGH_AUTH': 'password',
    }
    result = subprocess.run([sys.executable, '-c', code], capture_output=True, text=True, env=env, cwd=Path(__file__).parents[1], timeout=120)
    assert result.returncode == 0, result.stderr
    assert result.stdout.strip().splitlines()[-1] == '[]'


def test_the_configuration_comes_from_the_environment() -> None:
    assert config_from_env({}) is None
    assert config_from_env({'STEPTHROUGH_EXTERNAL_ACCOUNTS': 'off'}) is None
    with pytest.raises(ValueError, match='STEPTHROUGH_EXTERNAL_ACCOUNTS_DATABASE'):
        config_from_env({'STEPTHROUGH_EXTERNAL_ACCOUNTS': 'on'})
    with pytest.raises(ValueError, match='Use `on` or `off`'):
        config_from_env({'STEPTHROUGH_EXTERNAL_ACCOUNTS': 'maybe'})
    dsn = 'postgresql://reader@db.example.org/fourcat?sslmode=verify-full'
    with pytest.raises(ValueError, match='VIEW'):
        config_from_env({'STEPTHROUGH_EXTERNAL_ACCOUNTS': 'on', 'STEPTHROUGH_EXTERNAL_ACCOUNTS_DATABASE': dsn, 'STEPTHROUGH_EXTERNAL_ACCOUNTS_VIEW': 'users; drop table x'})
    config = config_from_env({'STEPTHROUGH_EXTERNAL_ACCOUNTS': 'on', 'STEPTHROUGH_EXTERNAL_ACCOUNTS_DATABASE': dsn})
    assert config == ExternalConfig(database=dsn, view='stepthrough_users', label='4CAT', website=None)
    config = config_from_env(
        {
            'STEPTHROUGH_EXTERNAL_ACCOUNTS': 'on',
            'STEPTHROUGH_EXTERNAL_ACCOUNTS_DATABASE': dsn,
            'STEPTHROUGH_EXTERNAL_ACCOUNTS_VIEW': 'public.people',
            'STEPTHROUGH_EXTERNAL_ACCOUNTS_LABEL': 'Other',
            'STEPTHROUGH_EXTERNAL_ACCOUNTS_WEBSITE': 'https://other.example.org/',
        }
    )
    assert (config.view, config.label, config.website) == ('public.people', 'Other', 'https://other.example.org')


def test_the_tag_refusal_reads_well_whatever_the_system_is_called(passwords: TestClient) -> None:
    assert external_accounts.service() is None
    assert user_admin.external_tags_problem(['admin']).startswith(
        'An account whose password lives in another system cannot have the admin tag'
    )


def test_a_connection_that_may_go_unencrypted_across_the_network_is_warned_of(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    hosts = external_accounts.unencrypted_remote_hosts
    assert hosts('postgresql://reader:pw@db.example.org/fourcat', {}) == ['db.example.org']
    assert hosts('postgresql://reader@db.example.org/fourcat?sslmode=prefer', {}) == ['db.example.org']
    assert hosts('postgresql://reader@db.example.org/fourcat?sslmode=verify-full', {}) == []
    assert hosts('postgresql://reader@db.example.org/fourcat', {'PGSSLMODE': 'require'}) == []
    assert hosts('dbname=fourcat', {'PGHOST': 'db.example.org'}) == ['db.example.org']
    for local in ('postgresql://reader@localhost/fourcat', 'postgresql://reader@[::1]:5432/fourcat', 'dbname=fourcat',
                  'host=/var/run/postgresql dbname=fourcat'):
        assert hosts(local, {}) == [], local

    started: list[str] = []
    monkeypatch.setattr(external_accounts.threading, 'Thread', lambda **kwargs: type('T', (), {'start': lambda self: started.append(kwargs['name'])})())
    monkeypatch.setenv('STEPTHROUGH_EXTERNAL_ACCOUNTS', 'on')
    monkeypatch.setenv('STEPTHROUGH_EXTERNAL_ACCOUNTS_DATABASE', 'postgresql://reader:not-to-be-logged@db.example.org/fourcat')
    try:
        with caplog.at_level(logging.INFO, logger='stepthrough.accounts'):
            external_accounts.configure_from_env(for_server=False)  # the command line: no warning, no hash made
            assert caplog.text == '' and started == []
            external_accounts.configure_from_env()
        assert 'db.example.org' in caplog.text and 'sslmode=verify-full' in caplog.text
        assert 'not-to-be-logged' not in caplog.text
        assert started == ['stepthrough-external-warm']
    finally:
        external_accounts.configure(None)


# ── signing in ───────────────────────────────────────────────────────────────────────────────────────────────


def test_an_external_account_signs_in_with_the_other_systems_password(view: FakeView) -> None:
    create_account('anna@example.org', password_source='external')
    anna = browser()
    response = sign_in(anna, 'ANNA@example.org', 'anna in 4cat')
    assert response.status_code == 200, response.text
    session = anna.get('/auth/session').json()
    assert session['user']['name'] == 'anna@example.org'
    assert session['user']['password_source'] == 'external'
    assert session['external_accounts'] == {'label': '4CAT', 'website': WEBSITE, 'paused': False}
    assert get_password_hash(session['user']['id']) is None  # nothing copied
    # its password here is no password: a wrong one and an empty one are wrong
    assert sign_in(browser(), 'anna@example.org', 'anna in stepthrough').status_code == 401
    assert sign_in(browser(), 'anna@example.org', '').status_code == 401


def test_without_making_accounts_a_first_sign_in_is_turned_away(view: FakeView, caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.WARNING, logger='stepthrough.accounts'):
        response = sign_in(browser(), 'bob@example.org', 'bob in 4cat')
    assert response.status_code == 403
    assert 'no Stepthrough account yet' in response.json()['detail']
    assert find_user_by_name('bob@example.org') is None
    assert 'but no Stepthrough account' in caplog.text


def test_a_first_sign_in_makes_the_account_with_the_chosen_tags_and_date(view: FakeView) -> None:
    admin = admin_browser()
    later = (date.today() + timedelta(days=90)).isoformat()
    settings = set_settings(admin, external_accounts_create=True, external_accounts_tags=['course', 'block-2'], external_accounts_delete_after=later)
    assert settings['external_accounts_tags'] == {'value': ['block-2', 'course'], 'default': []}

    anna = browser()
    assert sign_in(anna, 'anna@EXAMPLE.org', 'anna in 4cat').status_code == 200
    row = find_user_by_name('anna@example.org')
    assert row['name'] == 'Anna@Example.org'  # as 4CAT has it
    assert row['password_source'] == 'external'
    assert row['tags'] == '["block-2", "course"]'
    assert row['delete_after'] == later
    assert 'first sign-in' in row['notes']
    listed = next(user for user in admin.get('/admin/users').json() if user['name'] == 'Anna@Example.org')
    assert listed['password_source'] == 'external' and not listed['has_password'] and listed['open_link'] is None
    # a second sign-in opens the same account
    assert sign_in(browser(), 'anna@example.org', 'anna in 4cat').json()['user']['id'] == row['id']


def test_two_first_sign_ins_at_once_share_one_account(view: FakeView, monkeypatch: pytest.MonkeyPatch) -> None:
    """The other sign-in made the account after this one looked for it: this one opens the same account, and an
    administrator adding a name at that moment is told it exists, as either would be a moment later."""
    set_settings(admin_browser(), external_accounts_create=True)
    made = create_account('anna@example.org', password_source='external')[0]
    monkeypatch.setattr(user_admin, 'find_user_by_name', lambda name: None)  # looked before it was there
    assert account_routes._first_external_sign_in('anna@example.org', 'testclient')['id'] == made['id']
    with pytest.raises(AccountError, match='already an account'):
        create_account('anna@example.org')
    assert [user['name'] for user in list_users()].count('anna@example.org') == 1


def test_a_deletion_date_gone_by_makes_no_account(view: FakeView, monkeypatch: pytest.MonkeyPatch) -> None:
    admin = admin_browser()
    set_settings(admin, external_accounts_create=True)
    # saved as a date to come, and come since
    monkeypatch.setitem(server_settings._changed, 'external_accounts_delete_after', '2020-01-01')
    assert sign_in(browser(), 'bob@example.org', 'bob in 4cat').status_code == 403
    assert find_user_by_name('bob@example.org') is None


def test_the_other_systems_password_never_opens_a_local_account(view: FakeView, caplog: pytest.LogCaptureFixture) -> None:
    create_account('bob@example.org', password=LOCAL_PASSWORD)
    with caplog.at_level(logging.WARNING, logger='stepthrough.accounts'):
        response = sign_in(browser(), 'bob@example.org', 'bob in 4cat')
    assert response.status_code == 403
    assert 'password of its own' in response.json()['detail']
    assert 'Refused a sign-in' in caplog.text
    # its own password still works, and it stays local
    assert sign_in(browser(), 'bob@example.org', LOCAL_PASSWORD).status_code == 200
    assert find_user_by_name('bob@example.org')['password_source'] == 'local'


def test_an_administrator_never_comes_from_the_other_system(view: FakeView) -> None:
    view.users['ada'] = bcrypt_hash('ada in 4cat')
    make_admin()
    assert sign_in(browser(), 'ada', 'ada in 4cat').status_code == 403
    admin = browser()
    assert sign_in(admin, 'ada', ADMIN_PASSWORD).status_code == 200
    # nor can an external account become one, or a shared or visitor account
    anna = create_account('anna@example.org', password_source='external')[0]
    for tags in (['admin'], ['shared'], ['visitor']):
        response = admin.patch(f'/admin/users/{anna["id"]}', json={'tags': tags})
        assert response.status_code == 422, tags
        assert 'keep a Stepthrough password' in response.json()['detail']
    assert admin.post('/admin/users', json={'name': 'eve', 'tags': ['admin'], 'password_source': 'external'}).status_code == 422
    assert admin.patch('/admin/server-settings', json={'external_accounts_tags': ['admin']}).status_code == 422


def test_a_name_the_view_does_not_have_still_costs_a_bcrypt_check(view: FakeView, monkeypatch: pytest.MonkeyPatch) -> None:
    service = external_accounts.service()
    checked: list[bytes] = []
    real = bcrypt.checkpw
    monkeypatch.setattr(service._bcrypt, 'checkpw', lambda password, hashed: checked.append(hashed) or real(password, hashed))
    assert sign_in(browser(), 'nobody@example.org', 'whatever').status_code == 401
    assert sign_in(browser(), 'anonymous', '').status_code == 401  # 4CAT's built-in user with no password
    assert sign_in(browser(), 'anna@example.org', 'wrong').status_code == 401
    assert len(checked) == 3
    made_up = service._made_up_hash()
    assert checked[:2] == [made_up, made_up]
    assert checked[2] != made_up


def test_an_odd_hash_in_the_view_leaves_other_sign_ins_working(view: FakeView) -> None:
    """A cost bcrypt refuses (03, 32, 99), or a wrong password against a hash of another cost, does not change the
    cost of the made-up hash: names the view does not have are still refused, as quickly as before."""
    service = external_accounts.service()
    rest = bcrypt_hash('x')[7:]
    for odd in ('03', '32', '99'):
        view.users[f'odd{odd}@example.org'] = f'$2b${odd}${rest}'
        assert sign_in(browser(), f'odd{odd}@example.org', 'anything').status_code == 401
    view.users['eve@example.org'] = bcrypt.hashpw(b'eve in 4cat', bcrypt.gensalt(5)).decode()
    assert service.check('eve@example.org', 'wrong').outcome == 'no_match'
    assert service._cost == 4
    assert sign_in(browser(), 'nobody@example.org', 'whatever').status_code == 401
    # a hash that lets someone in sets the cost, within bounds
    assert service.check('eve@example.org', 'eve in 4cat').matched
    assert service._cost == 5
    assert sign_in(browser(), 'nobody@example.org', 'whatever').status_code == 401


def test_names_that_differ_only_in_case_are_refused(view: FakeView, caplog: pytest.LogCaptureFixture) -> None:
    view.users['ANNA@example.org'] = bcrypt_hash('anna in 4cat')
    create_account('anna@example.org', password_source='external')
    with caplog.at_level(logging.WARNING, logger='stepthrough.accounts'):
        assert sign_in(browser(), 'anna@example.org', 'anna in 4cat').status_code == 401
    assert 'match' in caplog.text and 'ignoring case' in caplog.text


def test_a_long_password_counts_its_first_72_bytes(view: FakeView) -> None:
    long = 'x' * 80
    view.users['carol@example.org'] = bcrypt_hash(long)  # what older bcrypt did with it
    create_account('carol@example.org', password_source='external')
    assert sign_in(browser(), 'carol@example.org', long).status_code == 200


def test_wrong_passwords_are_limited_as_before(view: FakeView) -> None:
    create_account('anna@example.org', password_source='external')
    guesser = browser()
    for _ in range(10):
        assert sign_in(guesser, 'anna@example.org', 'guess').status_code == 401
    assert sign_in(guesser, 'anna@example.org', 'anna in 4cat').status_code == 429


def test_a_switched_off_external_account_stays_out(view: FakeView) -> None:
    admin = admin_browser()
    anna = create_account('anna@example.org', password_source='external')[0]
    assert admin.patch(f'/admin/users/{anna["id"]}', json={'is_disabled': True}).status_code == 200
    response = sign_in(browser(), 'anna@example.org', 'anna in 4cat')
    assert response.status_code == 403 and 'switched off' in response.json()['detail']


# ── outages, pauses and the cap ──────────────────────────────────────────────────────────────────────────────


def test_while_the_database_is_down_only_stepthrough_accounts_sign_in(view: FakeView) -> None:
    create_account('anna@example.org', password_source='external')
    make_admin()
    view.down = True
    response = sign_in(browser(), 'anna@example.org', 'anna in 4cat')
    assert response.status_code == 503
    assert 'does not work right now' in response.json()['detail']
    asked = len(view.asked)
    # it is not asked again at once, so nobody waits for a connection that will not come
    assert sign_in(browser(), 'bob@example.org', 'bob in 4cat').status_code == 503
    assert len(view.asked) == asked
    # an administrator's account is local, and needs nothing from it
    assert sign_in(browser(), 'ada', ADMIN_PASSWORD).status_code == 200
    status = external_accounts.service().status()
    assert status['reachable'] is False and 'connection refused' in status['problem']


def test_an_outage_counts_towards_the_limits_but_is_no_failed_sign_in(view: FakeView, monkeypatch: pytest.MonkeyPatch) -> None:
    failures: list[int] = []
    monkeypatch.setattr(account_routes.usage, 'record_login_failure', lambda: failures.append(1))
    guesser = browser()
    assert sign_in(guesser, 'nobody@example.org', 'guess').status_code == 401
    assert failures == [1]
    view.down = True
    for _ in range(9):
        assert sign_in(guesser, 'nobody@example.org', 'guess').status_code == 503
    assert sign_in(guesser, 'nobody@example.org', 'guess').status_code == 429  # the limit holds all the same
    assert failures == [1]


def test_sign_ins_wait_their_turn_and_too_long_a_queue_is_turned_away(view: FakeView, monkeypatch: pytest.MonkeyPatch) -> None:
    service = ExternalAccounts(ExternalConfig(database='postgresql://unused'), view, checks_at_once=1)
    service._cost = 4
    monkeypatch.setattr(external_accounts, 'QUEUE_SECONDS', 0.05)
    view.gate = threading.Event()
    first = threading.Thread(target=service.check, args=('anna@example.org', 'anna in 4cat'))
    first.start()
    while not view.asked:
        time.sleep(0.01)
    assert service.check('bob@example.org', 'bob in 4cat').outcome == 'busy'
    view.gate.set()
    first.join()
    assert service.check('bob@example.org', 'bob in 4cat').outcome == 'match'


def test_paused_sign_ins_ask_the_database_nothing(view: FakeView) -> None:
    admin = admin_browser()
    create_account('anna@example.org', password_source='external')
    anna = browser()
    assert sign_in(anna, 'anna@example.org', 'anna in 4cat').status_code == 200
    set_settings(admin, external_accounts_paused=True)
    assert browser().get('/auth/session').json()['external_accounts']['paused'] is True
    asked = len(view.asked)
    assert sign_in(browser(), 'anna@example.org', 'anna in 4cat').status_code == 401
    assert recheck_external_sessions() == 0
    assert len(view.asked) == asked
    assert anna.get('/auth/session').json()['user'] is not None  # open sessions continue


# ── sessions are checked again ───────────────────────────────────────────────────────────────────────────────


def test_a_changed_password_or_a_name_gone_ends_the_session(view: FakeView) -> None:
    create_account('anna@example.org', password_source='external')
    create_account('bob@example.org', password_source='external')
    anna, bob = browser(), browser()
    assert sign_in(anna, 'anna@example.org', 'anna in 4cat').status_code == 200
    assert sign_in(bob, 'bob@example.org', 'bob in 4cat').status_code == 200
    assert recheck_external_sessions() == 0  # nothing changed
    assert anna.get('/auth/session').json()['user'] is not None

    view.down = True
    view.users['Anna@Example.org'] = bcrypt_hash('anna changed it')
    assert recheck_external_sessions() == 0  # unreachable: everyone stays
    assert anna.get('/auth/session').json()['user'] is not None

    view.down = False
    del view.users['bob@example.org']
    assert recheck_external_sessions() == 2
    assert anna.get('/auth/session').json()['user'] is None
    assert bob.get('/auth/session').json()['user'] is None
    assert sign_in(anna, 'anna@example.org', 'anna changed it').status_code == 200
    assert recheck_external_sessions() == 0


def test_switching_the_feature_off_logs_external_accounts_out(view: FakeView) -> None:
    create_account('anna@example.org', password_source='external')
    anna = browser()
    assert sign_in(anna, 'anna@example.org', 'anna in 4cat').status_code == 200
    external_accounts.configure(None)
    assert anna.get('/auth/session').json()['user'] is None
    assert sign_in(browser(), 'anna@example.org', 'anna in 4cat').status_code == 401


# ── passwords and links stay with the other system ───────────────────────────────────────────────────────────


def test_an_external_account_changes_its_password_in_the_other_system(view: FakeView) -> None:
    admin = admin_browser()
    anna_row = create_account('anna@example.org', password_source='external')[0]
    anna = browser()
    sign_in(anna, 'anna@example.org', 'anna in 4cat')
    response = anna.post('/me/password', json={'current_password': 'anna in 4cat', 'new_password': 'something new and long'})
    assert response.status_code == 403
    assert response.json()['detail'] == f'You sign in with your 4CAT password, so change it in 4CAT ({WEBSITE}).'
    response = admin.post(f'/admin/users/{anna_row["id"]}/link')
    assert response.status_code == 409 and '4CAT password' in response.json()['detail']


def test_administrators_switch_an_account_between_the_two(view: FakeView) -> None:
    admin = admin_browser()
    # a local account of someone who also has a 4CAT account: an administrator switches it on purpose
    created = admin.post('/admin/users', json={'name': 'bob@example.org'}).json()
    bob_id, token = created['user']['id'], created['link']['token']
    bob = browser()
    assert bob.post('/auth/link/password', json={'token': token, 'password': LOCAL_PASSWORD}).status_code == 200
    second = admin.post(f'/admin/users/{bob_id}/link').json()['token']  # a reset link, open

    switched = admin.patch(f'/admin/users/{bob_id}', json={'password_source': 'external'})
    assert switched.status_code == 200
    assert switched.json()['password_source'] == 'external' and not switched.json()['has_password']
    assert get_password_hash(bob_id) is None
    assert bob.get('/auth/session').json()['user'] is None  # logged out
    assert browser().post('/auth/link', json={'token': second}).status_code == 404  # the link went with it
    assert sign_in(browser(), 'bob@example.org', LOCAL_PASSWORD).status_code == 401
    assert sign_in(bob, 'bob@example.org', 'bob in 4cat').status_code == 200

    # and back: logged out again, and in need of a link
    back = admin.patch(f'/admin/users/{bob_id}', json={'password_source': 'local'})
    assert back.json()['password_source'] == 'local'
    assert bob.get('/auth/session').json()['user'] is None
    assert sign_in(browser(), 'bob@example.org', 'bob in 4cat').status_code == 403  # a local name now
    assert admin.post(f'/admin/users/{bob_id}/link').json()['purpose'] == 'invite'


def test_administrators_make_an_external_account_without_a_link(view: FakeView) -> None:
    admin = admin_browser()
    response = admin.post('/admin/users', json={'name': 'anna@example.org', 'tags': ['course'], 'password_source': 'external'})
    assert response.status_code == 200, response.text
    assert response.json()['link'] is None
    assert response.json()['user']['password_source'] == 'external'
    assert sign_in(browser(), 'anna@example.org', 'anna in 4cat').status_code == 200


# ── settings and status for administrators ───────────────────────────────────────────────────────────────────


def test_settings_for_accounts_made_at_a_first_sign_in(view: FakeView) -> None:
    admin = admin_browser()
    settings = admin.get('/admin/server-settings').json()
    assert settings['external_accounts_paused'] == {'value': False, 'default': False}
    assert settings['external_accounts_delete_after'] == {'value': None, 'default': None}
    assert admin.patch('/admin/server-settings', json={'external_accounts_delete_after': '2020-01-01'}).status_code == 422
    assert admin.patch('/admin/server-settings', json={'external_accounts_delete_after': 'soon'}).status_code == 422
    assert admin.patch('/admin/server-settings', json={'external_accounts_tags': ['no spaces please']}).status_code == 422
    later = (date.today() + timedelta(days=30)).isoformat()
    assert set_settings(admin, external_accounts_delete_after=later)['external_accounts_delete_after']['value'] == later
    assert set_settings(admin, external_accounts_delete_after=None)['external_accounts_delete_after']['value'] is None


def test_administrators_see_whether_the_database_answers(view: FakeView) -> None:
    admin = admin_browser()
    status = admin.get('/admin/external-accounts').json()
    assert status['label'] == '4CAT' and status['view'] == 'stepthrough_users' and status['reachable'] is None
    checked = admin.post('/admin/external-accounts/check').json()
    assert checked['reachable'] is True and checked['names'] == 3 and checked['checked_at']
    view.down = True
    checked = admin.post('/admin/external-accounts/check').json()
    assert checked['reachable'] is False and checked['names'] is None and 'refused' in checked['problem']
    assert browser().get('/admin/external-accounts').status_code == 401


def test_the_command_line_switches_and_lists_accounts(view: FakeView, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(external_accounts, 'configure_from_env', lambda **kwargs: external_accounts.service())
    create_account('bob@example.org', password=LOCAL_PASSWORD)
    assert users_cli.main(['password', 'bob@example.org', 'external']) == 0
    assert 'now signs in with their 4CAT password' in capsys.readouterr().out
    assert users_cli.main(['link', 'bob@example.org']) == 1
    assert 'Use `password bob@example.org local` first' in capsys.readouterr().err
    assert users_cli.main(['add', 'anna@example.org', '--external']) == 0
    assert users_cli.main(['tag', 'anna@example.org', '--add', 'admin']) == 1
    capsys.readouterr()
    assert users_cli.main(['list']) == 0
    listed = capsys.readouterr().out
    assert 'anna@example.org' in listed and '4CAT password' in listed
    assert users_cli.main(['password', 'bob@example.org', 'local']) == 0
    assert '#link=' in capsys.readouterr().out
    assert all(row['password_source'] in ('local', 'external') for row in list_users())
