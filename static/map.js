"use strict";

function createFlatDrillMap(select, pick) {
  const map = L.map("map", {minZoom: 3, maxZoom: 19, zoomSnap: .25, zoomDelta: .5});
  const point = ([x, y]) => [23.039 + y * .00014, 72.510 + x * .00029];
  const exerciseBounds = L.latLngBounds(point([6, 2]), point([92, 94]));
  map.fitBounds(exerciseBounds, {padding: [12, 12]});
  L.control.scale({position: "bottomleft", imperial: false, maxWidth: 85}).addTo(map);
  map.attributionControl.setPrefix("Fictional aerial imagery · Leaflet");

  const district = L.layerGroup().addTo(map);
  const overlay = L.layerGroup().addTo(map);
  const hotspots = L.layerGroup().addTo(map);
  const pins = L.layerGroup().addTo(map);
  const osm = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  });
  let state;
  let showHotspots = false;
  let showOsm = false;
  let picking = false;
  const background = document.getElementById("map");

  const imageBounds = [[23.0458 - 6.2/615,72.5232 - 10.6/820],[23.0458 + 6.2/615,72.5232 + 10.6/820]];
  L.imageOverlay("/static/fixtures/banyan-orthophoto.jpg", imageBounds, {alt:"Fictional aerial imagery of Banyan district"}).addTo(district);
  const bridgeSurface = L.polyline([[23.0457,72.52112],[23.0457,72.52472]], {
    color:"#c9baa0",weight:9,opacity:.94,interactive:false,lineCap:"butt",
  }).addTo(district);
  for (const [lat,lng,span,depth,fill] of [[23.0459,72.5272,.00088,.00054,"#a2694e"],[23.0501,72.5312,.00068,.00046,"#a99d86"]]) {
    L.rectangle([[lat-depth,lng-span],[lat+depth,lng+span]],{
      color:"#eee1bd",weight:1,fillColor:fill,fillOpacity:.93,interactive:false,
    }).addTo(district);
  }
  function riverLongitude(lat) {
    const z = (23.0458-lat)*615;
    return 72.5232+(-z*.27+.46*Math.sin(z*.67)-.3)/820;
  }

  function safe(value) {
    return String(value).replace(/[&<>"]/g, (character) => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"})[character]);
  }

  function marker(record, kind, classes, symbol, description, offset = [0, 12]) {
    const icon = L.divIcon({className: "map-object", iconSize: [30, 30], iconAnchor: [15, 15],
      html: '<div class="pin-icon ' + classes + '"><span>' + safe(symbol) + "</span></div>"});
    const pin = L.marker([record.lat, record.lng], {icon, title: description, alt: description})
      .addTo(pins);
    if (description) {
      pin.bindTooltip(safe(description), {permanent: true, direction: "bottom", offset,
        opacity: 1, className: "pin-label"});
    }
    pin.on("click", () => select(kind, record.id, true));
    return pin;
  }

  function drawClusters(incidents, selected) {
    const groups = new Map();
    for (const incident of incidents) {
      if (incident.lat === null) continue;
      const key = incident.lat.toFixed(4) + "," + incident.lng.toFixed(4);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(incident);
    }
    groups.forEach((group) => {
      const incident = group.find((item) => item.id === selected?.id) || group[0];
      const active = selected?.kind === "incident" && selected.id === incident.id;
      const limited = incident.review_duplicate && group.length === 1;
      const style = limited ? "duplicate" : (incident.status === "Resolved" ? "resolved" : incident.summary.level.toLowerCase());
      const title = group.length > 1 ? group.length + " nearby reports" : limited ? "" : incident.title;
      const symbol = group.length > 1 ? group.length : incident.alias || (limited ? "≈" : "!");
      marker(incident, "incident", style + (active ? " selected" : ""), symbol, title)
        .setZIndexOffset(limited ? -100 : 20);
    });
  }

  function drawHotspots() {
    hotspots.clearLayers();
    if (!showHotspots || !state) return;
    const active = state.incidents.filter((i) => i.lat !== null && i.status !== "Resolved" && !i.review_duplicate);
    for (const incident of active) {
      const density = active.filter((other) => Math.hypot(other.lat - incident.lat, other.lng - incident.lng) < .005).length;
      [1.5, 1, .6].forEach((scale, index) => {
        L.circle([incident.lat, incident.lng], {
          radius: (130 + 38 * Math.min(4, density) + incident.summary.urgency_score) * scale,
          fillColor: incident.summary.level === "Critical" ? "#fa795f" : "#eebe5a",
          fillOpacity: .08 + index * .04, stroke: false, interactive: false,
        }).addTo(hotspots);
      });
    }
    pins.eachLayer((pin) => pin.setZIndexOffset(pin.options.zIndexOffset ?? 0));
  }

  function drawRoutes(plan) {
    overlay.clearLayers();
    if (!state || !plan) return;
    for (const row of plan.items) {
      if (!row.team || row.eta === null) continue;
      const team = state.plans.teams.find((asset) => asset.id === row.team);
      const incident = state.incidents.find((item) => item.id === row.incident);
      if (!team || !incident || incident.lat === null) continue;
      const destination = [incident.lat, incident.lng];
      const crossing = [state.bridge.lat, state.bridge.lng];
      const isBoat = team.type === "boat";
      const bend = [incident.lat, riverLongitude(incident.lat)];
      const via = isBoat ? [crossing, bend] : incident.access === "bridge-road" ? [crossing] : [];
      L.polyline([[team.lat, team.lng], ...via, destination], {color: isBoat ? "#22684e" : "#965f25",
        weight: 2.4, opacity: .86, dashArray: "5 6", interactive: false}).addTo(overlay);
    }
  }

  function render(next, selected, plan) {
    state = next;
    bridgeSurface.setStyle({opacity: next.bridge.status === "COLLAPSED" ? 0 : .94});
    pins.clearLayers();
    drawHotspots();
    drawRoutes(plan);
    drawClusters(next.incidents, selected);
    const b = next.bridge;
    marker(b, "bridge", "bridge " + b.status.toLowerCase(), "◇", "Bridge-X", [-17, 12]).setZIndexOffset(150);
    for (const team of next.plans.teams) {
      const destination = team.incident && next.incidents.find((i) => i.id === team.incident);
      let position = team;
      if (destination?.status === "In Progress" && destination.lat !== null) {
        position = {...team, lat: (team.lat + destination.lat) / 2, lng: (team.lng + destination.lng) / 2};
      }
      const type = team.status === "Out of service" ? " down" : team.available ? "" : " busy";
      marker(position, "team", "team" + type, team.type === "boat" ? "≈" : "▤", team.id).setZIndexOffset(110);
    }
  }

  map.on("click", (event) => {
    if (picking) pick(event.latlng.lat, event.latlng.lng);
  });
  const resize = new ResizeObserver(() => map.invalidateSize({pan: false}));
  resize.observe(background);

  return {
    render,
    setHotspots(enabled) {
      showHotspots = enabled;
      drawHotspots();
    },
    setOsm(enabled) {
      showOsm = enabled;
      background.classList.toggle("osm-map", showOsm);
      if (showOsm) {
        map.removeLayer(district);
        osm.addTo(map);
      } else {
        map.removeLayer(osm);
        district.addTo(map);
        overlay.eachLayer((line) => line.bringToFront());
      }
    },
    setPicking(enabled) {
      picking = enabled;
      background.classList.toggle("picking", picking);
      document.getElementById("map-pick-notice").hidden = !picking;
    },
    fit() {
      if (!state) return map.fitBounds(exerciseBounds, {padding: [12, 12]});
      const bounds = L.latLngBounds(exerciseBounds.getSouthWest(), exerciseBounds.getNorthEast());
      state.incidents.filter((i) => i.lat !== null && Math.abs(i.lat - 23.0457) < .1 && Math.abs(i.lng - 72.5232) < .1)
        .forEach((i) => bounds.extend([i.lat, i.lng]));
      return map.fitBounds(bounds, {padding: [12, 12]});
    },
    focus(incident) {
      if (incident?.lat !== null && incident?.lat !== undefined && !map.getBounds().contains([incident.lat, incident.lng])) {
        map.panTo([incident.lat, incident.lng]);
      }
    },
  };
};

