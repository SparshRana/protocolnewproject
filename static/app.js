"use strict";

const $ = (id) => document.getElementById(id);
const escaped = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[character]);
const displayTime = new Intl.DateTimeFormat(undefined, {hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"});
const timestamp = (seconds) => displayTime.format(seconds * 1000);
let state = null;
let selection = {kind: "incident", id: "INC-01"};
let focusId = "INC-01";
let forcedTeam = "Boat-1";
let mapMode = "best";
let serverDifference = 0;
let requestActive = false;
let decision = null;
let toastTimer;
let scoutTimer;
let refreshActive = false;
let stage = new URLSearchParams(window.location.search).get("view") === "3d" ? "access" : "reports";
let pickReturnStage = "reports";
if (stage === "access") selection = {kind:"bridge",id:"Bridge-X"};
const workflow = ["reports", "access", "assign", "track"];
let rehearsalReviewedRun = null;

const drillMap = window.createDrillMap(selectEvidence, pickCoordinates);

function timeLeft(seconds) {
  const total = Math.max(0, Math.ceil(seconds));
  return String(Math.floor(total / 60)).padStart(2, "0") + ":" + String(total % 60).padStart(2, "0");
}

function now() {
  return Date.now() / 1000 + serverDifference;
}

function checkInText(seconds) { return seconds <= 0 ? "Due now" : timeLeft(seconds); }

function countdown(deadline) {
  return deadline === null || deadline === undefined
    ? '<span class="unknown">UNKNOWN</span>'
    : `<span class="countdown" data-deadline="${deadline}">${checkInText(deadline - now())}</span>`;
}

function updateClocks() {
  for (const clock of document.querySelectorAll("[data-deadline]")) {
    clock.textContent = checkInText(Number(clock.dataset.deadline) - now());
  }
}

function countText(count) {
  if (!count) return "UNKNOWN";
  return count.min === count.max ? String(count.min) : `${count.min}–${count.max}`;
}

function incidentById(id) {
  return state?.incidents.find((incident) => incident.id === id);
}

function teamById(id) {
  return state?.plans.teams.find((team) => team.id === id);
}

function flash(message, error = false) {
  const toast = $("toast");
  toast.hidden = false;
  toast.classList.toggle("error", error);
  toast.textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, error ? 6500 : 3400);
}

async function requestJson(url, options) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error || "The drill could not complete that action.");
    error.status = response.status;
    throw error;
  }
  return data;
}

function displayState(snapshot, restore = false) {
  if (state && (snapshot.run < state.run || (snapshot.run === state.run && snapshot.revision < state.revision))) return;
  const newDrill = restore || (state && snapshot.run !== state.run);
  state = snapshot;
  serverDifference = state.now - Date.now() / 1000;
  if (newDrill) {
    stage = "reports";
    selection = {kind: "incident", id: "INC-01"};
    focusId = "INC-01";
    forcedTeam = "Boat-1";
    mapMode = "best";
  }
  if (snapshot.created_incident) {
    selection = {kind: "incident", id: snapshot.created_incident};
    focusId = snapshot.created_incident;
  }
  if (selection.kind === "incident" && !incidentById(selection.id)) {
    selection = {kind: "incident", id: state.incidents[0]?.id};
  }
  draw();
  if (newDrill) drillMap.fit();
  if (snapshot.created_incident) drillMap.focus(incidentById(snapshot.created_incident));

  clearTimeout(scoutTimer);
  const due = Object.values(state.scouting).map((task) => task.due_at);
  if (due.length) {
    scoutTimer = setTimeout(() => refresh(true), Math.max(180, (Math.min(...due) - now()) * 1000 + 90));
  }
}

async function refresh(force = false) {
  if (refreshActive || (requestActive && !force)) return;
  refreshActive = true;
  try {
    const snapshot = await requestJson("/api/state");
    if (force || !state || snapshot.run !== state.run || snapshot.revision !== state.revision) {
      displayState(snapshot);
    } else {
      serverDifference = snapshot.now - Date.now() / 1000;
    }
  } catch (error) {
    flash(messageFor(error), true);
  } finally {
    refreshActive = false;
  }
}

function messageFor(error) {
  return error.status ? error.message : "Could not reach the local drill server.";
}

async function mutate(action, values = {}, message = "", fromDecision = false) {
  if (!state || requestActive) return false;
  requestActive = true;
  try {
    const result = await requestJson("/api/action", {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({run: state.run, revision: state.revision, ...values, action}),
    });
    if (fromDecision) $("decision-dialog").close();
    displayState(result, action === "reset");
    if (message) flash(message);
    return true;
  } catch (error) {
    if (error.status === 409) {
      if (fromDecision) $("decision-dialog").close();
      await refresh(true);
    }
    flash(messageFor(error), true);
    return false;
  } finally {
    requestActive = false;
  }
}

