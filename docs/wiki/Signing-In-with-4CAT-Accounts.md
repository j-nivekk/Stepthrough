Stepthrough can let people sign in with the name and password they use for 4CAT, so that a server running both does
not need two sets of passwords. 4CAT keeps the passwords. Stepthrough reads one view in 4CAT's PostgreSQL database,
through a role that may read nothing else, and checks the password itself. It is off unless switched on, and works
the same for any system that keeps its users in PostgreSQL with bcrypt hashes; 4CAT is the example on this page.

This page has two parts: what the person who runs 4CAT's database sets up, and what the person who runs Stepthrough
sets up. The two may be the same person.

## How it works

- **Everyone still has a Stepthrough account.** Projects, tags, deletion dates, usage and switching off all work as
  for any account. Only the password check moves: an account is marked as signing in with a Stepthrough password
  (as today) or with a 4CAT password. No password or hash is copied into Stepthrough.
- **At a sign-in** with a 4CAT account, Stepthrough asks the view for that one name, checks the password against the
  hash it gets back, and forgets the hash. Names are compared ignoring case, so `Anna@Example.org` in 4CAT is
  `anna@example.org` in Stepthrough.
- **A 4CAT password never opens an account with a Stepthrough password of its own.** If both have the same name, the
  sign-in is refused and logged; an administrator can switch that account to 4CAT on purpose. Administrators, shared
  and visitor accounts always keep a Stepthrough password, so 4CAT never makes anyone an administrator here, and
  administrators can sign in while 4CAT's database is down.
- **About every ten minutes,** the people signed in with a 4CAT password are looked up again. Someone who is gone from
  the view (switched off in 4CAT, say) or whose password changed is logged out.
- **4CAT's rules govern the password.** Changing it in Stepthrough, and Stepthrough's password links, are refused
  with a pointer to 4CAT. A forgotten password is reset in 4CAT.
- Wrong passwords count towards the same login limits as any other. A name the view does not have takes as long to
  refuse as a wrong password, so trying names does not tell which exist.

## For whoever runs 4CAT's database

You need a superuser, or the owner of 4CAT's `users` table, in `psql` on 4CAT's database. The names below
(`stepthrough_users`, `stepthrough_reader`, a database called `fourcat`) are examples: use your own and tell the
person who runs Stepthrough.

### The view

A view is a saved query that looks like a table. It runs with its owner's rights, so the role that reads it needs no
access to `users` itself.

```sql
CREATE VIEW stepthrough_users WITH (security_barrier) AS
  SELECT name, password
  FROM users
  WHERE NOT is_deactivated
    AND password LIKE '$2%';
```

The `WHERE` decides who can sign in to Stepthrough: here everyone who can sign in to 4CAT, leaving out switched-off
users, people invited who never set a password, and 4CAT's own `anonymous` and `autologin` users. To let in only
some, add a condition, for example only users with a tag in 4CAT:

```sql
    AND tags ? 'stepthrough'
```

`security_barrier` makes PostgreSQL apply the view's own `WHERE` before anything a reader adds, so a reader cannot
use a function of their own to see rows the view leaves out.

### The role

```sql
CREATE ROLE stepthrough_reader LOGIN PASSWORD 'a long random password' CONNECTION LIMIT 5;
ALTER ROLE stepthrough_reader SET default_transaction_read_only = on;

GRANT CONNECT ON DATABASE fourcat TO stepthrough_reader;
GRANT USAGE ON SCHEMA public TO stepthrough_reader;
GRANT SELECT ON stepthrough_users TO stepthrough_reader;
```

The role may connect, look in the schema and read the view; nothing else. Its transactions are read-only, and it
may hold at most five connections (Stepthrough opens one briefly per sign-in and per ten-minute check). Make the
password long and random, for example with `openssl rand -base64 24`, and with `password_encryption` at
`scram-sha-256` (the default since PostgreSQL 14) before you set it.

To check, connect as the role:

```sql
SELECT count(*) FROM stepthrough_users;   -- works
SELECT * FROM users;                       -- ERROR: permission denied for table users
```

