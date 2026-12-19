"""Local Flask command center for exercise CV-P03-018."""

import json
import math
import os
import re
import secrets
import sqlite3
import time
from contextlib import closing, contextmanager
from pathlib import Path

from flask import Flask, Response, g, jsonify, redirect, render_template, request, url_for

from domain import (
    BRIDGE,
    BRIDGE_STATES,
    OVERRIDE_REASONS,
    PRESETS,
    duplicate_pairs,
    make_incident,
    make_report,
    metrics,
    planning_context,
    seed_drill,
    summary,
)
from drill_storage import DrillStorageError, PrivateDrillStore
from intelligence import analyze_photo, extract, fixture_photo


BROWSER_COOKIE = 'who_waits_drill'
BROWSER_ID = re.compile(r'[A-Za-z0-9_-]{43}')


SCHEMA = """
CREATE TABLE IF NOT EXISTS drill_run (
    id INTEGER PRIMARY KEY,
    created_at REAL NOT NULL,
    revision INTEGER NOT NULL,
    state TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS photo (
    id INTEGER PRIMARY KEY,
    media_type TEXT NOT NULL,
    content BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS decision_audit (
    id INTEGER PRIMARY KEY,
    run_id INTEGER NOT NULL REFERENCES drill_run(id),
    at REAL NOT NULL,
    action TEXT NOT NULL,
    message TEXT NOT NULL,
    details TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_run ON decision_audit(run_id, id);
CREATE TRIGGER IF NOT EXISTS prevent_audit_update BEFORE UPDATE ON decision_audit
BEGIN SELECT RAISE(ABORT, 'Decision audit is append-only'); END;
CREATE TRIGGER IF NOT EXISTS prevent_audit_delete BEFORE DELETE ON decision_audit
BEGIN SELECT RAISE(ABORT, 'Decision audit is append-only'); END;
"""


class DrillError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def connect(database):
    db = sqlite3.connect(database, timeout=8)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys = ON")
    return db


def record(db, run, now, action, message, details=None):
    db.execute("INSERT INTO decision_audit(run_id, at, action, message, details) VALUES (?, ?, ?, ?, ?)",
               (run, now, action, message, json.dumps(details or {}, ensure_ascii=False)))


def new_run(db, now, old_run=None):
    state = seed_drill(now)
    run = db.execute("INSERT INTO drill_run(created_at, revision, state) VALUES (?, 1, ?)",
                     (now, json.dumps(state, ensure_ascii=False))).lastrowid
    if old_run is not None:
        record(db, old_run, now, "Drill reset", "Coordinator opened a new run. This run was preserved.",
               {"new_run": run})
    record(db, run, now, "Drill started", "School SOS, rooftop SOS and school forward loaded. Bridge-X is unconfirmed.")
    return run, 1, state


def save_state(db, run, revision, state):
    revision += 1
    db.execute("UPDATE drill_run SET revision = ?, state = ? WHERE id = ?",
               (revision, json.dumps(state, ensure_ascii=False), run))
    return revision


def find_incident(state, ident):
    for incident in state["incidents"]:
        if incident["id"] == ident and not incident["merged_into"]:
            return incident
    raise DrillError("That incident is no longer active in this drill.", 404)


def complete_scouts(db, run, state, now):
    ready = [target for target, task in state["scouting"].items() if task["due_at"] <= now]
    for target in ready:
        task = state["scouting"].pop(target)
        if target == BRIDGE["id"]:
            photo = fixture_photo("bridge-passable")
            bridge = state["bridge"]
            applied = bridge["updated_at"] <= task["requested_at"]
            bridge["photo"] = photo
            if applied:
                bridge.update(status="PASSABLE", source="Simulated field scout", updated_at=now)
            message = ("Scout photo shows the crossing passable in the drill."
                       if applied else "Scout photo recorded. A newer bridge decision is active.")
            record(db, run, now, "Scout evidence", message, {"target": target, "applied": applied, "photo": photo})
            continue

        try:
            incident = find_incident(state, target)
        except DrillError:
            record(db, run, now, "Scout complete", "The requested incident was consolidated while the scout was out.",
                   {"target": target})
            continue
        if incident["alias"] == "B" and not any(report["verified"] for report in incident["reports"]):
            report = make_report(
                "Scout confirms 4 people on the Riverside roof, including an elderly person. Water is rising to the roofline.",
                "Simulated field scout", now, incident["lat"], incident["lng"], True,
                photo=fixture_photo("rooftop"), verified=True,
            )
            incident["reports"].append(report)
            record(db, run, now, "Scout evidence", "Rooftop location and headcount confirmed in the drill.",
                   {"target": target, "photo": report["photo"], "reported_count": report["analysis"]["headcount"]})
        elif incident["alias"] == "B":
            record(db, run, now, "Scout complete", "Existing rooftop field evidence remains current.", {"target": target})
        else:
            record(db, run, now, "Scout complete", "No additional field evidence was available for this report.",
                   {"target": target})
    return bool(ready)


