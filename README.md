# SpendFlow
Purchase approvals you run from Claude. No AI code or AI keys in the app.

## Run
`npm install && npm test && npm start`, then open http://localhost:3000. Without DATABASE_URL it uses a temporary in-memory Postgres.

## Deploy
1. Supabase: create a project, press Connect, copy the **Session pooler** string (with your DB password).
2. Push this folder to GitHub. In Render: New > Web Service, build `npm install`, start `npm start`.
3. Set NODE_ENV=production, DATABASE_URL, APP_SECRET, DEMO_PASSWORD, PUBLIC_URL. Tables are created on first start.
A free Render service sleeps when idle, so open the app before demoing.

## Test logins
employee@, manager@, finance@spendflow.demo. Password: your DEMO_PASSWORD (local: demo1234).

## Connect Claude
Sign in as employee > Connect Claude > copy the URL. In Claude: Customize > Connectors > Add custom connector > paste > Add. No OAuth.
The URL is a password. Changing APP_SECRET or DEMO_PASSWORD revokes it.

## Demo (2 minutes)
1. In Claude: "Create a purchase request for five laptops with a total budget of ₹3,00,000. Assign it to IT, high priority, and submit it for approval."
2. Show it in the app and edit a field (choose submit: yes).
3. Sign in as manager and approve.
4. Ask Claude for the same again: it is flagged Over budget and the manager cannot approve it.
5. As finance, record the expense and show the dashboard.

## Pitch points
- For 10-100 person companies that approve spending in chat and spreadsheets.
- Why not just Claude: shared records, roles, enforced budgets, audit trail. Claude can draft a request but an employee's Claude cannot approve it.
- Cost: no AI bill; only hosting and database. Check current Render and Supabase prices before quoting per-customer cost.
- Price idea: ₹1,999 per company per month. First 100: founder outreach to startups and accountants.
- Goals (targets, not forecasts): year 1, 100 companies; year 3, 1,000.

## Limits of this version
Single company, shared demo password, one running instance, budgets have no monthly or yearly reset.
