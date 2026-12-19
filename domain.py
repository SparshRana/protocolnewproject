"""Drill fixtures, evidence fusion and transparent dispatch comparisons."""

import itertools
import math
import re
from difflib import SequenceMatcher

from intelligence import extract


BRIDGE = {"id": "Bridge-X", "lat": 23.0457, "lng": 72.5232}
TEAMS = (
    {"id": "Boat-1", "capability": "Water rescue", "type": "boat", "lat": 23.0405, "lng": 72.5213},
    {"id": "Truck-1", "capability": "Road rescue", "type": "truck", "lat": 23.0462, "lng": 72.5135},
)
BRIDGE_STATES = ("UNKNOWN", "PASSABLE", "COLLAPSED")
OVERRIDE_REASONS = ("Immediate danger", "Field intel", "Access constraint", "Coordinator judgment")
BASELINE_ETAS = {
    ("INC-01", "Boat-1"): 4, ("INC-01", "Truck-1"): 6, ("INC-02", "Boat-1"): 8,
}
PRESETS = {
    "hinglish": {
        "text": "SOS pani tez badh rha hai. Sector 4 chhat pe 4 log phas gaye, ek buzurg. Boat only, jaldi.",
        "source": "Hinglish SMS",
        "lat": 23.05005, "lng": 72.5314,
    },
    "forward": {
        "text": "FWD FWD School flood at Banyan School. 35–40 students trapped upstairs. Water rising, flooded road. Children need evacuation.",
        "source": "WhatsApp forward",
        "lat": 23.0461, "lng": 72.5273,
    },
    "garbled": {
        "text": "pls hlp... pani chadh rha hai near East Bridge? pin 23.0??, 72.5??; can someone see us",
        "source": "Garbled SMS",
        "lat": None, "lng": None,
    },
}
NOISE = {"fwd", "forwarded", "sos", "at", "to", "the", "a", "are", "is", "one", "and"}


def make_report(text, source, now, lat=None, lng=None, independent=False, *,
                analysis=None, photo=None, verified=False):
    return {
        "text": text,
        "source": source,
        "received_at": now,
        "lat": lat,
        "lng": lng,
        "independent": independent,
        "verified": verified,
        "analysis": analysis if analysis is not None else extract(text),
        "photo": photo,
    }


def make_incident(number, title, report, *, access=None, window=None, truth=None, alias=None):
    analysis = report["analysis"]
    if access is None:
        access = "water-only" if "Water access only" in analysis["hazards"] else "road"
        if access == "road" and report["lng"] is not None and report["lng"] > BRIDGE["lng"]:
            access = "bridge-road"
    return {
        "id": f"INC-{number:02}",
        "alias": alias,
        "title": title,
        "reports": [report],
        "lat": report["lat"],
        "lng": report["lng"],
        "access": access,
        "deadline": report["received_at"] + 60 * window if window is not None else None,
        "window": window,
        "truth": truth,
        "status": "Unassigned",
        "merged_into": None,
        "review_duplicate": False,
        "assignment": None,
    }


def seed_drill(now):
    school = make_report(
        "School flood at Banyan School. 35–40 students trapped upstairs. Water rising, flooded road. Children need evacuation.",
        "School control room", now, 23.0459, 72.5272, True,
    )
    roof = make_report("water rising fast, 4 people on roof, elderly", "Unverified SMS", now, 23.0501, 72.5312)
    forwarded = make_report(
        "FWD: School flood at Banyan School. 35–40 students trapped upstairs. Water rising, flooded road. "
        "Children need evacuation. Parent at gate saw the same group, estimates 38–42 students.",
        "Forward + parent eyewitness note", now + 0.01, 23.0461, 72.5274, True,
    )
    candidate = make_incident(3, "School WhatsApp forward", forwarded, access="bridge-road")
    candidate["review_duplicate"] = True
    return {
        "incidents": [
            make_incident(1, "Banyan School flood", school, access="bridge-road", window=18, truth="Critical", alias="A"),
            make_incident(2, "Riverside rooftop SOS", roof, access="water-only", window=12, truth="Critical", alias="B"),
            candidate,
        ],
        "bridge": {"status": "UNKNOWN", "source": "Awaiting field check", "updated_at": now, "photo": None},
        "team_available": {team["id"]: True for team in TEAMS},
        "next_incident": 4,
        "scouting": {},
        "first_assignments": {},
        "dismissed_pairs": [],
    }


def active_incidents(state):
    return [incident for incident in state["incidents"] if not incident["merged_into"] and incident["status"] != "Resolved"]