def current_run(db, now):
    row = db.execute("SELECT id, revision, state FROM drill_run ORDER BY id DESC LIMIT 1").fetchone()
    if row is None:
        return new_run(db, now)
    run, revision, state = row["id"], row["revision"], json.loads(row["state"])
    if complete_scouts(db, run, state, now):
        revision = save_state(db, run, revision, state)
    return run, revision, state


def public_state(db, run, revision, state, now):
    plans = planning_context(state, now)
    bridge = state["bridge"]
    bridge_rehearsal = {}
    bridge_impact = None
    if any(incident["access"] == "bridge-road" and incident["status"] != "Resolved"
           and not incident["merged_into"] and not incident["review_duplicate"]
           for incident in state["incidents"]):
        bridge_rehearsal = {
            status: plans["coordinated"] if status == bridge["status"] else
            planning_context({**state, "bridge": {**bridge, "status": status}}, now)["coordinated"]
            for status in ("PASSABLE", "COLLAPSED")
        }
        if (bridge["status"] == "UNKNOWN" and
                bridge_rehearsal["PASSABLE"]["confirmation"] != bridge_rehearsal["COLLAPSED"]["confirmation"]):
            bridge_impact = {status: branch["uncovered"] for status, branch in bridge_rehearsal.items()}
    audit = [
        {**dict(row), "details": json.loads(row["details"])}
        for row in db.execute("SELECT id, at, action, message, details FROM decision_audit WHERE run_id = ? ORDER BY id DESC",
                              (run,))
    ]
    return {
        "run": run, "revision": revision, "now": now,
        "incidents": [{**i, "summary": summary(i)} for i in state["incidents"] if not i["merged_into"]],
        "duplicates": duplicate_pairs(state), "bridge": {**BRIDGE, **bridge}, "bridge_impact": bridge_impact,
        "bridge_rehearsal": bridge_rehearsal,
        "plans": plans, "metrics": metrics(state, plans), "scouting": state["scouting"],
        "audit": audit, "override_reasons": OVERRIDE_REASONS,
        "gemini_enabled": bool(os.environ.get("GEMINI_API_KEY")),
    }


def require_current(run, revision, payload):
    try:
        same = int(payload.get("run", -1)) == run and int(payload.get("revision", -1)) == revision
    except (TypeError, ValueError):
        same = False
    if not same:
        raise DrillError("The drill changed. Review the refreshed plan before continuing.", 409)


def store_photo(db, photo, data, media_type):
    if photo.get("url"):
        return photo
    ident = db.execute("INSERT INTO photo(media_type, content) VALUES (?, ?)", (media_type, data)).lastrowid
    return {**photo, "url": f"/api/photo/{ident}"}


def incoming_photo(file):
    if not file or not file.filename:
        return None
    data = file.stream.read(4 * 1024 * 1024 + 1)
    if len(data) > 4 * 1024 * 1024:
        raise DrillError("Choose a photo up to 4 MB.")
    if data.startswith(b"\xff\xd8\xff"):
        media_type = "image/jpeg"
    elif data.startswith(b"\x89PNG\r\n\x1a\n"):
        media_type = "image/png"
    elif data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        media_type = "image/webp"
    else:
        raise DrillError("Choose a JPEG, PNG or WebP image.")
    return analyze_photo(data, media_type), data, media_type


def new_title(text, analysis, number):
    lower = text.casefold()
    if any(word in lower for word in ("school", "vidyalaya")):
        return "School flood report" if analysis["category"] == "Flood" else "School incident report"
    if any(word in lower for word in ("rooftop", "on roof", "chhat")):
        return "Rooftop SOS report"
    if analysis["category"] == "UNKNOWN":
        return f"Unclassified report {number:02}"
    return f"{analysis['category']} report {number:02}"