function renderMetrics() {
  const m = state.metrics;
  const difference = m.nearest_uncovered - m.coordinated_uncovered;
  const rate = m.reports ? Math.round(100 * m.duplicates / m.reports) : 0;
  const accuracy = m.triage_total ? Math.round(100 * m.triage_correct / m.triage_total) : null;
  const assign = m.mean_assign_seconds === null ? "Pending" : timeLeft(m.mean_assign_seconds);
  $("metrics").innerHTML = `
    <article class="metric">
      <p class="label">Incidents without a team</p>
      <p class="metric-main"><span>${m.nearest_uncovered}</span><span class="arrow">→</span><span class="good">${m.coordinated_uncovered}</span></p>
      <p class="metric-note">Closest team first → recommended ${difference > 0 ? `<em>· ${difference} fewer</em>` : ""}</p>
    </article>
    <article class="metric">
      <p class="label">Average time to assign</p>
      <p class="metric-main">${assign}</p>
      <p class="metric-note">${m.assignments ? `${m.assignments} recorded first approval${m.assignments === 1 ? "" : "s"}` : "Measured from intake to approval"}</p>
    </article>
    <article class="metric">
      <p class="label">Reports combined</p>
      <p class="metric-main">${rate}%</p>
      <p class="metric-note">${m.duplicates} of ${m.reports} raw reports consolidated</p>
    </article>
    <article class="metric">
      <p class="label">Priority check</p>
      <p class="metric-main">${accuracy === null ? "—" : accuracy + "%"}</p>
      <p class="metric-note">${m.triage_correct} of ${m.triage_total} drill priorities matched</p>
    </article>`;
  $("metrics").setAttribute("aria-busy", "false");
}

function badge(level) {
  return `<span class="risk-tag ${level.toLowerCase()}">${escaped(level)}</span>`;
}

function renderQueue() {
  const ordered = [...state.incidents].sort((a, b) =>
    Number(a.review_duplicate) - Number(b.review_duplicate)
      || Number(a.status === "Resolved") - Number(b.status === "Resolved")
      || b.summary.urgency_score - a.summary.urgency_score
      || a.id.localeCompare(b.id));
  const active = ordered.filter((incident) => !incident.review_duplicate && incident.status !== "Resolved").length;
  $("queue-count").textContent = active + " active";
  $("queue").innerHTML = ordered.map((incident) => {
    const current = incident.id === selection.id && selection.kind === "incident";
    const details = incident.summary;
    const stage = incident.review_duplicate ? "Review possible duplicate" : incident.status === "Unassigned"
      ? (incident.lat === null ? "Location unknown" : `Urgency ${details.urgency_score}`) : incident.status;
    const warning = incident.status === "Resolved" || incident.review_duplicate ? ""
      : details.verify_now ? "Urgent · needs verification" : "";
    return `<button type="button" class="queue-card ${details.level.toLowerCase()} ${incident.review_duplicate ? "review-queue" : ""}
      ${current ? "selected" : ""} ${incident.status === "Resolved" ? "resolved" : ""}" data-action="select" data-kind="incident"
      data-id="${incident.id}" aria-pressed="${current}">
      <span class="queue-top"><span class="id">${incident.alias ? "INCIDENT " + incident.alias : incident.id}</span>${incident.review_duplicate ? '<span class="risk-tag copy-tag">Possible copy</span>' : badge(details.level)}</span>
      <strong>${escaped(incident.title)}</strong>
      <span class="queue-bottom"><span>${escaped(stage)}</span>${incident.deadline && incident.status !== "Resolved" ? countdown(incident.deadline) : ""}</span>
      ${warning ? `<span class="queue-note">${warning}</span>` : ""}
    </button>`;
  }).join("") || '<p class="empty">No incidents to review.</p>';
}

function renderBridge() {
  const b = state.bridge;
  const pending = Boolean(state.scouting[b.id]);
  $("bridge").innerHTML = `
    <div class="bridge-info">
      <button type="button" class="bridge-name" data-action="select" data-kind="bridge" data-id="Bridge-X"><span class="diamond">◇</span> Bridge-X</button>
      <div class="bridge-select" aria-label="Bridge-X status">
        ${["UNKNOWN", "PASSABLE", "COLLAPSED"].map((status) =>
          `<button type="button" class="${status.toLowerCase()}" aria-pressed="${status === b.status}" data-action="bridge" data-status="${status}">${status}</button>`
        ).join("")}
      </div>
    </div>
    <div class="bridge-actions"><button type="button" class="button mini bridge-scout" data-action="scout" data-target="Bridge-X"
      ${pending ? "disabled" : ""}>${pending ? "Scout checking…" : "Check bridge photo"}</button></div>`;
}

function planningView() {
  const keys = Object.keys(state.plans.options);
  if (!keys.includes(focusId) && keys.length) focusId = keys[0];
  const options = state.plans.options[focusId] || [];
  if (!options.some((option) => option.eligible && option.team === forcedTeam)) {
    forcedTeam = options.find((option) => option.eligible)?.team || null;
  }
  const forced = state.plans.forced[focusId]?.[forcedTeam];
  const focusIncident = incidentById(focusId);
  const place = focusIncident?.alias === "A" ? "the school" : focusIncident?.alias === "B" ? "the rooftop" : focusIncident?.title;
  return {
    keys, options, forced, chosen: forced || state.plans.nearest, ideal: state.plans.coordinated,
    title: forced ? `If ${forcedTeam} goes to ${place || "this incident"}`
      : "Closest team first",
  };
}

function newAssignments(plan) {
  return plan.items.filter((item) => item.team && !item.prior && item.eta !== null);
}

function planLabel(plan) {
  const parts = [];
  if (plan.uncovered) parts.push(plan.uncovered + " waiting");
  if (plan.late) parts.push(plan.late + " after escalation");
  return parts.join(" · ") || "All covered";
}

