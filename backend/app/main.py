from __future__ import annotations

import json
import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from threading import Lock
from typing import Any, Literal

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, ConfigDict, Field
from .analysis import analyze_scenario
from .classifier import classify_report

APP_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = APP_DIR.parents[1]
SEED_PATH = APP_DIR / "demo_scenario.json"
DB_PATH = Path(os.getenv("NAGRIKLENS_DB", PROJECT_ROOT / "backend" / "data" / "nagriklens.sqlite3"))

IssueType = Literal["Solid waste", "Blocked drain", "Road damage", "Stagnant water", "Streetlight"]
MissionStatus = Literal["queued", "in_progress", "verified"]
MissionOutcome = Literal["confirmed", "not_found", "revisit"]
MissionType = Literal["Blind Spot Inspection", "Duplicate Detective", "Sanitation Scout"]

app = FastAPI(
    title="NagrikLens API",
    version="0.1.0",
    description="Local prototype API for explainable civic inspection candidates and WardQuest verification.",
)
cors_origins = [origin.strip() for origin in os.getenv("CORS_ALLOW_ORIGINS", "").split(",") if origin.strip()]
local_origins = ["http://localhost:5173", "http://127.0.0.1:5173"]
origin_regex = r"https://[A-Za-z0-9.-]+\.vercel\.app" if os.getenv("VERCEL") and not cors_origins else None
app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_origins or (local_origins if not os.getenv("VERCEL") else []),
    allow_origin_regex=origin_regex,
    allow_credentials=False,
    allow_methods=["GET", "POST", "PATCH", "OPTIONS"],
    allow_headers=["*"],
)


class CreateMission(BaseModel):
    model_config = ConfigDict(extra="forbid")
    areaId: str
    missionType: MissionType = "Blind Spot Inspection"
    issueType: IssueType
    assignedTo: str = Field(min_length=1, max_length=80)
    priority: int = Field(ge=0, le=100)


class VerifyMission(BaseModel):
    model_config = ConfigDict(extra="forbid")
    outcome: MissionOutcome
    note: str = Field(default="", max_length=500)


class ConfirmResolution(BaseModel):
    model_config = ConfigDict(extra="forbid")
    note: str = Field(min_length=5, max_length=500)


class ClassifyReportRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: str = Field(min_length=5, max_length=500)


class CreateReport(BaseModel):
    model_config = ConfigDict(extra="forbid")
    areaId: str
    category: IssueType
    text: str = Field(min_length=5, max_length=500)
    severity: int = Field(default=3, ge=1, le=5)
    channel: Literal["Sahaaya app", "WhatsApp", "Helpline"] = "Sahaaya app"


class OrganizerScenario(BaseModel):
    model_config = ConfigDict(extra="forbid")
    schemaVersion: int = 1
    source: str = Field(default="Organizer scenario", min_length=1, max_length=120)
    updatedAt: str | None = None
    areas: list[dict[str, Any]] = Field(min_length=1, max_length=5000)
    reports: list[dict[str, Any]] = Field(max_length=50000)
    missions: list[dict[str, Any]] = Field(default_factory=list, max_length=10000)
    reviewed: dict[str, bool] = Field(default_factory=dict)


AREA_REQUIRED = {
    "id", "name", "reportingAccess", "marketPressure", "assetRisk",
    "rainExposure", "fieldSignal", "osmCoverage",
}
AREA_OPTIONAL = {"code", "row", "col", "groundTruth", "latitude", "longitude"}
REPORT_REQUIRED = {"id", "areaId", "category", "text", "daysAgo", "severity", "channel"}
REPORT_OPTIONAL = {"duplicateTruthGroup", "latitude", "longitude"}
MISSION_ALLOWED = {"id", "areaId", "missionType", "issueType", "status", "outcome", "assignedTo", "createdLabel", "note", "priority", "resolutionConfirmed", "resolutionNote", "pointsAwarded", "badges"}
AREA_SCORE_FIELDS = ("reportingAccess", "marketPressure", "assetRisk", "rainExposure", "fieldSignal", "osmCoverage")
VALID_ISSUES = {"Solid waste", "Blocked drain", "Road damage", "Stagnant water", "Streetlight"}
VALID_CHANNELS = {"Sahaaya app", "WhatsApp", "Helpline"}


