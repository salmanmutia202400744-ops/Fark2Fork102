
# Farm2Fork Backend

Farm2Fork REST API built using:

- Node.js
- Express.js
- Supabase PostgreSQL
- pg
- JWT
- bcryptjs
- Zod

## Installation

```bash
npm install
```

## Environment

Create a `.env` file and configure:

- DATABASE_URL
- JWT_SECRET
- JWT_REFRESH_SECRET
- PORT
- NODE_ENV
- ALLOWED_ORIGINS

## Development

```bash
npm run dev
```

## Production

```bash
npm start
```

## Database Test

```bash
npm run test:db
```

## API Base URL

`/api/v1`

## Authentication

- POST `/api/v1/auth/register`
- POST `/api/v1/auth/login`
- POST `/api/v1/auth/refresh`
- POST `/api/v1/auth/logout`
- GET `/api/v1/auth/me`

## Health

- GET `/api/v1/health`

## Seller approvals

Create the first administrator from an interactive terminal in this backend folder. The command uses the configured `DATABASE_URL` and prompts for the password without echoing it.

```cmd
npm.cmd run admin:create -- administrator@example.com
```

Choose a private password of at least 12 characters for the deployed app. The command preserves an existing account if its email is already registered. After deploying the backend and rebuilding the frontend, open `/admin/login` on the frontend, sign in and approve the seller under **Seller approvals**.

The approval routes use the existing users and seller profiles tables. The backend payment return page also offers **Continue shopping**. For the automatic return to the hosted frontend, configure `MAYA_FRONTEND_RETURN_ORIGIN`. The fallback page’s shopping link prefers an HTTPS frontend from `ALLOWED_ORIGINS`, then a permitted local origin.
