# ParcelBridge Logistics: Part 1 (backend core)
*From Pickup to Doorstep.* Not yet a complete or launch-ready platform.

## Run locally (Node 22, PostgreSQL)
1. `npm install`
2. Copy `.env.example` to `.env` and set `DATABASE_URL`.
3. `npx prisma migrate dev --name init` (creates `prisma/migrations`)
4. `npm test`, then `npm run dev`

## GitHub and Render
Upload everything in this folder, including `prisma/migrations` and `package-lock.json`. Never upload `.env` or `node_modules`.
In Render choose New > Blueprint, select the repository and enter your Paystack test secret key.

## Price precedence
Route rate, then drop-off rate (office orders), then destination rate. Collection orders also need a pickup rate.
Change prices by ending the old rate and adding a new one, so history is kept.

## Remaining parts
2. Registration, login, roles, CSRF, first-admin script, labelled sample data
3. Identity verification, private file storage, booking, payment start, receipts, tracking
4. React website and customer dashboard, light and dark modes
5. Admin portal, notifications, reports, refunds, full tests and deployment guide