class PostgresConnection:
    def __init__(self, connection: Any):
        self.connection = connection

    def execute(self, sql: str, params: tuple[Any, ...] = ()):
        return self.connection.execute(sql.replace("?", "%s"), params)

    def executescript(self, script: str) -> None:
        for statement in script.split(";"):
            if statement.strip():
                self.execute(statement)

    def commit(self) -> None:
        self.connection.commit()

    def rollback(self) -> None:
        self.connection.rollback()

    def close(self) -> None:
        self.connection.close()


def configured_database_url() -> str | None:
    return os.getenv("DATABASE_URL") or os.getenv("POSTGRES_URL") or os.getenv("POSTGRES_PRISMA_URL") or os.getenv("POSTGRES_URL_NON_POOLING")


def connect() -> Any:
    database_url = configured_database_url()
    if database_url:
        import psycopg
        from psycopg.rows import dict_row

        if database_url.startswith("postgres://"):
            database_url = database_url.replace("postgres://", "postgresql://", 1)
        if database_url.startswith("postgresql+psycopg://"):
            database_url = database_url.replace("postgresql+psycopg://", "postgresql://", 1)
        connection = psycopg.connect(database_url, row_factory=dict_row, connect_timeout=10)
        return PostgresConnection(connection)
    if os.getenv("VERCEL"):
        raise RuntimeError("Set DATABASE_URL to a persistent PostgreSQL connection before deploying the API on Vercel; function-local SQLite is not durable.")
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(DB_PATH, timeout=10)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys = ON")
    return db


@contextmanager
def db_session():
    db = connect()
    try:
        yield db
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def seed_payload() -> dict[str, Any]:
    with SEED_PATH.open("r", encoding="utf-8") as file:
        return json.load(file)


def migrate_missions(db: Any) -> None:
    rows = db.execute("SELECT id, area_id, payload FROM missions").fetchall()
    for row in rows:
        mission = json.loads(row["payload"])
        area_row = db.execute("SELECT payload FROM areas WHERE id = ?", (row["area_id"],)).fetchone()
        area = json.loads(area_row["payload"]) if area_row else {}
        issue = mission.get("issueType")
        if "missionType" not in mission:
            if float(area.get("reportingAccess", 1)) < 0.4:
                mission["missionType"] = "Blind Spot Inspection"
            elif issue in {"Solid waste", "Blocked drain", "Stagnant water"}:
                mission["missionType"] = "Sanitation Scout"
            else:
                mission["missionType"] = "Blind Spot Inspection"
        mission.setdefault("resolutionConfirmed", False)
        mission.setdefault("resolutionNote", "")
        if "pointsAwarded" not in mission:
            is_verified = mission.get("status") == "verified"
            coverage_bonus = 8 if float(area.get("reportingAccess", 1)) < 0.5 else 0
            mission["pointsAwarded"] = 10 + coverage_bonus if is_verified else 0
        if "badges" not in mission:
            mission["badges"] = [mission["missionType"]] if mission.get("status") == "verified" else []
        db.execute("UPDATE missions SET payload = ? WHERE id = ?", (json.dumps(mission), row["id"]))


def init_db() -> None:
    with db_session() as db:
        db.executescript(
            """
            CREATE TABLE IF NOT EXISTS areas (
                id TEXT PRIMARY KEY,
                payload TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS reports (
                id TEXT PRIMARY KEY,
                area_id TEXT NOT NULL,
                payload TEXT NOT NULL,
                FOREIGN KEY(area_id) REFERENCES areas(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS reports_area_idx ON reports(area_id);
            CREATE TABLE IF NOT EXISTS missions (
                id TEXT PRIMARY KEY,
                area_id TEXT NOT NULL,
                status TEXT NOT NULL,
                payload TEXT NOT NULL,
                FOREIGN KEY(area_id) REFERENCES areas(id) ON DELETE CASCADE
            );
            CREATE TABLE IF NOT EXISTS reviewed_clusters (
                cluster_key TEXT PRIMARY KEY,
                reviewed INTEGER NOT NULL DEFAULT 1
            );
            CREATE TABLE IF NOT EXISTS scenario_meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            """
        )
        count = db.execute("SELECT COUNT(*) AS count FROM areas").fetchone()["count"]
        if count == 0:
            replace_scenario(db, seed_payload())
        else:
            migrate_missions(db)