def summary(incident):
    reports = incident["reports"]
    analyses = [report["analysis"] for report in reports]
    cues = {key: sorted({item for analysis in analyses for item in analysis[key]})
            for key in ("vulnerability", "urgency", "hazards")}
    counts = [analysis["headcount"] for analysis in analyses if analysis["headcount"] is not None]
    population = {"min": min(n["min"] for n in counts), "max": max(n["max"] for n in counts)} if counts else None
    category = next((analysis["category"] for analysis in analyses if analysis["category"] != "UNKNOWN"), "UNKNOWN")

    danger = 16 if category != "UNKNOWN" else 5
    if category == "Flood":
        danger = 28
    if "Rising water" in cues["hazards"] or "Immediate distress" in cues["urgency"]:
        danger = max(danger, 42)
    if {"Trapped", "Active collapse or fire", "Water rising fast"} & set(cues["urgency"]):
        danger = 58
    if "Rooftop exposure" in cues["urgency"] and "Rising water" in cues["hazards"]:
        danger = 60
    headcount = population["max"] if population else 0
    affected = min(20, math.ceil(3 * math.sqrt(headcount))) if headcount else 0
    vulnerability = min(20, sum({"Children": 15, "Older adults": 13, "Medical needs": 16}[cue]
                                for cue in cues["vulnerability"]))
    urgency = danger + affected + vulnerability
    level = "Critical" if danger >= 58 or urgency >= 72 else "High" if urgency >= 48 else "Review"

    def report_confidence(report):
        analysis = report["analysis"]
        return (16 + (8 if analysis["category"] != "UNKNOWN" else 0)
                + (8 if analysis["headcount"] else 0)
                + (9 if report["lat"] is not None else 0)
                + (19 if report["independent"] else 0))

    base = report_confidence(reports[0])
    sources = {report["source"] for report in reports if report["independent"]}
    fusion = 18 if len(sources) >= 2 else 0
    verified = 36 if any(report["verified"] for report in reports) else 0
    confidence = min(100, base + fusion + verified)
    return {
        "category": category,
        "headcount": population,
        "headcount_conflict": len({(n["min"], n["max"]) for n in counts}) > 1,
        **cues,
        "urgency_score": urgency,
        "level": level,
        "confidence": confidence,
        "confidence_base": base,
        "fusion_bonus": fusion,
        "verification_bonus": verified,
        "verify_now": level in {"Critical", "High"} and confidence < 55,
        "breakdown": {"Danger level": danger, "Affected population": affected, "Vulnerability": vulnerability},
    }


def distance_km(left, right):
    lat1, lat2 = math.radians(left["lat"]), math.radians(right["lat"])
    dlat = lat2 - lat1
    dlng = math.radians(right["lng"] - left["lng"])
    arc = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlng / 2) ** 2
    return 6371 * 2 * math.asin(math.sqrt(min(1, arc)))


def normalized_words(text):
    return [word for word in re.findall(r"[^\W\d_]+", text.casefold()) if word not in NOISE]


def duplicate_pairs(state):
    candidates = []
    located = [i for i in active_incidents(state) if i["lat"] is not None]
    for first, second in itertools.combinations(located, 2):
        if sorted((first["id"], second["id"])) in state["dismissed_pairs"]:
            continue
        if second["assignment"]:
            if first["assignment"]:
                continue
            first, second = second, first
        if first["alias"] is None and second["alias"] is not None and not first["assignment"]:
            continue
        km = distance_km(first, second)
        if km > 0.45:
            continue
        best = 0
        for left, right in itertools.product(first["reports"], second["reports"]):
            lw, rw = normalized_words(left["text"]), normalized_words(right["text"])
            if not lw or not rw:
                continue
            overlap = len(set(lw) & set(rw)) / min(len(set(lw)), len(set(rw)))
            sequence = SequenceMatcher(None, " ".join(lw), " ".join(rw), autojunk=False).ratio()
            best = max(best, 0.55 * sequence + 0.45 * overlap)
        if best >= 0.44:
            candidates.append({"primary": first["id"], "duplicate": second["id"], "distance_m": round(km * 1000),
                               "similarity": round(best * 100)})
    return sorted(candidates, key=lambda pair: (-pair["similarity"], pair["distance_m"]))


def team_status(state):
    assignments = {i["assignment"]["team"]: i for i in active_incidents(state) if i["assignment"]}
    return {
        team["id"]: {
            **team,
            "available": state["team_available"][team["id"]] and team["id"] not in assignments,
            "incident": assignments[team["id"]]["id"] if team["id"] in assignments else None,
            "status": assignments[team["id"]]["status"] if team["id"] in assignments else
            ("Available" if state["team_available"][team["id"]] else "Out of service"),
        }
        for team in TEAMS
    }


def resource_option(incident, team, bridge_status):
    reason = None
    if not team["available"]:
        reason = f"{team['id']} is already committed or unavailable."
    elif incident["lat"] is None:
        reason = "Location needs verification."
    elif distance_km(incident, BRIDGE) > 8:
        reason = "Location is outside the exercise map."
    elif team["type"] == "truck" and incident["access"] == "water-only":
        reason = "Rooftop is reachable by water only."
    elif team["type"] == "truck" and incident["access"] == "bridge-road" and bridge_status != "PASSABLE":
        reason = f"Road route is blocked by Bridge-X ({bridge_status.lower()})."
    elif team["type"] == "boat" and summary(incident)["category"] not in ("Flood", "UNKNOWN"):
        reason = "This incident needs a road-capable crew."
    km = distance_km(incident, team) if incident["lat"] is not None else None
    eta = None
    if reason is None:
        base_eta = BASELINE_ETAS.get((incident["id"], team["id"]))
        eta = base_eta if base_eta is not None else max(2, math.ceil(km * (4 if team["type"] == "boat" else 3) + 2))
    return {"team": team["id"], "eta": eta, "distance_km": round(km, 2) if km is not None else None,
            "capability": team["capability"], "eligible": reason is None, "reason": reason}