function planCard(title, plan, style = "") {
  return `<article class="plan ${style}">
    <div class="plan-head">
      <h3>${escaped(title)}</h3><span class="plan-summary ${plan.uncovered || plan.late ? "waiting" : ""}">${planLabel(plan)}</span>
    </div>
    <ul class="plan-items">${plan.items.map((item) => {
      const arrived = item.eta !== null && item.status === "Covered";
      const row = arrived ? `${escaped(item.team)} · ${item.eta}m ${item.prior ? "committed" : "ETA"}`
        : item.eta !== null ? `${escaped(item.team)} · ${item.eta}m · late` : item.status;
      return `<li class="plan-item">
        <strong title="${escaped(item.title)}">${item.alias ? item.alias + " · " : ""}${escaped(item.title)}</strong>
        <span class="assignment ${arrived ? "" : "waiting"}" title="${escaped(item.reason)}">${row}</span>
        ${arrived ? "" : `<span class="clock-note">Check-in · ${countdown(item.deadline)}</span>`}
      </li>`;
    }).join("") || '<li class="plan-item">No active incidents.</li>'}</ul>
  </article>`;
}

function renderDispatch(view) {
  const waiting = view.chosen.items.filter((item) => item.eta === null);
  const delayed = view.chosen.items.filter((item) => item.eta !== null && item.status !== "Covered");
  const same = view.chosen.confirmation === view.ideal.confirmation;
  if (same) mapMode = "best";
  const difference = view.chosen.uncovered - view.ideal.uncovered;
  const status = waiting.length ? {
    kind: "has-waiting",
    label: same ? "Waiting for a team" : "Waiting if you choose this plan",
    title: waiting.map((item) => item.title).join(", "),
    detail: difference > 0 ? (view.ideal.uncovered === 0 && view.ideal.late === 0 ? "The recommended plan gets a team to every active incident." : `The recommended plan reaches ${difference} more ${difference === 1 ? "incident" : "incidents"}.`)
      : waiting.length === 1 && waiting[0].deadline ? `Simulated check-in · ${countdown(waiting[0].deadline)}`
      : `${waiting.length} ${waiting.length === 1 ? "incident has" : "incidents have"} no team in this plan.`,
  } : delayed.length ? {
    kind: "has-waiting", label: "Arrival after the check-in window",
    title: delayed.map((item) => item.title).join(", "),
    detail: "Review the simulated arrival times before approving.",
  } : {
    kind: "has-coverage", label: view.chosen.items.length ? "Coverage" : "Exercise state",
    title: view.chosen.items.length ? "Everyone has a team" : "No active incidents",
    detail: view.chosen.items.length ? "Each active incident is covered in this preview." : "Reset the drill to start another round.",
  };
  const alternativeOpen = Boolean($("dispatch").querySelector(".dispatch-alternatives")?.open);
  $("dispatch").innerHTML = `
    <div class="dispatch-outcome ${status.kind}">
      <p class="label">${status.label}</p><strong>${escaped(status.title)}</strong><p>${status.detail}</p>
    </div>
    ${view.keys.length ? `<details class="dispatch-alternatives" ${alternativeOpen ? "open" : ""}><summary>Try a different assignment</summary><label class="focus-picker"><span class="label">Test a team for</span><select id="focus-incident">
      ${view.keys.map((id) => `<option value="${id}" ${id === focusId ? "selected" : ""}>${escaped(incidentById(id)?.title)}</option>`).join("")}
    </select></label>` : ""}
    ${view.options.length ? `<div class="rank-list">${view.options.map((option) => {
      const explanation = option.eligible ? `${option.capability} · ${option.distance_km} km away` : option.reason;
      return `<button type="button" class="rank-button" data-action="choose-team" data-team="${option.team}" aria-pressed="${option.team === forcedTeam}"
        ${option.eligible ? "" : "disabled"}>
        <span><strong>${option.team}</strong> <small>· ${escaped(explanation)}</small></span>
        <span class="eta ${option.eligible ? "" : "blocked"}">${option.eligible ? option.eta + " min" : "Unavailable"}</span>
      </button>`;
    }).join("")}</div>` : ""}
    ${view.keys.length ? "</details>" : ""}
    ${state.bridge_rehearsal.PASSABLE ? `<button type="button" class="rehearsal-link" data-action="open-rehearsal"><span><strong>Rehearse bridge outcomes</strong><small>Compare the same reports with the crossing open or blocked.</small></span><span aria-hidden="true">↗</span></button>` : ""}
    <div class="plans ${same ? "single-plan" : ""}">
      ${same ? "" : planCard(view.title,view.chosen)}${planCard("Recommended plan",view.ideal,"best")}
    </div>
    <div class="dispatch-actions ${same ? "single-action" : ""}">
      <button type="button" class="button primary" data-action="review" data-strategy="coordinated" ${newAssignments(view.ideal).length ? "" : "disabled"}>Approve recommended plan</button>
      ${same ? "" : `<button type="button" class="button secondary" data-action="review" data-strategy="forced" ${view.forced && newAssignments(view.forced).length ? "" : "disabled"}>Use this choice</button>`}
    </div>
    ${same ? "" : `<div class="map-controls">
      <span class="dispatch-note">Show routes</span>
      <button type="button" class="button mini" data-action="map-plan" data-plan="best" aria-pressed="${mapMode === "best"}">Coordinated</button>
      <button type="button" class="button mini" data-action="map-plan" data-plan="chosen" aria-pressed="${mapMode === "chosen"}">This choice</button>
    </div>`}`;
}

