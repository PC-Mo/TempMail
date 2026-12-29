# TempMail

A lightweight, self-hosted temporary email service built with Go and a small static frontend. No database required — mail is kept in memory and expires automatically, by design for ephemeral use.

## Features

- **No-registration mailboxes** — A disposable address is created automatically on page load.
- **Real-time delivery** — WebSocket push for new mail; automatic reconnect and queued mailbox changes when the connection drops.
- **Custom addresses** — Choose a custom prefix (subject to `FORBIDDEN_PREFIXES`).
- **Auto-expiration** — Configurable retention with countdown and cleanup.
- **Lightweight frontend** — Plain HTML/CSS/JS (no bundler, no external assets or CDNs); light/dark theme; responsive desktop/mobile layout.
- **Configurable frontend** — Email domain, auth/login/logout URLs and API/WebSocket endpoints are runtime configuration (`public/js/config.js`), not hard-coded.
- **Admin dashboard** — `/admin` for retention/max-mails/forbidden-prefixes (and admin credentials in password mode).
- **Dual auth modes** — Run without login (standalone, `/admin` uses username/password), or protect the whole site with an OIDC provider such as Authelia.
- **Portable image** — Multi-stage Docker build produces a small Alpine image with the Go server and static frontend baked in; built for `linux/amd64` and `linux/arm64` by GitHub Actions.
- **In-memory store** — Zero external dependencies; restarting/recreating the container clears all mailboxes (ephemeral by design).

## Architecture and repository layout

The same Go binary serves both the backend API/WebSocket/SMTP and the static frontend files.

```
.
├── main.go                      # HTTP server, SMTP server, route + auth middleware wiring
├── internal/
│   ├── auth/                    # OIDC (authorization code + PKCE) and session middleware
│   ├── config/                  # env / config.json loader, admin-mutable settings
│   ├── handler/                 # REST API, WebSocket, admin API, static file handler
│   ├── mailbox/                 # mailbox hub (WebSocket fan-out)
│   ├── mailstore/               # in-memory mail store + expiry cleanup
│   └── smtp/                    # SMTP receiver
├── public/                      # frontend (baked into the image at /app/public)
│   ├── index.html               # mailbox UI
│   ├── admin.html               # admin UI
│   ├── static/app.js            # frontend logic (API/WS, mailbox, themes)
│   └── js/config.js             # public-safe runtime config (overridable at deploy time)
├── config.json                  # default config template (placeholders only)
├── .env.example                 # backend environment variable template
├── Dockerfile                   # Go build + Alpine runtime, copies public/ and config.json
├── docker-compose.yml
└── .github/workflows/publish-docker.yml  # multi-arch image build & push
```