def add_report(state, report):
    number = state["next_incident"]
    state["next_incident"] += 1
    incident = make_incident(number, new_title(report["text"], report["analysis"], number), report)
    state["incidents"].append(incident)
    if "forward" in report["source"].casefold() and any(
        pair["duplicate"] == incident["id"] for pair in duplicate_pairs(state)
    ):
        incident["review_duplicate"] = True
    return incident


def coordinates(form):
    lat = form.get("lat", "").strip()
    lng = form.get("lng", "").strip()
    if not lat and not lng:
        return None, None
    try:
        latitude, longitude = float(lat), float(lng)
    except ValueError:
        raise DrillError("Enter both coordinates or leave both unknown.") from None
    if not (math.isfinite(latitude) and math.isfinite(longitude) and -90 <= latitude <= 90 and -180 <= longitude <= 180):
        raise DrillError("Latitude or longitude is out of range.")
    return latitude, longitude


def apply_approval(db, run, state, payload, now):
    strategy = payload.get("strategy")
    plans = planning_context(state, now)
    reason = payload.get("reason")
    if strategy == "coordinated":
        plan = plans["coordinated"]
        reason = None
    elif strategy == "forced":
        if reason not in OVERRIDE_REASONS:
            raise DrillError("Select an override reason.")
        ident, team = payload.get("incident"), payload.get("team")
        if not isinstance(ident, str) or not isinstance(team, str):
            raise DrillError("Choose an incident and team for the override.")
        plan = plans["forced"].get(ident, {}).get(team)
    else:
        raise DrillError("Choose a dispatch plan.")
    if not plan or plan["confirmation"] != payload.get("confirmation"):
        raise DrillError("The dispatch preview changed. Review the updated consequences and approve again.", 409)

    fresh = [item for item in plan["items"] if item["team"] and not item["prior"] and item["eta"] is not None]
    if not fresh:
        raise DrillError("There are no new compatible assignments in this plan.", 409)
    for item in fresh:
        incident = find_incident(state, item["incident"])
        incident["assignment"] = {"team": item["team"], "eta": item["eta"], "at": now, "reason": reason}
        incident["status"] = "Assigned"
        state["first_assignments"].setdefault(incident["id"], max(0, now - incident["reports"][0]["received_at"]))
    label = "Override approved" if strategy == "forced" else "Plan approved"
    assignments = ", ".join(f"{item['team']} → {item['title']}" for item in fresh)
    record(db, run, now, label, assignments,
           {"strategy": strategy, "reason": reason, "bridge": state["bridge"]["status"], "preview": plan})