function renderGuide() {
  const pair = state.duplicates[0];
  const evidence = state.bridge.status !== "UNKNOWN";
  const comparison = rehearsalReviewedRun === state.run;
  const approved = state.audit.some((item) => ["Plan approved", "Override approved"].includes(item.action));
  const steps = [
    {title: "Review the incoming reports", done: !pair,
      note: "Read the school reports side by side before deciding whether they describe the same people.",
      action: `<button type="button" class="button mini" data-action="guide-evidence" data-kind="incident" data-id="${pair?.primary || "INC-01"}">Open school reports</button>`},
    {title: "Find out if the truck can cross", done: evidence,
      note: "Request the field photo. An open crossing lets the truck reach the school.",
      action: evidence ? '<button type="button" class="button mini" data-action="guide-evidence" data-kind="bridge" data-id="Bridge-X">See bridge evidence</button>'
        : '<button type="button" class="button mini" data-action="guide-scout">Request bridge photo</button>'},
    {title: "See who would be left waiting", done: comparison,
      note: "Try both bridge outcomes with the same reports. Look for the site with only one way in.",
      action: '<button type="button" class="button mini" data-action="open-rehearsal">Rehearse bridge outcomes</button>',
      available: Boolean(state.bridge_rehearsal.PASSABLE)},
    {title: "Make and track the decision", done: approved,
      note: "Open the plan, review the affected sites, then confirm who should go. Use each incident’s status to follow the response.",
      action: '<button type="button" class="button mini" data-action="guide-dispatch">Go to the dispatch desk</button>'},
  ];
  const firstOpen = steps.findIndex((step) => !step.done);
  $("guide-content").innerHTML = `
    <p>Work through the school and rooftop drill. The guide moves with your decisions.</p>
    <ol class="guide-steps">${steps.map((item,index) => `
      <li class="guide-step ${index === firstOpen ? "current" : ""}" ${index === firstOpen ? 'aria-current="step"' : ""}>
        <span class="guide-marker">${index + 1}</span>
        <div><h3>${item.title}</h3><p>${item.note}</p>${item.available === false ? "" : item.action}</div>
        <span class="guide-state">${item.done ? "Done" : index === firstOpen ? "Next" : ""}</span>
      </li>`).join("")}</ol>`;
}

function openGuide() {
  if (!state) return;
  renderGuide();
  if (!$("guide-dialog").open) $("guide-dialog").showModal();
}

function openRehearsal() {
  const open = state.bridge_rehearsal.PASSABLE;
  const closed = state.bridge_rehearsal.COLLAPSED;
  if (!open || !closed) return;
  if ($("guide-dialog").open) $("guide-dialog").close();
  rehearsalReviewedRun = state.run;
  const delta = closed.uncovered - open.uncovered;
  $("rehearsal-content").innerHTML = `
    <p>How would one change at Bridge-X affect the dispatch? Both plans use your current reports and team availability.</p>
    <div class="plans rehearsal-plans">
      ${planCard("If the bridge is blocked",closed)}
      ${planCard("If the bridge is passable",open,"best")}
    </div>
    <p class="rehearsal-note"><strong>${delta > 0 ? `Opening the bridge gets a team to ${delta} more ${delta === 1 ? "site" : "sites"}.`
      : "Check who can arrive in time in each plan."}</strong> Live bridge status is still ${escaped(state.bridge.status.toLowerCase())}.</p>`;
  $("rehearsal-dialog").showModal();
}

function photoCard(photo) {
  if (!photo) return "";
  return `<figure class="photo-card">
    <a href="${escaped(photo.url)}" target="_blank" rel="noopener"><img src="${escaped(photo.url)}" alt="Synthetic field evidence"></a>
    <figcaption><span class="label">${escaped(photo.source)}</span>
      <p>Water depth <strong>${escaped(photo.depth)}</strong> · Passability <strong>${escaped(photo.passability)}</strong></p>
      <p>${escaped(photo.finding)}</p>
    </figcaption>
  </figure>`;
}

function field(value) {
  return value ? escaped(value) : '<span class="unknown">UNKNOWN</span>';
}

function reportCard(report) {
  return `<article class="data-box">
    <div class="report-meta">
      <span>${escaped(report.source)}</span><time>${timestamp(report.received_at)}</time>
      <span>${escaped(report.analysis.method)}</span><span>· Reported ${countText(report.analysis.headcount)}</span>
    </div>
    <div class="report-text">${escaped(report.text)}</div>
    ${photoCard(report.photo)}
  </article>`;
}

function duplicateReview(incident) {
  return state.duplicates.filter((pair) => pair.primary === incident.id || pair.duplicate === incident.id)
    .map((pair) => {
      const other = incidentById(pair.primary === incident.id ? pair.duplicate : pair.primary);
      return `<article class="data-box review-box">
        <h3>Potential duplicate · ${escaped(other?.title)}</h3>
        <p>${pair.distance_m} m apart · ${pair.similarity}% text match</p>
        ${other?.reports.length ? `<blockquote class="related-report">${escaped(other.reports[0].text)}</blockquote>` : ""}
        <div class="evidence-tools">
          <button type="button" class="button primary" data-action="merge" data-primary="${pair.primary}" data-duplicate="${pair.duplicate}">Combine reports</button>
          <button type="button" class="button quiet" data-action="separate" data-primary="${pair.primary}" data-duplicate="${pair.duplicate}">Keep separate</button>
        </div>
      </article>`;
    }).join("");
}