### Letting Stepthrough connect

PostgreSQL only accepts connections it is told to accept, in `pg_hba.conf`. Add these two lines above the broader
ones (the first line that matches decides), with the address of Stepthrough's server:

```
# TYPE   DATABASE  USER                ADDRESS          METHOD
hostssl  fourcat   stepthrough_reader  192.0.2.10/32    scram-sha-256
host     all       stepthrough_reader  0.0.0.0/0        reject
```

The first lets the role in from that one address, only over an encrypted connection (`hostssl`) and with its
password. The second turns it away from anywhere else. Then reload: `SELECT pg_reload_conf();`. PostgreSQL must also
listen on an address Stepthrough can reach (`listen_addresses` in `postgresql.conf`), have `ssl = on` with a
certificate, and a firewall should open port 5432 to Stepthrough's address only.

Send the person who runs Stepthrough the host, the port, the database, the role's name and password (by a safe
channel), the view's name, and the certificate of the authority that signed the database's certificate (or the
certificate itself, if it signed its own).

## For whoever runs Stepthrough

### Switching it on

Stepthrough reads these settings at start-up. With Docker they go in `.env` next to `compose.yaml`; without Docker,
as `Environment=` lines in the service file.

| setting | default | meaning |
|---|---|---|
| `STEPTHROUGH_EXTERNAL_ACCOUNTS` | `off` | `on` switches it on |
| `STEPTHROUGH_EXTERNAL_ACCOUNTS_DATABASE` | none | the connection string, below |
| `STEPTHROUGH_EXTERNAL_ACCOUNTS_VIEW` | `stepthrough_users` | the view's name, optionally as `schema.view` |
| `STEPTHROUGH_EXTERNAL_ACCOUNTS_LABEL` | `4CAT` | what people call the other system, in messages |
| `STEPTHROUGH_EXTERNAL_ACCOUNTS_WEBSITE` | none | where people change their password there, such as `https://4cat.example.org` |

The connection string names the role, the server, the database and how to check who answers:

```
postgresql://stepthrough_reader:PASSWORD@db.example.org:5432/fourcat?sslmode=verify-full&sslrootcert=/run/secrets/4cat-db-ca.crt
```

- `sslmode=verify-full` encrypts the connection and checks that the certificate belongs to `db.example.org`, signed
  by the authority in `sslrootcert`. `sslmode=require` only encrypts, without checking who answers; use it only on
  a network you trust. Never leave it out across a network.
- The password may also come from `PGPASSWORD` or a password file (`PGPASSFILE`) instead of the string. Either way,
  keep `.env` readable only by you (`chmod 600 .env`). A password with special characters must be percent-encoded
  in the string (`@` as `%40`, for example).

With Docker, give the container the certificate in a `compose.override.yaml` next to `compose.yaml`:

```yaml
services:
  stepthrough:
    volumes:
      - ./4cat-db-ca.crt:/run/secrets/4cat-db-ca.crt:ro
```

The Docker image has the two packages it needs (a PostgreSQL driver and bcrypt). Without Docker, `uv sync` installs
them; `uv sync --no-group external-accounts` leaves them out, for a server that does not use this. Switched off,
Stepthrough does not load them.

After a restart, the log says `Signing in with 4CAT accounts is on, through the view stepthrough_users.`, and in the
admin panel, under **settings**, the column **4cat accounts** has **check now**, which asks the database how many names
the view lists.

### Settings in the admin panel

In the admin panel, under **settings**, the column **4cat accounts** has what administrators change while Stepthrough
runs:

- **signing in**: on, or paused. Paused, Stepthrough does not contact 4CAT's database at all: 4CAT passwords do not
  work and the login page says so, while people already signed in stay signed in.
- **at a first sign-in**: whether someone in the view who has no Stepthrough account yet gets one when they first
  sign in (**make one**), or is told to ask an administrator (**turn away**, the default).
- **their tags** and **deleted on**: the tags and deletion date of the accounts made that way. `admin`, `shared` and
  `visitor` cannot be among them. After the deletion date, no more accounts are made.

