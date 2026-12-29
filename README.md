# NagrikLens + WardQuest

Round 2 prototype for INCURSION 2027 SC-4. The included ward and labels are synthetic demo data; this is not a live BBMP integration.

## Run locally

Use two terminals from this directory. Create a Python virtual environment, activate it, then install both dependency sets:

```bash
python -m venv .venv
# macOS / Linux: source .venv/bin/activate
# Windows PowerShell: .venv\Scripts\Activate.ps1
npm install
python -m pip install -r backend/requirements.txt
```

Terminal 1, API:

```bash
npm run dev:api
```

Terminal 2, web app:

```bash
npm run dev -- --host 0.0.0.0
```

The Vite server proxies `/api` to FastAPI. Once the API is running, its Swagger docs are at `http://localhost:8000/docs`.

Checks: `npm test`, `npm run test:api`, and `npm run build`.

## Prototype flow

- Compare reports-only sorting with the explainable evidence score.
- Classify an incoming draft with TF-IDF + Logistic Regression, show alternatives, and require a human-approved category before adding it.
- Review duplicate complaint groups and mark a cluster consolidated.
- Find report-location hotspots with DBSCAN on the scenario's spatial cells.
- Create a WardQuest inspection, start it, then record confirmed / not found / revisit.
- Mission types: Blind Spot Inspection, Duplicate Detective and Sanitation Scout. Rewards: 10 points for any verified visit, +8 for a low-access neighbourhood, +5 for a separately documented resolution; report submission earns zero.
- Field outcomes update the location's field signal and persist in local SQLite.
- FastAPI computes the priority score, duplicate groups, DBSCAN spatial clusters and evaluation metrics. `GET /api/analysis?top_k=5` returns the analysis bundle.
- The evaluation bench compares Recall@K, Precision@K, reporting-access recall gap and duplicate F1 against synthetic ground truth.

Priority formula:

```text
0.65 * independent need evidence
+ 0.20 * reported severity / issue-category variety
+ 0.15 * reporting-gap context
```

Low report volume is context only; it never establishes that an issue exists.

## Organizer scenario import

The complaint classifier is trained on a small synthetic phrase set and is not validated on real municipal submissions. Its score is uncalibrated and only a suggestion; the UI requires a human category approval. DBSCAN uses schematic grid units until organizer coordinates are supplied.

The organizer source file format has not been provided yet. Do not guess its columns. Download `public/organizer_import_template.json`, map the organizer file to that canonical shape, then import it from the Evaluation Bench or use `POST /api/scenario/import`. Required fields are also described by `GET /api/scenario/schema`. Unknown fields are rejected; do not import resident names, phone numbers or other personal data.

## Storage

FastAPI persists areas, reports, review state and missions in `backend/data/nagriklens.sqlite3` during local development. If `DATABASE_URL`, `POSTGRES_URL` or `POSTGRES_PRISMA_URL` is set, the API uses PostgreSQL instead. On Vercel, `DATABASE_URL` is required so function-local storage is never mistaken for durable data. The database is seeded from `backend/app/demo_scenario.json`; Reset demo restores that seed.

## Vercel deployment

Deploy this repository as **two Vercel projects** so the web UI stays static and the API runs on the Python runtime:

1. **NagrikLens Web:** choose branch `round2-prototype`, Root Directory `.`, and the Vite framework. `vercel.json` sets `npm ci --include=dev`, `npm run build`, and `dist`. Set `VITE_API_BASE_URL` to the API project's URL. The current `main` branch only has bootstrap files until this PR is merged.
2. **NagrikLens API:** choose branch `round2-prototype`, Root Directory `backend`, FastAPI framework, Python 3.12. Attach a managed PostgreSQL database (for example Neon through the Vercel Marketplace) and set its pooled connection string as `DATABASE_URL`. `backend/vercel.json` includes the seed scenario in the function bundle.
3. Deploy the API first, copy its public URL into the web project's `VITE_API_BASE_URL`, then deploy the web project. Set `CORS_ALLOW_ORIGINS` to specific web origins if using a custom domain; Vercel Preview origins are allowed by default.
4. Keep `ALLOW_SCENARIO_ADMIN=0` for public production. Set it to `1` only in a protected Preview environment when importing/resetting organizer scenarios.

The Vercel Postgres product is no longer available for new databases; use a Marketplace provider such as Neon, Supabase, Prisma Postgres or another PostgreSQL service. Store credentials in Vercel Environment Variables, not in this repository. The browser-visible `VITE_API_BASE_URL` is only an endpoint URL, not a secret.

**Merge guidance:** do not merge the PR just to test a Preview. Vercel can build a Preview from the PR branch once Git integration is connected. Merge into `main` only when you want the changes on the production branch. Vercel treats a brand-new project's first deployment as Production, so check the selected branch and production-branch setting during project setup.

This is a public hackathon prototype with no user authentication. Keep it on synthetic or organizer-approved non-identifiable data; do not treat the API as production municipal infrastructure.

Vercel references: [FastAPI runtime](https://vercel.com/docs/frameworks/backend/fastapi), [Vite deployment](https://vercel.com/docs/frameworks/frontend/vite), [Marketplace PostgreSQL storage](https://vercel.com/docs/marketplace-storage), [Git deployments and Preview environments](https://vercel.com/docs/git).