function incidentEvidence(incident) {
  const info = incident.summary;
  const scoutPending = Boolean(state.scouting[incident.id]);
  const canAdvance = incident.status === "Assigned" || incident.status === "In Progress";
  const nextStage = incident.status === "Assigned" ? "In Progress" : "Resolved";
  let interrupted = false;
  if (incident.assignment?.team === "Truck-1" && incident.access === "bridge-road" && state.bridge.status !== "PASSABLE") {
    interrupted = incident.status === "Assigned";
  }
  const maxPoints = {"Danger level": 60, "Affected population": 20, "Vulnerability": 20};
  return `<div class="panel-head"><div><div class="evidence-title"><h2 id="evidence-heading">${escaped(incident.title)}</h2>${badge(info.level)}</div>
    <p>${escaped(incident.id)} · ${incident.review_duplicate ? "Awaiting duplicate review" : escaped(incident.status)}
      ${incident.assignment ? " · " + escaped(incident.assignment.team) : ""}</p></div>
    ${incident.deadline && incident.status !== "Resolved" ? `<span class="count">Check-in · ${countdown(incident.deadline)}</span>` : ""}
  </div>
  <div class="evidence-wrap">
    <details class="evidence-body score-details"><summary>Urgency and confidence details</summary>
      <div class="data-box">
        <div class="axis"><strong>${info.urgency_score}</strong><span class="label">Urgency / 100</span></div>
        ${Object.entries(info.breakdown).map(([name, points]) => `<div class="score-row">
          <span>${name}</span><span class="track"><span style="width: ${100 * points / maxPoints[name]}%"></span></span>
          <span class="mono">${points}/${maxPoints[name]}</span></div>`).join("")}
      </div>
      <div class="data-box">
        <div class="axis confidence"><strong>${info.confidence}%</strong><span class="label">Information confidence</span></div>
        <p>Base ${info.confidence_base}%${info.fusion_bonus ? ` · +${info.fusion_bonus} points from independent corroboration` : ""}
          ${info.verification_bonus ? ` · +${info.verification_bonus} points from field verification` : ""}</p>
        ${info.verify_now ? '<p class="queue-note">VERIFY NOW (LOW CONFIDENCE)</p>' : ""}
      </div>
      <div class="data-box">
        <dl class="data-list">
          <dt>Category</dt><dd>${field(info.category === "UNKNOWN" ? null : info.category)}</dd>
          <dt>Reported people</dt><dd>${field(info.headcount && countText(info.headcount))} ${info.headcount_conflict ? '<span class="queue-note">Conflicting reports</span>' : ""}</dd>
          <dt>Vulnerability</dt><dd>${field(info.vulnerability.join(", "))}</dd>
          <dt>Urgency cues</dt><dd>${field(info.urgency.join(", "))}</dd>
          <dt>Access hazards</dt><dd>${field(info.hazards.join(", "))}</dd>
          <dt>Coordinates</dt><dd>${field(incident.lat === null ? null : incident.lat.toFixed(5) + ", " + incident.lng.toFixed(5))}</dd>
        </dl>
      </div>
    </details>
    <div class="evidence-body report-evidence">
      ${incident.status !== "Resolved" ? `<div class="evidence-tools">
        <button type="button" class="button secondary" data-action="scout" data-target="${incident.id}" ${scoutPending ? "disabled" : ""}>${scoutPending ? "Scout checking…" : "Request a field check"}</button>
        ${canAdvance ? `<button type="button" class="button primary" data-action="advance" data-id="${incident.id}" ${interrupted ? "disabled" : ""}>Mark ${nextStage}</button>
          <button type="button" class="button quiet" data-action="release" data-id="${incident.id}">Return to queue</button>` : ""}
      </div>` : ""}
      ${interrupted ? '<p class="impact">Truck-1’s approved route needs review after the change at Bridge-X.</p>' : ""}
      ${incident.reports.map(reportCard).join("")}
      ${duplicateReview(incident)}
    </div>
  </div>`;
}

function bridgeEvidence() {
  const bridge = state.bridge;
  let headline = "Confirming passability can change which teams are available.";
  if (bridge.status === "PASSABLE") headline = "Truck-1 can use the exercise crossing.";
  if (bridge.status === "COLLAPSED") headline = "Road access across the exercise crossing is blocked.";
  return `<div class="panel-head"><div><h2 id="evidence-heading">Bridge-X field evidence</h2>
    <p>${escaped(bridge.status)} · ${escaped(bridge.source)} · ${timestamp(bridge.updated_at)}</p></div></div>
    <div class="evidence-wrap">
      <div class="evidence-body"><div class="data-box">
        <h3>Crossing status</h3><p>${headline}</p>
        ${state.bridge_impact ? `<p>Passable leaves ${state.bridge_impact.PASSABLE} waiting. Collapsed leaves ${state.bridge_impact.COLLAPSED} waiting.</p>` : ""}
      </div>
      <button type="button" class="button secondary" data-action="scout" data-target="Bridge-X" ${state.scouting["Bridge-X"] ? "disabled" : ""}>
        ${state.scouting["Bridge-X"] ? "Scout checking…" : "Scout / field photo check"}</button></div>
      <div class="data-box"><h3>Photo analysis</h3>
        ${photoCard(bridge.photo) || '<p>Awaiting a simulated field photo.</p>'}
        <form id="bridge-photo-form" class="bridge-photo-form">
          <input type="file" name="photo" aria-label="Bridge field photo" required accept="image/jpeg,image/png,image/webp">
          <button type="submit" class="button mini">Analyze photo</button>
        </form>
        <p><a href="/static/fixtures/bridge-passable.jpg" download>Download the labeled exercise photo</a></p>
      </div>
    </div>`;
}