- **Backend** reads settings from `config.json` and environment variables (env wins). See [Backend configuration](#backend-configuration).
- **Frontend** is static; it loads `public/js/config.js` as `window.serverConfig` and derives every domain/auth/API/WS URL from it. It calls the Go API on the same origin by default.
- The Docker image copies `public/` to `/app/public` and `config.json` to `/app/config.json`. In production you normally mount your own `/app/config.json` (or rely on env only) and mount a deployment-specific `/app/public/js/config.js` when the site domain differs from the email domain.

## Quick start

```bash
# 1. Copy and edit the backend environment file
cp .env.example .env
vi .env

# 2. Build locally and start (or use the published image via docker compose up -d)
docker compose up -d --build
```

Point your DNS MX record at the server (see [DNS setup](#dns-setup)), then open `http://localhost:8080` (default compose binding) locally or your public URL.

## Configuration

### Backend configuration

All variables can be set in `.env` (recommended) or `config.json`. **Environment variables always take precedence over `config.json`.**

#### Core

| Variable | Default | Description |
|----------|---------|-------------|
| `BASE_URL` | — | Public URL of the web UI, e.g. `https://mail.example.com`. Used for OIDC redirect/logout and as the default email domain when the frontend has no `mailDomain` override. |
| `PORT` | `80` | HTTP listen port |
| `SMTP_PORT` | `25` | SMTP listen port |
| `SMTP_HOST` | `0.0.0.0` | SMTP bind address |
| `MAX_MAILS` | `50` | Max emails kept per mailbox |
| `MAIL_EXPIRE_MINUTES` | `10` | Mailbox retention in minutes (keep in sync with frontend `mailExpireMinutes`) |
| `FORBIDDEN_PREFIXES` | `admin,root,support` | Blocked address prefixes (comma-separated or JSON array) |
| `SESSION_SECRET` | — | Session cookie encryption key (**required** in production; generate with `openssl rand -hex 32`) |

#### Auth mode A: password (standalone)

Used when `OIDC_ISSUER_URL` is not set. The mailbox page is public (no site login); `/admin` is protected by the local admin credentials below.

| Variable | Default | Description |
|----------|---------|-------------|
| `ADMIN_USER` | `admin` | Admin username |
| `ADMIN_PASSWORD` | `password` | Admin password (**must be changed**) |

#### Auth mode B: OIDC

Set `OIDC_ISSUER_URL` + `OIDC_CLIENT_ID` + `OIDC_CLIENT_SECRET` to enable OIDC. When enabled, all site access goes through the provider and `/admin` requires a user in `ADMIN_GROUP`.

| Variable | Default | Description |
|----------|---------|-------------|
| `OIDC_ISSUER_URL` | — | Issuer base URL, e.g. `https://auth.example.com` (trailing slash optional) |
| `OIDC_CLIENT_ID` | — | Client ID registered with your provider |
| `OIDC_CLIENT_SECRET` | — | Client secret |
| `OIDC_REDIRECT_URI` | — | Must match the provider's redirect URI, e.g. `https://mail.example.com/auth/callback` |
| `OIDC_AUTHORIZATION_PATH` | `/api/oidc/authorization` | Authorization endpoint: path relative to `OIDC_ISSUER_URL`, or an absolute URL |
| `OIDC_TOKEN_PATH` | `/api/oidc/token` | Token endpoint: path relative to `OIDC_ISSUER_URL`, or an absolute URL |
| `OIDC_USERINFO_PATH` | `/api/oidc/userinfo` | Userinfo endpoint: path relative to `OIDC_ISSUER_URL`, or an absolute URL |
| `OIDC_END_SESSION_URL` | _(empty)_ | Optional RP-initiated logout endpoint; when set, logout redirects there with `post_logout_redirect_uri` + `client_id` |
| `OIDC_POST_LOGOUT_URI` | `BASE_URL` or `/` | Where to redirect after logout when no `OIDC_END_SESSION_URL` is configured |
| `USER_GROUP` | _(empty)_ | Group required for the mailbox UI; empty = any authenticated user |
| `ADMIN_GROUP` | _(empty)_ | Group required for `/admin`; empty = nobody can access admin in OIDC mode |

### Frontend configuration (`public/js/config.js`)

The frontend is configured by `public/js/config.js` (`window.serverConfig`). It contains only public values — never put secrets here. Each value can be overridden by editing the file or, better, mounting a deployment-specific copy to `/app/public/js/config.js`.

| Key | Default | Description |
|-----|---------|-------------|
| `mailDomain` | `""` | Email domain shown in generated addresses, e.g. `"mail.example.com"`. Empty = use the current page hostname. (Legacy `domain` key is still accepted as a fallback.) |
| `mailExpireMinutes` | `0` | Mailbox retention shown by the countdown. `0` = fallback `60`; keep in sync with backend `MAIL_EXPIRE_MINUTES`. |
| `baseUrl` | `""` | Base URL for API/auth/WebSocket when they live on another origin, e.g. `"https://mail.example.com"`. Empty = same origin as the page. |
| `loginUrl` | `""` | Full login URL. Empty = `baseUrl` + `loginPath`. |
| `logoutUrl` | `""` | Full logout URL. Empty = `baseUrl` + `logoutPath`. |
| `wsUrl` | `""` | Full WebSocket URL (`ws://`/`wss://` or path). Empty = derived from `baseUrl` (or page origin) + `wsPath`. |
| `loginPath` | `/auth/login` | Login path (relative to origin/`baseUrl`) |
| `logoutPath` | `/auth/logout` | Logout path (relative to origin/`baseUrl`) |
| `apiPath` | `/api` | API prefix (path or absolute URL) |
| `wsPath` | `/ws` | WebSocket path (relative to origin/`baseUrl`) |

Example `public/js/config.js` for a standard same-origin deployment where the page and email domain are the same:

```js
var serverConfig = window.serverConfig = {
  mailDomain: "mail.example.com",
  mailExpireMinutes: 10,
  baseUrl: "",
  loginUrl: "",
  logoutUrl: "",
  wsUrl: "",
  loginPath: "/auth/login",
  logoutPath: "/auth/logout",
  apiPath: "/api",
  wsPath: "/ws"
};
```

#### Split web domain and email domain

If users open the site at `https://webmail.example.com` but generated addresses should be `@mail.example.com`:

```js
var serverConfig = window.serverConfig = {
  mailDomain: "mail.example.com",
  mailExpireMinutes: 10
};
```

Add `webmail.example.com` as a subject/SAN on your TLS certificate and point your reverse proxy at the container; `BASE_URL` in `.env` should be `https://webmail.example.com` (used for OIDC redirect and post-logout).

#### Custom auth paths / external auth host

If the login/logout endpoints are served from another origin or under different paths:

```js
var serverConfig = window.serverConfig = {
  mailDomain: "mail.example.com",
  baseUrl: "https://mail.example.com",       // API + defaults
  loginUrl: "https://auth.example.com/login", // optional explicit URLs
  logoutUrl: "https://auth.example.com/logout"
};
```

The backend's own `/auth/login`, `/auth/callback`, `/auth/logout` routes stay at the server root by default; `loginPath`/`logoutPath` tell the frontend where to send browsers. When using OIDC, `OIDC_ISSUER_URL`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `OIDC_REDIRECT_URI` (and optional endpoint paths) configure the provider side.

#### Overriding frontend config without rebuilding

```yaml
# docker-compose.yml (excerpt)
services:
  tempmail:
    image: <your-dockerhub-user>/tempmail:latest
    volumes:
      - ./config.json:/app/config.json
      - ./deploy-config.js:/app/public/js/config.js:ro
```

`./deploy-config.js` is the same shape as `public/js/config.js` but carries your deployment values (domain, auth URLs). It stays out of git.

## Authentication

### Password mode (no OIDC)

Leave all `OIDC_*` variables empty. The mailbox UI is open (no login); `/admin` shows a username/password form and uses `ADMIN_USER` / `ADMIN_PASSWORD` (sessions signed with `SESSION_SECRET`). The admin page exposes only retention/max-mails/forbidden-prefixes and admin credentials.

### OIDC mode

Set `OIDC_ISSUER_URL`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `OIDC_REDIRECT_URI` (and optionally `USER_GROUP` / `ADMIN_GROUP`). Flow: authorization code + PKCE (S256) + state cookie; userinfo populates the session; logout clears the local session and optionally redirects to `OIDC_END_SESSION_URL`.

Example client registration for Authelia:

```yaml
# authelia configuration.yml — identity_providers.oidc.clients
- client_id: tempmail
  client_name: TempMail
  client_secret: '$pbkdf2-sha512$...'   # generate with authelia crypto hash generate
  authorization_policy: one_factor
  consent_mode: implicit
  redirect_uris:
    - https://mail.example.com/auth/callback
  scopes:
    - openid
    - profile
    - groups
```

Example `.env` (OIDC mode):

```env
BASE_URL=https://mail.example.com
SESSION_SECRET=<openssl rand -hex 32>

OIDC_ISSUER_URL=https://auth.example.com
OIDC_CLIENT_ID=tempmail
OIDC_CLIENT_SECRET=your_client_secret
OIDC_REDIRECT_URI=https://mail.example.com/auth/callback

USER_GROUP=users
ADMIN_GROUP=admins
```

#### Authentication compatibility boundary

- The implementation uses the authorization-code flow with PKCE and reads the user identity from the userinfo endpoint (`preferred_username`, falling back to `sub`) and the `groups` claim (array of strings or a single string).
- It does **not** use OIDC discovery (`.well-known/openid-configuration`). Endpoints default to Authelia's `/api/oidc/authorization`, `/api/oidc/token`, `/api/oidc/userinfo` under `OIDC_ISSUER_URL`; override `OIDC_AUTHORIZATION_PATH`, `OIDC_TOKEN_PATH`, `OIDC_USERINFO_PATH` (relative path or absolute URL) for providers with standard `/authorize`, `/token`, `/userinfo` paths.
- The client requests `scope=openid profile groups`. If your provider does not allow/return `groups`, leave `USER_GROUP` empty and **do not use `ADMIN_GROUP`** (admin access would be denied), or configure the provider to emit a groups claim.
- Replacing Authelia with another OIDC provider: set the issuer/client/secret/redirect and, if its endpoint layout differs, the three path overrides; ensure the userinfo response includes an identity field and (optionally) `groups`.
- Plain OAuth2 / social login providers without an OIDC userinfo endpoint are not supported out of the box; they require code changes in `internal/auth`.
- Removing OIDC: unset/remove all `OIDC_*` variables; the site falls back to password mode (above). Existing sessions expire with their cookie lifetime or via `/auth/logout`.

## Deployment

### Image build (GitHub Actions)

`.github/workflows/publish-docker.yml` runs on pushes to `main`, on pull requests, and manually (`workflow_dispatch`):

1. Builds a multi-platform image (`linux/amd64`, `linux/arm64`) with Docker Buildx from `Dockerfile`.
2. Logs in to Docker Hub with repository secrets `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN` (configure them under **Settings → Secrets and variables → Actions**; they are never stored in the repo).
3. On non-PR events, pushes `<your-dockerhub-user>/tempmail:latest` and a timestamp tag. Pull requests build without pushing.

The workflow declares `permissions: contents: read` (least privilege; only the checkout needs the repository token). The frontend is part of the image — `/app/public` is baked by `Dockerfile`, so a push to `main` that changes `public/` automatically produces a new image.

### Deploy on a server (pull image)

```bash
# On the host, in the compose directory:
docker compose pull
docker compose up -d --force-recreate
```

Or without compose:

```bash
docker pull <your-dockerhub-user>/tempmail:latest
docker rm -f tempmail
docker run -d --name tempmail --restart unless-stopped \
  -p 25:25 -p 127.0.0.1:8080:80 \
  -v "$PWD/config.json:/app/config.json" \
  --env-file .env \
  <your-dockerhub-user>/tempmail:latest
```

Notes:

- **Rebuilding/recreating the container clears all in-memory mailboxes** (and the admin-created runtime config is written back to `/app/config.json`, so mount a writable `config.json` if you use the admin UI). Do not recreate while users are waiting for verification mail.
- The image contains the frontend at `/app/public` and a default placeholder `/app/config.json`; production usually mounts its own `config.json` and `.env`. To use a different email domain or auth URLs without rebuilding, mount a deployment `config.js` over `/app/public/js/config.js` (see above).
- **Zero-restart frontend update:** after `docker pull`, you can copy the new static files from the new image into the running container (skipping a read-only mounted `config.js`) and keep in-memory mailboxes:

  ```bash
  docker pull <your-dockerhub-user>/tempmail:latest
  docker create --name tempmail-new <your-dockerhub-user>/tempmail:latest
  docker cp tempmail-new:/app/public/. /tmp/tempmail-public/
  docker cp /tmp/tempmail-public/index.html  tempmail:/app/public/index.html
  docker cp /tmp/tempmail-public/admin.html  tempmail:/app/public/admin.html
  docker cp /tmp/tempmail-public/static      tempmail:/app/public/static
  # If /app/public/js/config.js is bind-mounted read-only, leave it alone.
  docker rm tempmail-new
  ```

  This is a stop-gap for changes that only touch static files; recreate the container at a quiet time to pick up a new backend binary, `Dockerfile` changes, or a new mounted `config.js`.

## Development

The frontend has no build step: edit files under `public/` and reload. For local work:

```bash
docker compose up -d --build     # builds the Go server and serves public/ from the image
```

- Point the browser at `http://localhost:8080` (default compose port binding) and adjust `public/js/config.js` (`mailDomain`, `baseUrl`, etc.) for your setup.
- Backend changes require rebuilding the Go binary/image (`docker compose up -d --build` or run `go run .` with Go 1.22).
- Frontend API base (`apiPath`), WebSocket endpoint (`wsPath`/`wsUrl`), login/logout URLs (`loginUrl`/`logoutUrl`/paths), email domain (`mailDomain`) and expiry display (`mailExpireMinutes`) are all read from `public/js/config.js`; no URLs or domains are hard-coded in `static/app.js` or the HTML pages.
- Bump the `?v=` query strings on `js/config.js` / `static/app.js` references when changing those files so proxies/browsers do not keep cached copies (`Cache-Control: immutable` is set for static assets).

## DNS setup

To receive emails, add MX and A records:

```text
mail.example.com.  IN  A   203.0.113.1
mail.example.com.  IN  MX  10  mail.example.com.
```

> Cloud providers typically block inbound port 25 by default; you may need to request unblocking. If the web UI runs on a different hostname (e.g. `webmail.example.com`), point that name at the same server and set `mailDomain` in `public/js/config.js`.

## Admin dashboard

Navigate to `/admin` (not linked from the UI).

- **Password mode**: login form; enter `ADMIN_USER` / `ADMIN_PASSWORD`.
- **OIDC mode**: access requires a user in `ADMIN_GROUP`; credentials tab is hidden.

Settings available in admin:
- Email retention duration (`MAIL_EXPIRE_MINUTES` runtime value; keep frontend `mailExpireMinutes` aligned)
- Max emails per mailbox
- Blocked email prefixes
- Admin credentials (password mode only)

## API reference

### REST

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/config` | Public config: `domain` (from `BASE_URL`) and `oidc_enabled` |
| `GET` | `/api/mails/:addr` | List all mails for an address |
| `GET` | `/api/mails/:addr/:idx` | Retrieve a specific email |
| `DELETE` | `/api/mails/:addr/:idx` | Delete a specific email |
| `GET` | `/health` | Health check |

### WebSocket (`/ws`)

**Client → Server:**
```json
{ "type": "request_mailbox" }
{ "type": "set_mailbox", "id": "custom_prefix" }
```

**Server → Client:**
```json
{ "type": "mailbox", "id": "abc123" }
{ "type": "mail", "mail": { "from": "...", "subject": "...", "body": "..." } }
{ "type": "mailbox_error", "code": "forbidden_prefix" }
```

## Tech stack

| Component | Technology |
|-----------|------------|
| Backend | Go 1.22, `net/http`, `gorilla/websocket`, `gorilla/sessions` |
| SMTP | `emersion/go-smtp`, `emersion/go-message` |
| Auth | OIDC authorization code + PKCE, optional external provider, or local password admin |
| Frontend | Vanilla JS + inline CSS, native WebSocket, no build step, no external assets |
| Deployment | Docker (multi-stage: golang:1.22-alpine → alpine:3.19), GitHub Actions multi-arch image |

## Security notes

- Always set a strong `SESSION_SECRET` and change placeholder `ADMIN_PASSWORD` in production.
- Use HTTPS via a reverse proxy (Caddy, nginx) — never expose the HTTP port directly.
- Keep secrets (`.env`, real `config.json`, deployment `config.js` with private URLs if any) out of git; the repo contains only placeholders.
- In OIDC mode, set `ADMIN_GROUP` to restrict `/admin`; leave `USER_GROUP` empty only if every authenticated user should access the mailbox UI.
- WebSocket origin validation is enabled; mail is stored in memory and cleared on restart.
- Restrict inbound port 25 to trusted sources if your provider allows it.

## Copyright and license

- The footer in `index.html` / `admin.html` renders the current year automatically (`new Date().getFullYear()`), so no yearly copyright edit is needed for the UI.
- License: MIT — see [LICENSE](./LICENSE). Copyright (c) 2025 lbjlaq; keep the license text when redistributing or modifying.