_database_ready = False
_database_init_lock = Lock()


def ensure_database_ready() -> None:
    global _database_ready
    if _database_ready:
        return
    with _database_init_lock:
        if not _database_ready:
            init_db()
            _database_ready = True


def replace_scenario(db: Any, scenario: dict[str, Any]) -> None:
    db.execute("DELETE FROM reports")
    db.execute("DELETE FROM missions")
    db.execute("DELETE FROM areas")
    db.execute("DELETE FROM reviewed_clusters")
    for area in scenario["areas"]:
        db.execute("INSERT INTO areas(id, payload) VALUES (?, ?)", (area["id"], json.dumps(area)))
    for report in scenario["reports"]:
        db.execute(
            "INSERT INTO reports(id, area_id, payload) VALUES (?, ?, ?)",
            (report["id"], report["areaId"], json.dumps(report)),
        )
    for mission in scenario.get("missions", []):
        db.execute(
            "INSERT INTO missions(id, area_id, status, payload) VALUES (?, ?, ?, ?)",
            (mission["id"], mission["areaId"], mission["status"], json.dumps(mission)),
        )
    for key, reviewed in scenario.get("reviewed", {}).items():
        db.execute("INSERT INTO reviewed_clusters(cluster_key, reviewed) VALUES (?, ?)", (key, int(reviewed)))
    metadata = {
        "schemaVersion": str(scenario.get("schemaVersion", 1)),
        "source": scenario.get("source", "Organizer scenario"),
        "updatedAt": datetime.now(timezone.utc).isoformat(),
    }
    for key, value in metadata.items():
        db.execute(
            "INSERT INTO scenario_meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (key, value),
        )


def current_scenario(db: Any) -> dict[str, Any]:
    areas = [json.loads(row["payload"]) for row in db.execute("SELECT payload FROM areas ORDER BY id")]
    reports = [json.loads(row["payload"]) for row in db.execute("SELECT payload FROM reports ORDER BY id")]
    missions = [json.loads(row["payload"]) for row in db.execute("SELECT payload FROM missions ORDER BY id DESC")]
    reviewed = {row["cluster_key"]: bool(row["reviewed"]) for row in db.execute("SELECT cluster_key, reviewed FROM reviewed_clusters")}
    meta = {row["key"]: row["value"] for row in db.execute("SELECT key, value FROM scenario_meta")}
    return {
        "schemaVersion": int(meta.get("schemaVersion", "1")),
        "source": meta.get("source", "Synthetic pilot ward"),
        "updatedAt": meta.get("updatedAt"),
        "areas": areas,
        "reports": reports,
        "missions": missions,
        "reviewed": reviewed,
        "allowScenarioAdmin": scenario_admin_enabled(),
    }


def scenario_admin_enabled() -> bool:
    return not bool(os.getenv("VERCEL")) or os.getenv("ALLOW_SCENARIO_ADMIN", "0") == "1"