def apply_action(db, run, state, payload, now):
    action = payload.get("action")
    if action == "approve":
        apply_approval(db, run, state, payload, now)
    elif action == "bridge":
        status = payload.get("status")
        if status not in BRIDGE_STATES:
            raise DrillError("Select a valid bridge status.")
        state["bridge"].update(status=status, source="Coordinator observation", updated_at=now)
        record(db, run, now, "Bridge updated", f"Coordinator marked Bridge-X {status.lower()}.",
               {"status": status})
    elif action == "scout":
        target = payload.get("target")
        if not isinstance(target, str):
            raise DrillError("Select an incident or Bridge-X.")
        if target != BRIDGE["id"]:
            find_incident(state, target)
        if target in state["scouting"]:
            raise DrillError("A scout check is already queued.", 409)
        state["scouting"][target] = {"requested_at": now, "due_at": now + 2}
        record(db, run, now, "Verification requested", f"Coordinator requested a field check for {target}.",
               {"target": target})
    elif action in ("merge", "separate"):
        primary_id, duplicate_id = payload.get("primary"), payload.get("duplicate")
        pair = next((pair for pair in duplicate_pairs(state)
                     if pair["primary"] == primary_id and pair["duplicate"] == duplicate_id), None)
        if pair is None:
            raise DrillError("That report pair is no longer awaiting review.", 409)
        primary, duplicate = find_incident(state, primary_id), find_incident(state, duplicate_id)
        if action == "merge":
            previous_confidence = summary(primary)["confidence"]
            primary["reports"].extend(duplicate["reports"])
            duplicate["merged_into"] = primary_id
            primary["review_duplicate"] = False
            confidence = summary(primary)["confidence"]
            record(db, run, now, "Reports fused", f"{duplicate_id} linked to {primary['title']}.",
                   {**pair, "confidence_before": previous_confidence, "confidence_after": confidence})
        else:
            state["dismissed_pairs"].append(sorted((primary_id, duplicate_id)))
            duplicate["review_duplicate"] = False
            record(db, run, now, "Reports kept separate", f"Coordinator retained {primary_id} and {duplicate_id}.", pair)
    elif action == "preset":
        preset = payload.get("preset")
        if not isinstance(preset, str) or preset not in (*PRESETS, "all"):
            raise DrillError("Choose a simulated intake example.")
        names = list(PRESETS) if preset == "all" else [preset]
        added = [add_report(state, make_report(now=now, **PRESETS[name]))["id"] for name in names]
        record(db, run, now, "Simulated intake", f"{len(added)} messy field report{'s' if len(added) != 1 else ''} received.",
               {"presets": names, "reports": added})
    elif action in ("advance", "release"):
        incident = find_incident(state, payload.get("incident"))
        if not incident["assignment"] or incident["status"] == "Resolved":
            raise DrillError("This incident needs an active assignment.", 409)
        assignment = incident["assignment"]
        if action == "release":
            incident.update(assignment=None, status="Unassigned")
            stage = "Returned to queue"
        else:
            if incident["status"] == "Assigned" and assignment["team"] == "Truck-1" \
                    and incident["access"] == "bridge-road" and state["bridge"]["status"] != "PASSABLE":
                raise DrillError("Review the interrupted bridge route before moving this team to In Progress.", 409)
            stage = {"Assigned": "In Progress", "In Progress": "Resolved"}[incident["status"]]
            incident["status"] = stage
        record(db, run, now, stage, f"{incident['title']} · {assignment['team']}.",
               {"incident": incident["id"], "team": assignment["team"]})
    elif action == "team":
        team_id, available = payload.get("team"), payload.get("available")
        if not isinstance(team_id, str) or team_id not in state["team_available"] or not isinstance(available, bool):
            raise DrillError("Select a valid team status.")
        if any(i["assignment"] and i["assignment"]["team"] == team_id and i["status"] != "Resolved"
               for i in state["incidents"] if not i["merged_into"]):
            raise DrillError("Release the active assignment before changing team availability.", 409)
        state["team_available"][team_id] = available
        record(db, run, now, "Team updated", f"{team_id} marked {'available' if available else 'out of service'}.")
    else:
        raise DrillError("Unknown coordinator action.")


