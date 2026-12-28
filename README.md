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

FastAPI persists areas, reports, review state and missions in `backend/data/nagriklens.sqlite3`. The database is seeded from `shared/demo_scenario.json`; Reset demo restores that seed. SQLite keeps the prototype self-contained. The schema is intentionally small and can be migrated to PostgreSQL/PostGIS when the organizer data and deployment environment are known.