function teamEvidence(team) {
  const options = Object.entries(state.plans.options).flatMap(([id, available]) =>
    available.filter((option) => option.team === team.id).map((option) => ({...option, incident: incidentById(id)}))
  );
  return `<div class="panel-head"><div><h2 id="evidence-heading">${team.id}</h2>
    <p>${team.capability} · ${team.status}</p></div></div>
    <div class="evidence-wrap">
      <div class="data-box"><h3>Availability</h3>
        <p>${team.incident ? `Committed to ${escaped(incidentById(team.incident)?.title)}.` : escaped(team.status)}</p>
        ${!team.incident ? `<div class="evidence-tools"><button type="button" class="button mini" data-action="team"
          data-team="${team.id}" data-available="${!team.available}">${team.available ? "Mark out of service" : "Mark available"}</button></div>` : ""}
      </div>
      <div class="data-box"><h3>Incident fit</h3>
        ${options.map((option) => `<p>${escaped(option.incident?.title)} ·
          ${option.eligible ? "Eligible, " + option.eta + " min ETA" : escaped(option.reason)}</p>`).join("") || "<p>No unassigned incidents.</p>"}
      </div>
    </div>`;
}

function renderEvidence() {
  const incident = incidentById(selection.id);
  const team = teamById(selection.id);
  $("evidence").innerHTML = selection.kind === "bridge" ? bridgeEvidence() : selection.kind === "team" && team
    ? teamEvidence(team) : incident ? incidentEvidence(incident)
      : '<div class="panel-head"><h2 id="evidence-heading">Incident evidence</h2></div><p class="empty">Select an incident or map marker.</p>';
}

function renderAudit() {
  $("audit-count").textContent = state.audit.length;
  $("audit").innerHTML = state.audit.map((entry) => {
    const details = Object.keys(entry.details).length ? `<pre>${escaped(JSON.stringify(entry.details, null, 2))}</pre>` : "";
    return `<details class="audit-entry" data-event="${entry.id}">
      <summary><time>${timestamp(entry.at)}</time> <strong>${escaped(entry.action)}</strong></summary>
      <p>${escaped(entry.message)}</p>${details}
    </details>`;
  }).join("");
}

function drawPlanning() {
  const view = planningView();
  renderDispatch(view);
  $("map-caption").textContent = mapMode === "chosen" ? "Routes for your choice" : "Recommended routes shown";
  drillMap.render(state, selection, mapMode === "chosen" ? view.chosen : view.ideal);
}

const forwardButton = (target,text) => `<button type="button" class="button primary stage-next" data-action="workflow" data-stage="${target}">${text} <span aria-hidden="true">→</span></button>`;

function syncStage() {
  const workspace = $("workflow-workspace");
  workspace.dataset.stage = stage;
  const panels = {
    reports: ["queue-panel","evidence-panel"],
    access: ["map-panel","evidence-panel"],
    assign: ["dispatch-panel"],
    track: ["queue-panel","evidence-panel","audit-panel","metrics"],
  };
  for (const id of new Set(Object.values(panels).flat())) $(id).hidden = !panels[stage].includes(id);
  for (const button of document.querySelectorAll(".workflow-nav button")) {
    if (button.dataset.stage === stage) button.setAttribute("aria-current","step");
    else button.removeAttribute("aria-current");
  }
  $("stage-kicker").textContent = `Step ${workflow.indexOf(stage)+1} of 4 · Banyan district`;
  const next = $("next-step");
  if (!state) return;
  const bridgeStatus = state.bridge.status;
  const duplicate = state.duplicates[0];
  const pending = Boolean(state.scouting["Bridge-X"]);
  const completed = new Set([
    ...(!duplicate ? ["reports"] : []),
    ...(bridgeStatus !== "UNKNOWN" ? ["access"] : []),
    ...(state.audit.some(item => ["Plan approved","Override approved"].includes(item.action)) ? ["assign"] : []),
  ]);
  for (const button of document.querySelectorAll(".workflow-nav button")) {
    const done = completed.has(button.dataset.stage);
    const circle = button.firstElementChild;
    circle.textContent = done ? "✓" : String(workflow.indexOf(button.dataset.stage)+1);
    circle.setAttribute("aria-hidden","true");
    button.classList.toggle("step-done",done);
  }
  const context = {
    reports: ["Review incoming reports",duplicate ? "Two reports may describe the same incident. Check the evidence and decide whether to combine them." : "Continue to the bridge to check which teams can reach the incidents.",duplicate ? "" : forwardButton("access","Continue to the bridge")],
    access: ["Can the truck cross?",bridgeStatus === "UNKNOWN" ? "The crossing is unconfirmed. A field photo can tell you whether the truck can reach the school." : bridgeStatus === "PASSABLE" ? "The bridge is passable. The truck can reach the school, freeing the boat for the rooftop." : "The bridge is blocked. The truck cannot reach the school by this route.",bridgeStatus === "UNKNOWN" ? `<button type="button" class="button primary stage-next" data-action="scout" data-target="Bridge-X" ${pending ? "disabled" : ""}>${pending ? "Waiting for the scout…" : "Request bridge photo"}</button>` : forwardButton("assign","Compare dispatch plans")],
    assign: ["Assign the rescue teams","Check who will receive help and who will wait, then review the plan before confirming dispatch.",""],
    track: ["Track the response","Select an incident to update its status. Review past actions in the decision history.",""],
  }[stage];
  $("stage-title").textContent = context[0];
  $("situation-line").textContent = context[1];
  next.innerHTML = context[2];
}