def create_app(database=None):
    app = Flask(__name__)
    app.config["MAX_CONTENT_LENGTH"] = 5 * 1024 * 1024
    database = Path(database or os.environ.get("DRILL_DB") or Path(app.instance_path) / "drill.sqlite3")
    public_host = bool(os.environ.get("VERCEL"))
    blob_token = os.environ.get("BLOB_READ_WRITE_TOKEN")
    store = PrivateDrillStore(blob_token) if blob_token else None
    session_dir = database.parent / (database.stem + "-sessions")

    def browser_id():
        if not hasattr(g, "drill_browser"):
            candidate = request.cookies.get(BROWSER_COOKIE, "")
            if BROWSER_ID.fullmatch(candidate):
                g.drill_browser = candidate
            else:
                g.drill_browser = secrets.token_urlsafe(32)
                g.issue_drill_cookie = True
        return g.drill_browser

    @contextmanager
    def session_database():
        ident = browser_id()
        if store is None:
            if public_host:
                raise DrillStorageError("The exercise storage is not configured.")
            session_dir.mkdir(parents=True, exist_ok=True)
            local = session_dir / (ident + ".sqlite3")
            with closing(connect(local)) as db:
                db.executescript(SCHEMA)
                with db:
                    db.execute("BEGIN IMMEDIATE")
                    yield db
            return

        contents, etag = store.load(ident)
        with closing(connect(":memory:")) as db:
            if contents:
                db.deserialize(contents)
                db.execute("PRAGMA foreign_keys = ON")
            else:
                db.executescript(SCHEMA)
            changes = db.total_changes
            with db:
                db.execute("BEGIN IMMEDIATE")
                yield db
            if db.total_changes != changes:
                store.save(ident, db.serialize(), etag)

    @app.errorhandler(DrillStorageError)
    @app.errorhandler(DrillError)
    def handle_error(error):
        return jsonify(error=str(error)), error.status

    @app.errorhandler(413)
    def oversized(_error):
        return jsonify(error="Choose a photo up to 4 MB."), 413

    @app.after_request
    def response_headers(response):
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; img-src 'self' data: https://tile.openstreetmap.org; "
            "style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"
        )
        if getattr(g, "issue_drill_cookie", False):
            response.set_cookie(
                BROWSER_COOKIE, g.drill_browser, httponly=True, samesite="Lax",
                secure=public_host or request.is_secure, max_age=172800,
            )
        if request.path.startswith("/api/") or request.path in {"/drill", "/start"}:
            response.headers["Cache-Control"] = "private, no-store"
        return response

    @app.get("/")
    def briefing():
        return render_template("briefing.html")

    @app.get("/start")
    def start():
        g.drill_browser = secrets.token_urlsafe(32)
        g.issue_drill_cookie = True
        return redirect(url_for("index", guide=1), code=303)

    @app.get("/drill")
    def index():
        browser_id()
        return render_template("index.html")

    @app.get("/api/state")
    def get_state():
        with session_database() as db:
            now = time.time()
            run, revision, state = current_run(db, now)
            return jsonify(public_state(db, run, revision, state, now))

    @app.post("/api/action")
    def coordinator_action():
        payload = request.get_json(silent=True)
        if not isinstance(payload, dict):
            raise DrillError("Send a coordinator action.")
        with session_database() as db:
            now = time.time()
            run, revision, state = current_run(db, now)
            require_current(run, revision, payload)
            if payload.get("action") == "reset":
                run, revision, state = new_run(db, now, run)
            else:
                apply_action(db, run, state, payload, now)
                revision = save_state(db, run, revision, state)
            return jsonify(public_state(db, run, revision, state, now))

    @app.post("/api/report")
    def receive_report():
        form = request.form
        text = form.get("text", "").strip()
        if not text or len(text) > 2500:
            raise DrillError("Enter a report of 1 to 2,500 characters.")
        lat, lng = coordinates(form)
        source = {"witness": "Direct witness", "forward": "Forwarded report"}.get(form.get("source"), "Unverified web report")
        analysis = extract(text, allow_gemini=True)
        photo_input = incoming_photo(request.files.get("photo"))
        with session_database() as db:
            now = time.time()
            run, revision, state = current_run(db, now)
            require_current(run, revision, form)
            photo = store_photo(db, *photo_input) if photo_input else None
            report = make_report(text, source, now, lat, lng, source == "Direct witness", analysis=analysis, photo=photo)
            incident = add_report(state, report)
            record(db, run, now, "Report received", f"{incident['id']} · {analysis['category']}.",
                   {"incident": incident["id"], "method": analysis["method"], "location_known": lat is not None})
            revision = save_state(db, run, revision, state)
            return jsonify({**public_state(db, run, revision, state, now), "created_incident": incident["id"]})

    @app.post("/api/bridge-photo")
    def receive_bridge_photo():
        photo_input = incoming_photo(request.files.get("photo"))
        if photo_input is None:
            raise DrillError("Choose an exercise photo.")
        with session_database() as db:
            now = time.time()
            run, revision, state = current_run(db, now)
            require_current(run, revision, request.form)
            photo = store_photo(db, *photo_input)
            state["bridge"]["photo"] = photo
            applied = photo["confirmed"] and photo["passability"] in ("PASSABLE", "COLLAPSED")
            if applied:
                state["bridge"].update(status=photo["passability"], source=photo["source"], updated_at=now)
            record(db, run, now, "Bridge photo received",
                   "Exercise evidence updated Bridge-X." if applied else "Photo recorded for coordinator review.",
                   {"photo": photo, "applied": applied})
            revision = save_state(db, run, revision, state)
            return jsonify(public_state(db, run, revision, state, now))

    @app.get("/api/photo/<int:ident>")
    def photo(ident):
        with session_database() as db:
            row = db.execute("SELECT content, media_type FROM photo WHERE id = ?", (ident,)).fetchone()
        if row is None:
            raise DrillError("Photo not found.", 404)
        return Response(row["content"], mimetype=row["media_type"])

    return app


app = create_app()


if __name__ == "__main__":
    app.run(host=os.environ.get("HOST", "127.0.0.1"), port=int(os.environ.get("PORT", "8000")))