def validate_scenario(scenario: OrganizerScenario) -> dict[str, Any]:
    payload = scenario.model_dump()
    if scenario.schemaVersion != 1:
        raise HTTPException(422, "Only canonical scenario schemaVersion 1 is supported")
    area_ids: set[str] = set()
    for index, area in enumerate(payload["areas"]):
        missing = AREA_REQUIRED - area.keys()
        if missing:
            raise HTTPException(422, f"areas[{index}] missing fields: {', '.join(sorted(missing))}")
        unknown = area.keys() - AREA_REQUIRED - AREA_OPTIONAL
        if unknown:
            raise HTTPException(422, f"areas[{index}] has unsupported fields: {', '.join(sorted(unknown))}. Map only approved, non-identifiable data.")
        if not isinstance(area["id"], str) or not area["id"].strip():
            raise HTTPException(422, f"areas[{index}].id must be a non-empty string")
        if area["id"] in area_ids:
            raise HTTPException(422, f"Duplicate area id: {area['id']}")
        area_ids.add(area["id"])
        for field in AREA_SCORE_FIELDS:
            value = area[field]
            if not isinstance(value, (int, float)) or not 0 <= value <= 1:
                raise HTTPException(422, f"areas[{index}].{field} must be between 0 and 1")
        if area.get("groundTruth") not in (None, *VALID_ISSUES):
            raise HTTPException(422, f"areas[{index}].groundTruth is not a supported issue type")

    report_ids: set[str] = set()
    for index, report in enumerate(payload["reports"]):
        missing = REPORT_REQUIRED - report.keys()
        if missing:
            raise HTTPException(422, f"reports[{index}] missing fields: {', '.join(sorted(missing))}")
        unknown = report.keys() - REPORT_REQUIRED - REPORT_OPTIONAL
        if unknown:
            raise HTTPException(422, f"reports[{index}] has unsupported fields: {', '.join(sorted(unknown))}. Map only approved, non-identifiable data.")
        if report["areaId"] not in area_ids:
            raise HTTPException(422, f"reports[{index}].areaId does not match an imported area")
        if report["id"] in report_ids:
            raise HTTPException(422, f"Duplicate report id: {report['id']}")
        report_ids.add(report["id"])
        if report["category"] not in VALID_ISSUES:
            raise HTTPException(422, f"reports[{index}].category is not a supported issue type")
        if report["channel"] not in VALID_CHANNELS:
            raise HTTPException(422, f"reports[{index}].channel is not a supported channel")
        if not isinstance(report["daysAgo"], int) or report["daysAgo"] < 0:
            raise HTTPException(422, f"reports[{index}].daysAgo must be a non-negative integer")
        if not isinstance(report["text"], str) or not report["text"].strip():
            raise HTTPException(422, f"reports[{index}].text must be a non-empty, non-identifying issue description")
        if not isinstance(report["severity"], int) or not 1 <= report["severity"] <= 5:
            raise HTTPException(422, f"reports[{index}].severity must be an integer from 1 to 5")
    payload["schemaVersion"] = scenario.schemaVersion
    payload["source"] = scenario.source
    return payload


@app.on_event("startup")
def startup() -> None:
    ensure_database_ready()


@app.middleware("http")
async def ensure_database_for_serverless(request, call_next):
    ensure_database_ready()
    return await call_next(request)


@app.get("/api/health")
def health() -> dict[str, str]:
    with db_session() as db:
        db.execute("SELECT 1").fetchone()
    return {"status": "ok", "database": "postgresql" if configured_database_url() else "sqlite", "api": "nagriklens"}


@app.get("/api/scenario")
def get_scenario() -> dict[str, Any]:
    with db_session() as db:
        return current_scenario(db)


@app.get("/api/analysis")
def get_analysis(top_k: int = Query(default=5, ge=1, le=30)) -> dict[str, Any]:
    with db_session() as db:
        return analyze_scenario(current_scenario(db), top_k)


@app.post("/api/reports/classify")
def classify_incoming_report(request: ClassifyReportRequest) -> dict[str, Any]:
    try:
        return classify_report(request.text)
    except ValueError as error:
        raise HTTPException(422, str(error)) from error


@app.post("/api/reports")
def create_report(request: CreateReport) -> dict[str, Any]:
    with db_session() as db:
        area_row = db.execute("SELECT id FROM areas WHERE id = ?", (request.areaId,)).fetchone()
        if not area_row:
            raise HTTPException(404, "Area not found")
        rows = db.execute("SELECT id FROM reports").fetchall()
        used = [int(row["id"].split("-")[-1]) for row in rows if row["id"].startswith("R-") and row["id"].split("-")[-1].isdigit()]
        report_id = f"R-{max(used, default=100) + 1:03d}"
        report = {
            "id": report_id,
            "areaId": request.areaId,
            "category": request.category,
            "text": request.text.strip(),
            "daysAgo": 0,
            "severity": request.severity,
            "channel": request.channel,
            "duplicateTruthGroup": None,
        }
        db.execute(
            "INSERT INTO reports(id, area_id, payload) VALUES (?, ?, ?)",
            (report_id, request.areaId, json.dumps(report)),
        )
        return {"report": report}


