# Authentication and Role-Based Access Control

This document describes the Step 03 authentication architecture for Badminton Tournament Management Software.

## Architecture

- The React client keeps the JWT access token in memory only.
- The refresh token is stored in an HTTP-only cookie named `btm_refresh_token`.
- Access and refresh tokens are never written to `localStorage`.
- Passwords are hashed with the existing scrypt helper in `backend/src/utils/password.js`.
- Refresh tokens are stored in MongoDB only as SHA-256 hashes.
- Authentication middleware validates the Bearer access token, account status, and `tokenVersion`.
- Authorization middleware enforces roles and permissions on the API. Hiding frontend buttons is not treated as security.

## Roles and permissions

| Role | Access |
|---|---|
| `super_admin` | Full application access, including user management and Super Admin assignment |
| `tournament_admin` | Tournament operations and user management, except creating or changing a Super Admin |
| `scorekeeper` | Read and score only matches assigned through `assignedScorekeeperId` |
| `viewer` | Read-only access to permitted match information |

Permission checks live in `backend/src/constants/permissions.js` and `backend/src/services/permissionService.js`.

Tournament admins can be limited with `authorizedTournamentIds`. An empty list currently means unrestricted tournament access until tournament assignment is implemented.

## Login and refresh flow

1. `POST /api/v1/auth/login` validates email and password, rejects inactive accounts, and returns the public user plus a short-lived access token.
2. The API sets the refresh token cookie with `HttpOnly`, configurable `Secure`, and `SameSite`.
3. Authenticated requests send `Authorization: Bearer <accessToken>`.
4. When an access token expires, the client calls `POST /api/v1/auth/refresh` with credentials.
5. Refresh rotates the token: the previous hash is revoked and a new token is issued in the same family.
6. Reuse of a revoked refresh token revokes the whole family.
7. `POST /api/v1/auth/logout` revokes the current refresh token and clears the cookie.
8. `GET /api/v1/auth/me` returns the current authenticated user.

Public registration is not available.

## User management

Administrators use `/api/v1/users`:

- `POST /api/v1/users`
- `GET /api/v1/users`
- `GET /api/v1/users/:userId`
- `PATCH /api/v1/users/:userId`
- `PATCH /api/v1/users/:userId/role`
- `PATCH /api/v1/users/:userId/status`

A tournament admin cannot create a Super Admin, promote anyone to Super Admin, or change a Super Admin account.

## Environment variables

Copy `backend/.env.example` to `backend/.env` and set:

| Variable | Purpose |
|---|---|
| `JWT_ACCESS_SECRET` | Access token signing secret |
| `JWT_REFRESH_SECRET` | Refresh token hashing secret |
| `JWT_ACCESS_EXPIRES_IN` | Access token lifetime, default `15m` |
| `JWT_REFRESH_EXPIRES_IN` | Refresh token lifetime, default `7d` |
| `CLIENT_URL` / `CLIENT_ORIGIN` | Allowed frontend origin |
| `COOKIE_SECURE` | Set `true` behind HTTPS |
| `COOKIE_SAME_SITE` | Cookie SameSite policy, default `lax` |
| `REFRESH_COOKIE_NAME` | Refresh cookie name |
| `LOGIN_RATE_LIMIT_WINDOW_MS` | Login rate-limit window |
| `LOGIN_RATE_LIMIT_MAX` | Maximum login attempts per window |
| `SUPER_ADMIN_NAME` | Bootstrap Super Admin name |
| `SUPER_ADMIN_EMAIL` | Bootstrap Super Admin email |
| `SUPER_ADMIN_PASSWORD` | Bootstrap Super Admin password |

Never commit real secrets or passwords.

## Create the first Super Admin

There is no public Super Admin registration endpoint.

1. Confirm `MONGODB_URI` points to an isolated development database for this project, such as `mongodb://127.0.0.1:27017/badminton_tournament_dev`.
2. Do not run bootstrap against a remote Atlas cluster that belongs to another project, or against any production database.
3. Set `SUPER_ADMIN_NAME`, `SUPER_ADMIN_EMAIL`, and `SUPER_ADMIN_PASSWORD` in `backend/.env`. The password must be at least 8 characters.
4. From `backend/`, run:

```bash
npm run bootstrap:super-admin
```

The script hashes the password, creates the Super Admin only when none exists, and never logs the password. If a Super Admin already exists, the script exits without creating another account. If MongoDB is unreachable, bootstrap aborts without creating a user.

## Local testing

Backend tests:

```bash
cd backend
npm test
```

Authentication integration tests use an in-memory MongoDB server and do not use the configured application database.

Manual API checks after the backend is running on port `5001`:

```bash
curl -X POST http://localhost:5001/api/v1/auth/login ^
  -H "Content-Type: application/json" ^
  -d "{\"email\":\"admin@example.com\",\"password\":\"replace-me\"}"
```

The frontend login page is available at [http://localhost:5174/login](http://localhost:5174/login).