### Accounts

- **Adding someone with a 4CAT password:** under **add people**, **one person**, choose **4cat** as their password.
  There is no link to hand out: they sign in with their 4CAT name and password.
- **Switching an account:** **edit** on its row, then **password**. Switching to 4CAT removes its Stepthrough
  password and links and logs it out. Switching back logs it out too; give it a link to set a Stepthrough password.
- **From the command line:**

```bash
docker compose exec stepthrough python -m app.users add anna@example.org --external
docker compose exec stepthrough python -m app.users password anna@example.org external
docker compose exec stepthrough python -m app.users password anna@example.org local    # prints a link
```

The people list shows `4cat` next to these accounts, and `4cat password` in place of the state of a Stepthrough
password.

## When 4CAT's database cannot be reached

- Signing in with a 4CAT password fails with a message that says so; Stepthrough's own accounts can still sign in.
  Stepthrough waits 30 seconds before trying the database again, so a room full of people signing in during an
  outage is not kept waiting.
- People already signed in stay signed in; the ten-minute check waits until the database answers again.
- All administrators keep a Stepthrough password, so they can always sign in.
- The log says `Could not reach the 4CAT database to check passwords:` with the reason (the password in the
  connection string is never logged), and **check now** in the admin panel shows the same.

Checking a bcrypt password costs about a quarter of a second of processor time, so Stepthrough checks only a few at
once. When many people sign in at the same moment, some may be asked to try again a moment later.

## The function alternative

The view hands 4CAT's password hashes to Stepthrough, one name at a time, and anyone who has the role's password can
read all of them. The alternative is a function that checks the password inside PostgreSQL and answers only with
the name, so no hash ever leaves 4CAT's database. **Stepthrough does not support this yet**: it would need a small
change, so tell the person who runs Stepthrough if you prefer it.

It needs the `pgcrypto` extension, and one detail: pgcrypto's `crypt()` does not take the `$2b$` hashes 4CAT makes
(tested with PostgreSQL 17). It gives a wrong answer even for the right password. Read as `$2a$`, which only differs
for passwords longer than 255 bytes, they work. The functions, the first to check a password and the second for the
ten-minute check (a fingerprint of the hash, which shows that it changed and is no use for anything else):

```sql
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE FUNCTION stepthrough_check(asked_name text, asked_password text)
RETURNS TABLE (name text, fingerprint text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT u.name, left(encode(sha256(convert_to(u.password, 'UTF8')), 'hex'), 32)
  FROM public.users AS u
  WHERE lower(u.name) = lower(asked_name)
    AND NOT u.is_deactivated
    AND u.password LIKE '$2%'
    AND public.crypt(asked_password, '$2a$' || substr(u.password, 5)) = '$2a$' || substr(u.password, 5)
$$;

CREATE FUNCTION stepthrough_fingerprints(asked_names text[])
RETURNS TABLE (asked text, name text, fingerprint text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT q.asked, u.name, left(encode(sha256(convert_to(u.password, 'UTF8')), 'hex'), 32)
  FROM unnest(asked_names) AS q(asked)
  JOIN public.users AS u ON lower(u.name) = lower(q.asked)
  WHERE NOT u.is_deactivated
    AND u.password LIKE '$2%'
$$;

REVOKE ALL ON FUNCTION stepthrough_check(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION stepthrough_fingerprints(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION stepthrough_check(text, text) TO stepthrough_reader;
GRANT EXECUTE ON FUNCTION stepthrough_fingerprints(text[]) TO stepthrough_reader;
```

The role then needs no `SELECT` on any view. What changes:

- **No hash leaves the database**, and someone with the role's password can only try passwords one by one, as at
  4CAT's own login page.
- **The password itself goes to the database**, so the connection must be encrypted, and the database's logs must
  not keep the values in queries: if it logs statements or slow queries, set
  `ALTER ROLE stepthrough_reader SET log_parameter_max_length = 0;` as a superuser.
- **The database does the work:** each check costs 4CAT's database server about a sixth of a second of processor
  time, instead of Stepthrough's server.