@app.get("/api/scenario/schema")
def scenario_schema() -> dict[str, Any]:
    return {
        "schemaVersion": 1,
        "source": "Organizer scenario name",
        "areas": {
            "required": sorted(AREA_REQUIRED),
            "optional": ["code", "row", "col", "groundTruth", "latitude", "longitude"],
            "scoreFieldsRange": "0..1",
            "groundTruthValues": sorted(VALID_ISSUES),
        },
        "reports": {
            "required": sorted(REPORT_REQUIRED),
            "optional": ["duplicateTruthGroup"],
            "severityRange": "1..5",
            "categoryValues": sorted(VALID_ISSUES),
            "channelValues": sorted(VALID_CHANNELS),
        },
        "missions": {
            "optional": True,
            "missionTypes": ["Blind Spot Inspection", "Duplicate Detective", "Sanitation Scout"],
            "rewardPolicy": "10 points per verified visit (confirmed or not found), +8 for a low-access neighbourhood, +5 after a confirmed resolution is documented. Complaint submission earns zero.",
        },
        "privacy": "Use only synthetic, approved, or non-identifiable organizer data. Do not upload resident names, phone numbers, or free-text personal information.",
        "note": "Raw organizer CSV columns are not assumed. Map them to this canonical JSON schema only after the organizer file is available.",
    }


@app.post("/api/scenario/reset")
def reset_scenario() -> dict[str, Any]:
    if not scenario_admin_enabled():
        raise HTTPException(403, "Scenario reset is disabled on the public deployment")
    with db_session() as db:
        replace_scenario(db, seed_payload())
        return current_scenario(db)


@app.post("/api/scenario/import")
def import_scenario(scenario: OrganizerScenario) -> dict[str, Any]:
    if not scenario_admin_enabled():
        raise HTTPException(403, "Scenario import is disabled on the public deployment")
    payload = validate_scenario(scenario)
    area_ids = {area["id"] for area in payload["areas"]}
    mission_ids: set[str] = set()
    for index, mission in enumerate(payload.get("missions", [])):
        required = {"id", "areaId", "status", "assignedTo", "priority"}
        missing = required - mission.keys()
        if missing:
            raise HTTPException(422, f"missions[{index}] missing fields: {', '.join(sorted(missing))}")
        unknown = mission.keys() - MISSION_ALLOWED
        if unknown:
            raise HTTPException(422, f"missions[{index}] has unsupported fields: {', '.join(sorted(unknown))}")
        if mission["areaId"] not in area_ids:
            raise HTTPException(422, f"missions[{index}].areaId does not match an imported area")
        if mission["status"] not in {"queued", "in_progress", "verified"}:
            raise HTTPException(422, f"missions[{index}].status is not supported")
        mission.setdefault("missionType", "Blind Spot Inspection")
        mission.setdefault("issueType", None)
        mission.setdefault("outcome", None)
        mission.setdefault("createdLabel", "Imported")
        mission.setdefault("note", "")
        mission.setdefault("resolutionConfirmed", False)
        mission.setdefault("resolutionNote", "")
        mission.setdefault("pointsAwarded", 0)
        mission.setdefault("badges", [])
        if mission["missionType"] not in {"Blind Spot Inspection", "Duplicate Detective", "Sanitation Scout"}:
            raise HTTPException(422, f"missions[{index}].missionType is not supported")
        if mission["id"] in mission_ids:
            raise HTTPException(422, f"Duplicate mission id: {mission['id']}")
        mission_ids.add(mission["id"])
    with db_session() as db:
        replace_scenario(db, payload)
        return current_scenario(db)


@app.post("/api/missions")
def create_mission(request: CreateMission) -> dict[str, Any]:
    with db_session() as db:
        area_row = db.execute("SELECT payload FROM areas WHERE id = ?", (request.areaId,)).fetchone()
        if not area_row:
            raise HTTPException(404, "Area not found")
        rows = db.execute("SELECT id FROM missions").fetchall()
        used = [int(row["id"].split("-")[-1]) for row in rows if row["id"].startswith("WQ-") and row["id"].split("-")[-1].isdigit()]
        mission_id = f"WQ-{max(used, default=0) + 1:03d}"
        mission = {
            "id": mission_id,
            "areaId": request.areaId,
            "missionType": request.missionType,
            "issueType": request.issueType,
            "status": "queued",
            "outcome": None,
            "assignedTo": request.assignedTo,
            "createdLabel": "Just now",
            "note": "",
            "priority": request.priority,
            "resolutionConfirmed": False,
            "resolutionNote": "",
            "pointsAwarded": 0,
            "badges": [],
        }
        db.execute(
            "INSERT INTO missions(id, area_id, status, payload) VALUES (?, ?, ?, ?)",
            (mission_id, request.areaId, mission["status"], json.dumps(mission)),
        )
        return {"mission": mission}