window.createDrillMap = function createDrillMap(select, pick) {
  const get = (id) => document.getElementById(id);
  const stage = get("district-model");
  const flatStage = get("map");
  const modelTab = get("view-model");
  const flatTab = get("view-flat");
  let model = null;
  let flat = null;
  let currentView = "model";
  let latest = null;
  let latestSelection = null;
  let latestPlan = null;
  let hot = false;
  let picking = false;
  let modelFailed = false;

  function updateView() {
    const showFlat = currentView === "flat";
    stage.hidden = showFlat;
    flatStage.hidden = !showFlat;
    modelTab.setAttribute("aria-pressed", String(!showFlat));
    flatTab.setAttribute("aria-pressed", String(showFlat));
    for (const id of ["rotate-left","rotate-right","model-zoom","landmark-controls"]) get(id).hidden = showFlat;
    get("osm").hidden = !showFlat;
    if (showFlat) {
      if (!flat) flat = createFlatDrillMap(select,pick);
      flat.setPicking(picking);
      flat.setHotspots(hot);
      flat.setOsm(get("osm").getAttribute("aria-pressed") === "true");
      if (latest) flat.render(latest,latestSelection,latestPlan);
      get("view-hint").textContent = modelFailed ? "3D is unavailable in this browser. Select a marker for evidence."
        : "Select a marker to read the evidence.";
    } else {
      if (latest && model) model.render(latest,latestSelection,latestPlan);
      model?.setPicking(picking);
      model?.refresh();
      get("view-hint").textContent = "Drag to orbit · Scroll or pinch to zoom · Select a label for evidence";
    }
    get("map-pick-notice").hidden = !picking;
  }

  modelTab.addEventListener("click", () => {
    if (modelFailed) return;
    currentView = "model";
    updateView();
  });
  flatTab.addEventListener("click", () => {
    currentView = "flat";
    updateView();
  });
  function modelUnavailable() {
    modelFailed = true;
    modelTab.disabled = true;
    currentView = "flat";
    updateView();
  }
  stage.addEventListener("webglcontextlost", (event) => {
    event.preventDefault();
    modelUnavailable();
  }, true);
  import("/static/district-scene.js").then(async ({createDistrictScene}) => {
    model = await createDistrictScene(stage,select,pick);
    get("model-loading").hidden = true;
    model.setHotspots(hot);
    updateView();
    stage.classList.add("is-ready");
  }).catch(modelUnavailable);

  return {
    render(snapshot, selection, plan) {
      latest = snapshot;
      latestSelection = selection;
      latestPlan = plan;
      if (currentView === "model") model?.render(snapshot,selection,plan);
      else flat?.render(snapshot,selection,plan);
    },
    setHotspots(enabled) {
      hot = enabled;
      model?.setHotspots(enabled);
      flat?.setHotspots(enabled);
    },
    setOsm(enabled) { flat?.setOsm(enabled); },
    setPicking(enabled) {
      picking = enabled;
      model?.setPicking(enabled);
      if (currentView === "flat") flat?.setPicking(enabled);
      get("map-pick-notice").hidden = !enabled;
    },
    fit() { if (currentView === "flat") flat?.fit(); else model?.fit(); },
    focus(incident) { if (currentView === "flat") flat?.focus(incident); },
    rotate(direction) { if (currentView === "model") model?.rotate(direction); },
    zoom(direction) { if (currentView === "model") model?.zoomBy(direction); },
    inspect(key) { if (currentView === "model") model?.focusLandmark(key); },
  };
};