function showStage(target,{focus = true, keepEvidence = false} = {}) {
  if (!workflow.includes(target)) return;
  stage = target;
  if (!keepEvidence && state) {
    if (target === "access") selection = {kind:"bridge",id:"Bridge-X"};
    if (target === "reports" || target === "track") {
      const incident = target === "track"
        ? state.incidents.find(i => ["Assigned","In Progress"].includes(i.status))
        : incidentById(state.duplicates[0]?.primary);
      if (incident || selection.kind !== "incident") selection = {kind:"incident",id:incident?.id || state.incidents[0]?.id};
    }
  }
  syncStage();
  if (state) { renderQueue(); renderEvidence(); drawPlanning(); }
  if (focus) {
    const title = $("stage-title");
    title.setAttribute("tabindex","-1");
    title.focus({preventScroll:true});
    window.scrollTo(0,0);
  }
}

function draw() {
  syncStage();
  renderMetrics();
  renderQueue();
  renderBridge();
  drawPlanning();
  renderEvidence();
  renderAudit();
  if ($("guide-dialog").open) renderGuide();
}

function selectEvidence(kind, id, fromMap = false) {
  if (!state) return;
  selection = {kind, id};
  if (kind === "incident" && Object.hasOwn(state.plans.options, id)) focusId = id;
  renderQueue();
  drawPlanning();
  renderEvidence();
  if (kind === "incident") drillMap.focus(incidentById(id));
  if (fromMap) {
    if ($("district-dialog").open) $("district-dialog").close();
    revealEvidence();
  }
}

function revealEvidence() {
  $("evidence-panel").scrollIntoView({block: "start"});
  const heading = $("evidence-heading");
  heading.setAttribute("tabindex", "-1");
  heading.focus({preventScroll: true});
}

function reviewPlan(strategy) {
  if (requestActive) return;
  const view = planningView();
  const plan = strategy === "forced" ? view.forced : view.ideal;
  if (!plan || !newAssignments(plan).length) return;
  decision = {
    strategy, incident: focusId, team: forcedTeam, confirmation: plan.confirmation, run: state.run, revision: state.revision,
  };
  const override = strategy === "forced";
  $("decision-heading").textContent = override ? "Review coordinator override" : "Review coordinated dispatch";
  $("decision-content").innerHTML = `
    <div class="dialog-body">
      <p>Review who will receive a team and who would wait before confirming.</p>
      <div class="confirm-plan">${planCard(override ? view.title : "Recommended plan", plan, override ? "" : "best")}</div>
      ${override ? `<div class="reason-tags" aria-label="Override reason">${state.override_reasons.map((reason) =>
        `<button type="button" class="button mini" data-action="reason" data-reason="${escaped(reason)}" aria-pressed="false">${escaped(reason)}</button>`
      ).join("")}</div>` : ""}
    </div>
    <div class="dialog-actions">
      <button type="button" class="button quiet" data-close="decision-dialog">Cancel</button>
      <button type="button" class="button primary" data-action="confirm-plan" id="confirm-plan" ${override ? "disabled" : ""}>
        ${override ? "Confirm override" : "Confirm dispatch"}</button>
    </div>`;
  $("decision-dialog").showModal();
}

function resetDialog() {
  $("decision-heading").textContent = "Reset the judge drill?";
  $("decision-content").innerHTML = '<div class="dialog-body"><p>Start a fresh school-and-rooftop scenario. The previous run stays in the database audit.</p></div>'
    + '<div class="dialog-actions"><button type="button" class="button quiet" data-close="decision-dialog">Cancel</button>'
    + '<button type="button" class="button primary" data-action="confirm-reset">Reset drill</button></div>';
  $("decision-dialog").showModal();
}

function pickCoordinates(lat, lng) {
  $("intake-form").elements.lat.value = lat.toFixed(5);
  $("intake-form").elements.lng.value = lng.toFixed(5);
  drillMap.setPicking(false);
  showStage(pickReturnStage,{focus:false});
  $("intake-dialog").showModal();
}

$("new-report").addEventListener("click", () => {
  if (!state || requestActive) return;
  $("intake-error").hidden = true;
  $("intake-dialog").showModal();
});
$("reset-button").addEventListener("click", () => { if (state && !requestActive) resetDialog(); });
$("pick-location").addEventListener("click", () => {
  $("intake-dialog").close();
  if ($("district-dialog").open) $("district-dialog").close();
  pickReturnStage = stage;
  showStage("access",{focus:false});
  drillMap.setPicking(true);
  $("map-heading").scrollIntoView({block: "nearest", behavior: "smooth"});
});
$("cancel-map-pick").addEventListener("click", () => {
  drillMap.setPicking(false);
  showStage(pickReturnStage,{focus:false});
  $("intake-dialog").showModal();
});
$("map-fit").addEventListener("click", () => drillMap.fit());
const modelStage = $("district-model");
const expandedDistrict = $("district-dialog");
const districtPanel = $("map-panel");
const inlineDistrict = document.createComment("District viewer position");
districtPanel.before(inlineDistrict);
$("expand-district").addEventListener("click", () => {
  if (expandedDistrict.open) {
    expandedDistrict.close();
  } else {
    expandedDistrict.append(districtPanel);
    $("expand-district").textContent = "Close expanded view";
    expandedDistrict.showModal();
  }
});
expandedDistrict.addEventListener("close", () => {
  inlineDistrict.after(districtPanel);
  $("expand-district").textContent = "Expand view";
  if (!districtPanel.hidden && !document.activeElement.closest("#evidence-panel")) $("expand-district").focus({preventScroll:true});
});
$("zoom-in").addEventListener("click", () => drillMap.zoom(1));
$("zoom-out").addEventListener("click", () => drillMap.zoom(-1));
const landmarkButtons = [...document.querySelectorAll("[data-landmark]")];
landmarkButtons.forEach(button => button.addEventListener("click", () => drillMap.inspect(button.dataset.landmark)));
modelStage.addEventListener("district-camera", event => {
  const {zoom,landmark} = event.detail;
  $("zoom-percent").value = Math.round(zoom * 100) + "%";
  $("zoom-in").disabled = zoom >= 4.599;
  $("zoom-out").disabled = zoom <= .861;
  landmarkButtons.forEach(button => button.setAttribute("aria-pressed",String(button.dataset.landmark === landmark)));
});
$("rotate-left").addEventListener("click", () => drillMap.rotate(-1));
$("rotate-right").addEventListener("click", () => drillMap.rotate(1));