@app.patch("/api/missions/{mission_id}/start")
def start_mission(mission_id: str) -> dict[str, Any]:
    with db_session() as db:
        row = db.execute("SELECT payload FROM missions WHERE id = ?", (mission_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Mission not found")
        mission = json.loads(row["payload"])
        if mission["status"] == "verified":
            raise HTTPException(409, "A verified mission cannot be restarted")
        mission["status"] = "in_progress"
        db.execute("UPDATE missions SET status = ?, payload = ? WHERE id = ?", (mission["status"], json.dumps(mission), mission_id))
        return {"mission": mission}


@app.post("/api/missions/{mission_id}/verify")
def verify_mission(mission_id: str, request: VerifyMission) -> dict[str, Any]:
    with db_session() as db:
        row = db.execute("SELECT payload FROM missions WHERE id = ?", (mission_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Mission not found")
        mission = json.loads(row["payload"])
        if mission["status"] == "verified":
            raise HTTPException(409, "Mission is already verified")
        area_row = db.execute("SELECT payload FROM areas WHERE id = ?", (mission["areaId"],)).fetchone()
        if not area_row:
            raise HTTPException(404, "Mission area not found")
        area = json.loads(area_row["payload"])
        mission["outcome"] = request.outcome
        mission["status"] = "in_progress" if request.outcome == "revisit" else "verified"
        default_note = "Issue confirmed by field team." if request.outcome == "confirmed" else "No issue observed on this visit."
        mission["note"] = request.note.strip() or default_note
        if request.outcome != "revisit":
            mission["pointsAwarded"] = 10 + (8 if float(area["reportingAccess"]) < 0.5 else 0)
            mission["badges"] = [mission["missionType"]]
            if float(area["reportingAccess"]) < 0.5:
                mission["badges"].append("Coverage Builder")
        if request.outcome == "confirmed":
            area["fieldSignal"] = min(1, float(area["fieldSignal"]) + 0.16)
        elif request.outcome == "not_found":
            area["fieldSignal"] = max(0, float(area["fieldSignal"]) - 0.18)
        db.execute("UPDATE areas SET payload = ? WHERE id = ?", (json.dumps(area), area["id"]))
        db.execute("UPDATE missions SET status = ?, payload = ? WHERE id = ?", (mission["status"], json.dumps(mission), mission_id))
        return {"mission": mission, "area": area}


@app.post("/api/missions/{mission_id}/resolution")
def confirm_resolution(mission_id: str, request: ConfirmResolution) -> dict[str, Any]:
    with db_session() as db:
        row = db.execute("SELECT payload FROM missions WHERE id = ?", (mission_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Mission not found")
        mission = json.loads(row["payload"])
        if mission["status"] != "verified" or mission.get("outcome") != "confirmed":
            raise HTTPException(409, "Only a field-confirmed issue can have its resolution verified")
        if mission.get("resolutionConfirmed"):
            raise HTTPException(409, "Resolution is already confirmed")
        mission["resolutionConfirmed"] = True
        mission["resolutionNote"] = request.note.strip()
        mission["pointsAwarded"] = int(mission.get("pointsAwarded", 0)) + 5
        mission["badges"] = list(dict.fromkeys([*mission.get("badges", []), "Verified Resolution"]))
        db.execute("UPDATE missions SET payload = ? WHERE id = ?", (json.dumps(mission), mission_id))
        return {"mission": mission}


@app.post("/api/reviews/{cluster_key}")
def review_duplicate_cluster(cluster_key: str) -> dict[str, Any]:
    with db_session() as db:
        db.execute(
            "INSERT INTO reviewed_clusters(cluster_key, reviewed) VALUES (?, 1) ON CONFLICT(cluster_key) DO UPDATE SET reviewed = 1",
            (cluster_key,),
        )
    return {"clusterKey": cluster_key, "reviewed": True}