def summarize_plan(state, incidents, chosen, now):
    result = []
    for incident in incidents:
        ident = incident["id"]
        prior = incident["assignment"]
        option = chosen.get(ident)
        eta = option["eta"] if option else None
        team = option["team"] if option else None
        status = "Uncovered"
        detail = None
        if prior:
            team = prior["team"]
            eta = math.ceil(max(0, prior["at"] + prior["eta"] * 60 - now) / 60)
            if team == "Truck-1" and incident["access"] == "bridge-road" and state["bridge"]["status"] != "PASSABLE":
                status = "Route interrupted"
                detail = "The approved road route needs coordinator review."
                eta = None
        if eta is not None:
            status = "Covered"
            if incident["deadline"] is not None and now + eta * 60 > incident["deadline"]:
                status = "After escalation"
                detail = "Projected arrival falls after the exercise threshold."
        elif detail is None:
            detail = "Location unresolved." if incident["lat"] is None else (
                "No compatible team is available after these assignments."
            )
        result.append({"incident": ident, "title": incident["title"], "alias": incident["alias"],
                       "team": team, "eta": eta, "status": status, "reason": detail,
                       "deadline": incident["deadline"], "prior": bool(prior)})
    delays = [row["eta"] for row in result if row["eta"] is not None]
    return {
        "items": result,
        "assigned": len(delays),
        "uncovered": sum(row["eta"] is None for row in result),
        "late": sum(row["status"] == "After escalation" for row in result),
        "mean_eta": round(sum(delays) / len(delays), 1) if delays else None,
        "confirmation": "|".join(f"{row['incident']}:{row['team']}:{row['status']}" for row in result),
    }


def planning_context(state, now):
    teams = team_status(state)
    incidents = sorted((i for i in active_incidents(state) if not i["review_duplicate"]),
                       key=lambda i: (-summary(i)["urgency_score"], i["id"]))
    pending = [incident for incident in incidents if not incident["assignment"]]
    options = {
        incident["id"]: sorted(
            [resource_option(incident, team, state["bridge"]["status"]) for team in teams.values()],
            key=lambda option: (not option["eligible"], option["eta"] or math.inf, option["team"]),
        )
        for incident in pending
    }
    eligible = {ident: [option for option in ranks if option["eligible"]] for ident, ranks in options.items()}
    priorities = {incident["id"]: summary(incident)["urgency_score"] for incident in incidents}
    order = {ident: index for index, ident in enumerate(priorities)}

    def rank(plan):
        on_time = [item for item in plan["items"] if item["status"] == "Covered"]
        return (
            len(on_time),
            sum(priorities[item["incident"]] for item in on_time),
            plan["assigned"],
            -(plan["mean_eta"] or 0),
            tuple(-order[item["incident"]] for item in on_time),
        )

    team_choices = []
    for team in teams.values():
        if team["available"]:
            team_choices.append([None] + [(ident, option) for ident, ranks in eligible.items()
                                          for option in ranks if option["team"] == team["id"]])

    best = None
    forced = {ident: {} for ident in eligible}
    for combination in itertools.product(*team_choices):
        actual = [entry for entry in combination if entry is not None]
        selection = dict(actual)
        if len(selection) != len(actual):
            continue
        plan = summarize_plan(state, incidents, selection, now)
        score = rank(plan)
        if best is None or score > best[0]:
            best = (score, plan)
        for ident, option in selection.items():
            team_id = option["team"]
            current = forced[ident].get(team_id)
            if current is None or score > current[0]:
                forced[ident][team_id] = (score, plan)

    naive = {}
    used = set()
    for incident in pending:
        ident = incident["id"]
        for option in eligible[ident]:
            if option["team"] not in used:
                naive[ident] = option
                used.add(option["team"])
                break
    return {
        "options": options,
        "coordinated": best[1],
        "nearest": summarize_plan(state, incidents, naive, now),
        "forced": {ident: {team_id: result[1] for team_id, result in plans.items()} for ident, plans in forced.items()},
        "teams": list(teams.values()),
    }


def metrics(state, plans):
    retained = [i for i in state["incidents"] if not i["merged_into"]]
    counts = [len(i["reports"]) for i in retained]
    labeled = [i for i in retained if i["truth"] is not None]
    assign_times = list(state["first_assignments"].values())
    return {
        "nearest_uncovered": plans["nearest"]["uncovered"],
        "coordinated_uncovered": plans["coordinated"]["uncovered"],
        "reports": sum(counts),
        "duplicates": sum(n - 1 for n in counts),
        "triage_correct": sum(summary(i)["level"] == i["truth"] for i in labeled),
        "triage_total": len(labeled),
        "mean_assign_seconds": round(sum(assign_times) / len(assign_times)) if assign_times else None,
        "assignments": len(assign_times),
    }
