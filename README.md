# NEXUS backend (Render)

The Express API and PostgreSQL schema live in this directory. The web service also serves the static frontend from the `frontend` directory, so the browser and `/api` share one origin and session cookies do not need CORS.

## Local setup

1. Install Node.js 20+ and PostgreSQL.
2. Copy `.env.example` to `.env` and set `DATABASE_URL`.
3. Run `npm ci` and then `npm start` from this directory.
4. Open `http://localhost:3000`. The schema is applied idempotently at startup.

The frontend is served by the API process. To test it, use this server rather than a `file://` URL or a static-only server.
The former browser-only demo accounts are not migrated to PostgreSQL; create a new account through the app after starting the API.
If the database already contains `notifications` or `messages` tables without the `recipient_id` column, startup preserves the incompatible tables under the `nexus_legacy` schema and creates the NEXUS tables. Legacy tables are not deleted.

## Render deployment

The root `render.yaml` creates a web service and a persistent PostgreSQL instance. Push the repository to GitHub and create a Blueprint in Render from that repository. `DATABASE_URL` is linked from the database, and `NODE_ENV=production` enables secure session cookies.

Never commit `.env` files or credentials. Back up the PostgreSQL database before migrations or destructive account maintenance.

## API areas

- `/api/auth`: registration, login, current session, logout.
- `/api/bootstrap`, `/api/posts`, `/api/notifications`: persisted feed and activity.
- `/api/users`, `/api/profile`, `/api/chats`: user lookup, follow, profile, and direct messages.
- `/api/live`: persisted room chat, stage membership, and gifts.
- `/api/preferences`, `/api/studio`, `/api/calls`: account preferences, creator metrics, and call records.
- `/api/health`: Render health check including a PostgreSQL connectivity check.

Login is a server-side session cookie marked HttpOnly and SameSite=Lax. Passwords are hashed with bcrypt; the app never stores passwords or session tokens in localStorage. Live audio/video is not carried by this REST API; real media needs WebRTC signaling and TURN infrastructure.
