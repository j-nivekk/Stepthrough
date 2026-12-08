Stepthrough can let people sign in with the name and password they use for 4CAT, so that a server running both does
not need two sets of passwords. 4CAT keeps the passwords. Stepthrough reads one view in 4CAT's PostgreSQL database,
through a role that may read nothing else, and checks the password itself. It is off unless switched on, and works
the same for any system that keeps its users in PostgreSQL with bcrypt hashes; 4CAT is the example on this page.

## What Stepthrough needs

One view (or table) in 4CAT's database, readable by a role of Stepthrough's own, with two columns:

- `name` (text): the name people sign in with.
- `password` (text): its bcrypt hash, such as `$2b$12$…`.

Rows without a usable bcrypt hash are ignored. Names are compared ignoring case, so a name that matches two rows
that way cannot sign in.

**The view is the only gate.** Stepthrough lets in whoever the view lists, with the password it lists, and asks
nothing else. Whoever runs 4CAT decides who that is in the view's own definition: leave out switched-off or expired
users there. Someone dropped from the view cannot sign in from then on, and their Stepthrough sessions end within
about ten minutes.

The rest of this page has two parts: what the person who runs 4CAT's database sets up, and what the person who runs
Stepthrough sets up. The two may be the same person.

## How it works

- **Everyone still has a Stepthrough account.** Projects, tags, deletion dates, usage and switching off all work as
  for any account. Only the password check moves: an account is marked as signing in with a Stepthrough password
  (as today) or with a 4CAT password. No password or hash is copied into Stepthrough.
- **At a sign-in** with a 4CAT account, Stepthrough asks the view for that one name, checks the password against the
  hash it gets back, and forgets the hash. As names are compared ignoring case, `Anna@Example.org` in 4CAT is
  `anna@example.org` in Stepthrough.
- **A 4CAT password never opens an account with a Stepthrough password of its own.** If both have the same name, the
  sign-in is refused and logged; an administrator can switch that account to 4CAT on purpose. Administrators, shared
  and visitor accounts always keep a Stepthrough password, so 4CAT never makes anyone an administrator here, and
  administrators can sign in while 4CAT's database is down.
- **About every ten minutes,** the people signed in with a 4CAT password are looked up again. Someone the view no
  longer lists, or whose password changed, is logged out.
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
access to `users` itself. An example for 4CAT's `users` table, to adapt:

```sql
CREATE VIEW stepthrough_users WITH (security_barrier) AS
  SELECT name, password
  FROM users
  WHERE NOT is_deactivated
    AND password LIKE '$2%';
```

Here the `WHERE` lets in everyone who can sign in to 4CAT, leaving out switched-off users, people invited who never
set a password, and 4CAT's own `anonymous` and `autologin` users. Add whatever else should keep someone out, such as
an expiry, or let in only some, for example only users with a tag in 4CAT:

```sql
    AND tags ? 'stepthrough'
```

`security_barrier` makes PostgreSQL apply the view's own `WHERE` before anything a reader adds, so a reader cannot
use a function of their own to see rows the view leaves out.

### The role

```sql
CREATE ROLE stepthrough_reader LOGIN PASSWORD 'a long random password' CONNECTION LIMIT 10;
ALTER ROLE stepthrough_reader SET default_transaction_read_only = on;

GRANT CONNECT ON DATABASE fourcat TO stepthrough_reader;
GRANT USAGE ON SCHEMA public TO stepthrough_reader;
GRANT SELECT ON stepthrough_users TO stepthrough_reader;
```

The role may connect, look in the schema and read the view; nothing else. Its transactions are read-only by default.
Stepthrough opens a short connection of its own for each sign-in (up to four at once), for the ten-minute check and
for **check now**, so ten leaves room to spare. If the limit is reached anyway, Stepthrough takes it for an outage
and pauses 4CAT sign-ins for 30 seconds. Make the password long and random, for example with
`openssl rand -base64 24`, and with `password_encryption` at `scram-sha-256` (the default since PostgreSQL 14) before
you set it.

On PostgreSQL 14 or older, every role may also create objects in the `public` schema, and the read-only default is
one the role can switch off itself. There, consider `REVOKE CREATE ON SCHEMA public FROM PUBLIC;`, after checking
that 4CAT's own role does not rely on it (the schema's owner keeps the right).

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
host     all       stepthrough_reader  all              reject
```

The first lets the role in from that one address, only over an encrypted connection (`hostssl`) and with its
password. The second turns it away from anywhere else; `all` covers IPv6 addresses too. Then reload:
`SELECT pg_reload_conf();`. PostgreSQL must also listen on an address Stepthrough can reach (`listen_addresses` in
`postgresql.conf`), have `ssl = on` with a certificate, and a firewall should open port 5432 to Stepthrough's
address only.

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
  a network you trust. Never leave it out across a network: at start-up, Stepthrough warns in its log when the
  database is on another machine and the string does not ask for `require`, `verify-ca` or `verify-full`.
- The password may also come from `PGPASSWORD` or a password file (`PGPASSFILE`) instead of the string. Either way,
  keep `.env` readable only by you (`chmod 600 .env`). A password with special characters must be percent-encoded
  in the string (`@` as `%40`, for example). With Docker, a password file must belong to uid 10001 (the user
  Stepthrough runs as in the container) and have mode 0600, or libpq ignores it.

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
  `visitor` cannot be among them. Once the deletion date has come, no more accounts are made, and the column says so
  until the date is changed.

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
- These attempts still count towards the login limits, though not as failed sign-ins in the usage report. After an
  outage, a room of people behind one address may have reached the limit for that address; it clears after 15
  minutes, or at once when Stepthrough restarts.
- People already signed in stay signed in; the ten-minute check waits until the database answers again.
- All administrators keep a Stepthrough password, so they can always sign in.
- The log says `Could not reach the 4CAT database to check passwords:` with the reason (the password in the
  connection string is never logged), and **check now** in the admin panel shows the same.

Checking a bcrypt password costs about a quarter of a second of processor time, so Stepthrough checks only a few at
once. When many people sign in at the same moment, some may be asked to try again a moment later.

## A function instead of a view

A function that checks the password inside PostgreSQL would keep the hashes in 4CAT's database, answering only with
the name. Stepthrough does not support this. Should anyone try it: pgcrypto's `crypt()` does not take the `$2b$`
hashes 4CAT makes, but reads them correctly when given as `$2a$`.
