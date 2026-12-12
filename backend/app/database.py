from datetime import date, datetime, timezone
import json
from pathlib import Path
from typing import Any, Optional
import uuid

import aiosqlite

from app.schemas import RouteCreateRequest

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS routes (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
   coord_frame TEXT NOT NULL,
   waypoints_json TEXT NOT NULL,
   created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS experiments (
    id TEXT PRIMARY KEY,
    route_id TEXT,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    final_state TEXT,
    csv_path TEXT,
    parquet_path TEXT,
    sample_count INTEGER DEFAULT 0,
    rmse_cte_m REAL,
    max_cte_m REAL,
    mean_heading_err_deg REAL,
    mean_speed_mps REAL,
    duration_s REAL,
    FOREIGN KEY (route_id) REFERENCES routes (id) ON DELETE SET NULL
);
"""


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()

class Database:
    def __init__(self, db_path: Path):
        self.db_path = db_path

    async def init_db(self) -> None:
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        async with aiosqlite.connect(self.db_path) as db:
            await db.execute("PRAGMA foreign_keys = ON")
            await db.executescript(SCHEMA_SQL)
            await db.commit()

    async def create_route(self, payload: RouteCreateRequest) -> str:
        route_id = f"route_{uuid.uuid4().hex[:8]}"
        created_at = _utc_now_iso()    
        waypoints_json = json.dumps([wp.model_dump() for wp in payload.waypoints])

        async with aiosqlite.connect(self.db_path) as db:
            await db.execute("""INSERT INTO routes (id, name, coord_frame, waypoints_json, created_at)
                                VALUES (?, ?, ?, ?, ?)""", 
                                (route_id, payload.name, payload.coord_frame, waypoints_json, created_at), 
            )
            await db.commit()

        return {
            "id": route_id,
            "name": payload.name,
            "coord_frame": payload.coord_frame,
            "waypoints": [wp.model_dump() for wp in payload.waypoints],
            "created_at": created_at,
        }

    async def list_routes(self) -> list[dict[str, Any]]:
        async with aiosqlite.connect(self.db_path) as db:
            db.row_factory = aiosqlite.Row
            cursor = await db.execute("SELECT id, name, coord_frame, waypoints_json, created_at "
                                      "FROM routes ORDER BY created_at DESC"
                                      
            )
            rows = await cursor.fetchall()

        return [
            {
                "id" : row["id"],
                "name": row["name"],
                "coord_frame": row["coord_frame"], 
                "waypoints": json.loads(row["waypoints_json"]),
                "created_at": row["created_at"],
            }
            for row in rows
        ]

    async def get_route(self, route_id: str) -> Optional[dict[str, Any]]:
        async with aiosqlite.connect(self.db_path) as db:
            db.row_factory = aiosqlite.Row
            cursor = await db.execute(
                "SELECT id, name, coord_frame, waypoints_json, created_at "
                "FROM routes WHERE id = ?", (route_id,),
            )
            row = await cursor.fetchone()

        if row is None:
            return None

        return {
            "id": row["id"],
            "name": row["name"],
            "coord_frame": row["coord_frame"],
            "waypoints": json.loads(row["waypoints_json"]),
            "created_at": row["created_at"],
        }

    async def delete_route(self, route_id: str) -> bool:
        async with aiosqlite.connect(self.db_path) as db:
            cursor = await db.execute("DELETE FROM routes WHERE id = ?", (route_id,))
            await db.commit()
            return cursor.rowcount > 0
    
    async def create_experiment(
                                self, 
                                route_id: Optional[str],
                                csv_path: Path,
                                parquet_path: Path,
                                experiment_id: Optional[str] = None,
    ) -> dict[str, Any]:  
        exp_id = experiment_id or f"exp-{datetime.now(timezone.utc).strftime('%Y%m%d-%H%M%S')}"
        started_at = _utc_now_iso()

        async with aiosqlite.connect(self.db_path) as db:
            await db.execute(
                """
                INSERT INTO experiments (id, route_id, csv_path, parquet_path, started_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (exp_id, route_id, str(csv_path), str(parquet_path), started_at),
            )
            await db.commit()

        return {
            "id": exp_id,
            "route_id": route_id,
            "csv_path": str(csv_path),
            "parquet_path": str(parquet_path),
            "started_at": started_at,
        }

    async def finish_experiment(self,
                                experiment_id: str,
                                finish_state: str,
                                sample_count: str,
                                metrics: dict[str, Optional[float]],
    ) -> None:
        ended_at = _utc_now_iso()
        async with aiosqlite.connect(self.db_path) as db:
            await db.execute(
                """
                UPDATE experiments
                SET ended_at = ?,
                    final_state = ?,
                    sample_count = ?,
                    rmse_cte_m = ?,
                    max_cte_m = ?,
                    mean_heading_err_deg = ?,
                    mean_speed_mps = ?,
                    duration_s = ?
                WHERE id = ?
                """,
                (ended_at, finish_state, sample_count,
                  metrics.get("rmse_cte_m"),
                    metrics.get("max_cte_m"), 
                    metrics.get("mean_heading_err_deg"),
                      metrics.get("mean_speed_mps"),
                        metrics.get("duration_s"),
                          experiment_id),
            )
            await db.commit()

    async def list_experiments(self) -> list[dict[str, Any]]:
        async with aiosqlite.connect(self.db_path) as db:
            db.row_factory = aiosqlite.Row
            cursor = await db.execute(
                "SELECT * FROM experiments ORDER BY started_at DESC")
            rows = await cursor.fetchall()
        return [dict(row) for row in rows]

    async def get_experiment(self, experiment_id: str) -> Optional[dict[str, Any]]:
        async with aiosqlite.connect(self.db_path) as db:
            db.row_factory = aiosqlite.Row
            cursor = await db.execute(
                "SELECT * FROM experiments WHERE id = ?", (experiment_id,))
            row = await cursor.fetchone()
        return dict(row) if row else None

    async def delete_experiment(self, experiment_id: str) -> Optional[dict[str, Any]]:
        exp = await self.get_experiment(experiment_id)
        if exp is None:
            return None

        async with aiosqlite.connect(self.db_path) as db:
            await db.execute("DELETE FROM experiments WHERE id = ?", (experiment_id,))
            await db.commit()
        return exp




        