for (const [id, toggle] of [["hotspots", drillMap.setHotspots], ["osm", drillMap.setOsm]]) {
  $(id).addEventListener("click", () => {
    const enabled = $(id).getAttribute("aria-pressed") !== "true";
    $(id).setAttribute("aria-pressed", String(enabled));
    toggle(enabled);
  });
}

document.addEventListener("change", (event) => {
  if (event.target.id === "focus-incident") selectEvidence("incident", event.target.value);
});

document.addEventListener("click", async (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  if (button.dataset.close) {
    $(button.dataset.close).close();
    return;
  }
  if (!state || button.disabled) return;
  const {action, id, status, kind, target, team, primary, duplicate, strategy, preset, reason, plan, available, stage: pageStage} = button.dataset;
  switch (action) {
    case "workflow": showStage(pageStage); break;
    case "select": selectEvidence(kind, id); break;
    case "open-guide": openGuide(); break;
    case "open-rehearsal": openRehearsal(); break;
    case "guide-evidence":
      $("guide-dialog").close();
      showStage(kind === "incident" ? "reports" : "access");
      selectEvidence(kind,id);
      revealEvidence();
      break;
    case "guide-scout":
      $("guide-dialog").close();
      showStage("access");
      await mutate("scout", {target:"Bridge-X"}, "Simulated scout check requested.");
      break;
    case "guide-dispatch":
      $("guide-dialog").close();
      showStage("assign");
      break;
    case "next-step":
      selectEvidence(kind, id);
      revealEvidence();
      break;
    case "choose-team": forcedTeam = team; drawPlanning(); break;
    case "map-plan": mapMode = plan; showStage("access",{keepEvidence:true}); break;
    case "review": reviewPlan(strategy); break;
    case "bridge": await mutate("bridge", {status}, "Bridge evidence and plans updated."); break;
    case "scout": await mutate("scout", {target}, "Simulated scout check requested."); break;
    case "merge": {
      const merged = await mutate("merge", {primary, duplicate}, "Reports combined. Original evidence retained.");
      if (merged && primary === "INC-01" && state.bridge_impact) {
        $("next-step").scrollIntoView({block: "nearest"});
        $("next-step").querySelector("button")?.focus({preventScroll: true});
      }
      break;
    }
    case "separate": await mutate("separate", {primary, duplicate}, "Reports retained as separate incidents."); break;
    case "preset": await mutate("preset", {preset}, "Simulated intake added to the queue."); break;
    case "team": await mutate("team", {team, available: available === "true"}, "Team availability updated."); break;
    case "advance": await mutate("advance", {incident: id}, "Response status recorded."); break;
    case "release": await mutate("release", {incident: id}, "Incident returned to the queue."); break;
    case "reason":
      decision.reason = reason;
      for (const option of $("decision-content").querySelectorAll("[data-action=reason]")) {
        option.setAttribute("aria-pressed", String(option === button));
      }
      $("confirm-plan").disabled = false;
      break;
    case "confirm-plan": if (await mutate("approve", {...decision}, "Coordinator approval recorded.", true)) showStage("track"); break;
    case "confirm-reset": if (await mutate("reset", {}, "Fresh judge drill ready.", true)) showStage("reports"); break;
  }
});

document.addEventListener("submit", async (event) => {
  const form = event.target;
  if (form.id !== "intake-form" && form.id !== "bridge-photo-form") return;
  event.preventDefault();
  if (requestActive || !state) return;
  requestActive = true;
  const intake = form.id === "intake-form";
  const submit = form.querySelector("[type=submit]");
  submit.disabled = true;
  const data = new FormData(form);
  data.set("run", state.run);
  data.set("revision", state.revision);
  try {
    const result = await requestJson(intake ? "/api/report" : "/api/bridge-photo", {method: "POST", body: data});
    form.reset();
    if (intake) {
      $("intake-dialog").close();
      $("intake-error").hidden = true;
    }
    displayState(result);
    flash(intake ? "Report analyzed and saved." : "Bridge photo analysis recorded.");
  } catch (error) {
    if (error.status === 409) await refresh(true);
    if (intake) {
      $("intake-error").textContent = messageFor(error);
      $("intake-error").hidden = false;
    } else {
      flash(messageFor(error), true);
    }
  } finally {
    requestActive = false;
    submit.disabled = false;
  }
});

refresh(true);
setInterval(updateClocks, 1000);
setInterval(() => {
  if (document.visibilityState === "visible" && !$("intake-dialog").open && !$("decision-dialog").open && !document.querySelector("#bridge-photo-form input")?.files.length) {
    refresh();
  }
}, 60000);
