import * as THREE from "./vendor/three.module.min.js";
import {DISTRICT, buildDistrict, districtTextures, ground, matte, riverCenter, water, worldPoint} from "./district-model.js";

const INITIAL_YAW = 0.36;
const INITIAL_PITCH = 0.79;
const markerHeight = {A: 1.58, B: 1.81};
const up = new THREE.Vector3(0, 1, 0);
const dashGeometry = new THREE.CylinderGeometry(0.061, 0.061, 1, 8);
const hotspotGeometry = new THREE.RingGeometry(0.76, 0.88, 42);

const withinDistrict = ({x,z}) => Math.abs(x) <= DISTRICT.halfWidth && Math.abs(z) <= DISTRICT.halfDepth;
const choosePosition = (record, y) => {
  const position = worldPoint(record.lat, record.lng);
  return new THREE.Vector3(position.x,y,position.z);
};

function clearGroup(group) {
  for (const child of [...group.children]) {
    group.remove(child);
    if (child.isInstancedMesh) child.dispose();
  }
}

function traceRoute(container, route, waterRoute) {
  const curve = new THREE.CatmullRomCurve3(route, false, "centripetal");
  const total = curve.getLength();
  if (!Number.isFinite(total) || total < 0.12) return;
  const count = Math.ceil(total / 0.37);
  const dashes = new THREE.InstancedMesh(dashGeometry,matte(waterRoute ? 0x255d51 : 0x946237),count);
  const location = new THREE.Object3D();
  for (let index = 0; index < count; index++) {
    const a = curve.getPointAt(Math.min(1,(index + 0.14) / count));
    const b = curve.getPointAt(Math.min(1,(index + 0.76) / count));
    const direction = b.clone().sub(a);
    location.position.copy(a).lerp(b,0.5);
    location.quaternion.setFromUnitVectors(up,direction.clone().normalize());
    location.scale.set(1,direction.length(),1);
    location.updateMatrix();
    dashes.setMatrixAt(index,location.matrix);
  }
  dashes.instanceMatrix.needsUpdate = true;
  container.add(dashes);
}

export async function createDistrictScene(stage, select, onPick) {
  const renderer = new THREE.WebGLRenderer({antialias: true, alpha: false, powerPreference: "high-performance"});
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.65));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1.05;
  const canvas = renderer.domElement;
  canvas.className = "district-canvas";
  canvas.tabIndex = 0;
  canvas.setAttribute("aria-label","3D district. Arrow keys rotate, plus and minus zoom, Home resets.");

  stage.prepend(canvas);

  const labels = document.createElement("div");
  labels.className = "district-labels";
  stage.append(labels);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xefe6d5);
  const camera = new THREE.OrthographicCamera(-14,14,9,-9,0.1,120);
  const target = new THREE.Vector3(0,0,0);
  const sun = new THREE.DirectionalLight(0xfff4e8,1.75);
  sun.position.set(-12,19,9);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1536,1536);
  sun.shadow.camera.left = -16; sun.shadow.camera.right = 16;
  sun.shadow.camera.top = 14; sun.shadow.camera.bottom = -14;
  sun.shadow.camera.far = 55;
  sun.shadow.bias = -0.00022;
  sun.shadow.normalBias = 0.032;
  sun.shadow.radius = 2.8;
  scene.add(sun, new THREE.HemisphereLight(0xfff5e7,0xaab59e,1.65));

  const model = buildDistrict(scene,await districtTextures());
  const routes = new THREE.Group();
  const hotspotLayer = new THREE.Group();
  scene.add(routes,hotspotLayer);
  hotspotLayer.visible = false;

  const groundPlane = new THREE.Plane(new THREE.Vector3(0,1,0),-ground);
  const raycaster = new THREE.Raycaster();
  let yaw = INITIAL_YAW;
  let pitch = INITIAL_PITCH;
  let width = 0;
  let height = 0;
  let queued = false;
  let picking = false;
  const pointers = new Map();
  let zoom = 1;
  let landmark = "district";
  let points = [];
  let state = null;

  function schedule() {
    if (queued) return;
    queued = true;
    window.requestAnimationFrame(paint);
  }

  function paint() {
    queued = false;
    const w = stage.clientWidth;
    const h = stage.clientHeight;
    if (!w || !h || stage.hidden) return;
    if (w !== width || h !== height) {
      [width,height] = [w,h];
      renderer.setSize(w,h,false);
    }
    const aspect = w / h;
    const span = Math.max(15.4, (w < 600 ? 24.9 : 25.8) / aspect);
    const horizontal = span * aspect;
    camera.left = -horizontal / 2; camera.right = horizontal / 2;
    camera.top = span / 2; camera.bottom = -span / 2;
    camera.zoom = zoom;
    camera.updateProjectionMatrix();
    const distance = 32;
    camera.position.set(
      target.x + distance * Math.cos(pitch) * Math.sin(yaw),
      target.y + distance * Math.sin(pitch),
      target.z + distance * Math.cos(pitch) * Math.cos(yaw),
    );
    camera.lookAt(target);
    camera.updateMatrixWorld();
    renderer.render(scene,camera);

    for (const {node,position,offset} of points) {
      const clip = position.clone().project(camera);
      const x = (clip.x + 1) * w / 2 + offset[0];
      const y = (1 - clip.y) * h / 2 + offset[1];
      node.hidden = x < 0 || x > w || y < 0 || y > h || Math.abs(clip.z) > 1;
      node.style.left = Math.min(w - 48,Math.max(48,x)) + "px";
      node.style.top = Math.min(h - 12,Math.max(34,y)) + "px";
    }
  }

  function updateLabels(snapshot, selected, plan) {
    const old = new Map(points.map((point) => [point.key,point.node]));
    const next = [];
    const waiting = new Map(plan.items.map((item) => [item.incident,item]));
    function label(kind, id, shortName, title, symbol, position, status, offset) {
      const key = kind + ":" + id;
      const node = old.get(key) || document.createElement("button");
      if (!old.has(key)) {
        node.type = "button";
        const dot = document.createElement("span");
        const name = document.createElement("span");
        dot.className = "district-label-dot";
        node.append(dot,name);
        node.addEventListener("click",() => { if (!picking) select(kind,id,true); });
        labels.append(node);
      }
      const active = selected?.kind === kind && selected.id === id;
      node.className = "district-label " + kind + "-label " + status + (active ? " is-selected" : "");
      node.setAttribute("aria-pressed",String(active));
      node.setAttribute("aria-label",title);
      node.firstElementChild.textContent = symbol;
      node.lastElementChild.textContent = shortName;
      next.push({key,node,position,offset});
      old.delete(key);
    }
    snapshot.incidents.filter((i) => i.lat !== null && !i.review_duplicate).forEach((incident) => {
      const position = choosePosition(incident,markerHeight[incident.alias] || 1.10);
      if (!withinDistrict(position)) return;
      const item = waiting.get(incident.id);
      const status = incident.status === "Resolved" ? "is-resolved"
        : item?.status === "Uncovered" || item?.status === "After escalation" ? "is-waiting" : "";
      const short = incident.alias === "A" ? "School" : incident.alias === "B" ? "Rooftop" : incident.title;
      label("incident",incident.id,short + (status === "is-waiting" ? " · waiting" : ""),
        incident.title + (status === "is-waiting" ? " is waiting" : ""),
        incident.alias || "!",position,status,incident.alias === "B" ? [8,-5] : [0,-3]);
    });
    const bridge = snapshot.bridge;
    label("bridge",bridge.id,"Bridge-X","Bridge-X, " + bridge.status.toLowerCase(),"↔",
      choosePosition(bridge,1.03),bridge.status === "PASSABLE" ? "is-resolved" : bridge.status === "COLLAPSED" ? "is-waiting" : "",
      [-4,-4]);
    snapshot.plans.teams.forEach((team) => {
      const position = (team.type === "boat" ? model.boat : model.truck).position.clone();
      position.y += team.type === "boat" ? 0.49 : 0.87;
      label("team",team.id,team.id,team.id + ", " + team.status,team.type === "boat" ? "≈" : "▪",position,"",
        team.type === "boat" ? [0,3] : [0,0]);
    });
    old.forEach((node) => node.remove());
    points = next;
  }

  function updateRoutes(snapshot, plan) {
    clearGroup(routes);
    plan.items.forEach((row) => {
      if (!row.team || row.eta === null) return;
      const team = snapshot.plans.teams.find((unit) => unit.id === row.team);
      const incident = snapshot.incidents.find((item) => item.id === row.incident);
      if (!team || !incident || incident.lat === null) return;
      const destination = choosePosition(incident,ground + 0.19);
      if (!withinDistrict(destination)) return;
      const isBoat = team.type === "boat";
      const start = (isBoat ? model.boat : model.truck).position.clone();
      start.y = isBoat ? water + 0.15 : ground + 0.14;
      let via = [];
      if (isBoat) {
        const riverZ = destination.z + 0.2;
        const halfway = (start.z + riverZ) * 0.51;
        via = [new THREE.Vector3(riverCenter(halfway),water + 0.17,halfway),
          new THREE.Vector3(riverCenter(riverZ),water + 0.17,riverZ),
          new THREE.Vector3(riverCenter(riverZ) + 1.9,ground + 0.15,riverZ)];
      } else if (incident.access === "bridge-road") {
        via = [new THREE.Vector3(-2.15,ground + 0.10,0),new THREE.Vector3(0,0.91,0.06),
          new THREE.Vector3(2.15,ground + 0.13,0.15)];
      }
      traceRoute(routes,[start,...via,destination],isBoat);
    });
  }

  function updateHotspots() {
    clearGroup(hotspotLayer);
    if (!state) return;
    for (const incident of state.incidents) {
      if (incident.lat === null || incident.status === "Resolved" || incident.review_duplicate) continue;
      const point = choosePosition(incident,ground + 0.06);
      if (!withinDistrict(point)) continue;
      for (const width of [1.25,1.64]) {
        const ring = new THREE.Mesh(hotspotGeometry,matte(incident.summary.level === "Critical" ? 0xc68163 : 0xd5ae59));
        ring.position.copy(point);
        ring.rotation.x = -Math.PI / 2;
        ring.scale.setScalar(width);
        hotspotLayer.add(ring);
      }
    }
  }

  function positionTeam(unit, snapshot) {
    const isBoat = unit.type === "boat";
    const asset = isBoat ? model.boat : model.truck;
    const start = choosePosition(unit,isBoat ? water + 0.08 : ground);
    const assignment = unit.incident && snapshot.incidents.find((i) => i.id === unit.incident);
    if (assignment?.status === "In Progress" && assignment.lat !== null) {
      const end = choosePosition(assignment,ground);
      if (withinDistrict(end)) {
        if (isBoat) {
          start.z = (start.z + end.z) * 0.5;
          start.x = riverCenter(start.z);
        } else {
          start.x = (start.x + end.x) * 0.5;
          start.z = (start.z + end.z) * 0.5;
        }
      }
    }
    asset.position.copy(start);
    asset.rotation.y = isBoat ? -0.20 : -Math.PI * 0.50;
  }

  function setPicking(enabled) {
    picking = enabled;
    stage.classList.toggle("is-picking",enabled);
  }

  function updateCameraControls() {
    stage.dispatchEvent(new CustomEvent("district-camera", {detail:{zoom,landmark}}));
    schedule();
  }

  function setZoom(value) {
    zoom = THREE.MathUtils.clamp(value,0.86,4.6);
    updateCameraControls();
  }

  function rotate(direction) {
    yaw += direction * Math.PI / 6;
    schedule();
  }

  function focusLandmark(key) {
    const record = key === "bridge" ? state?.bridge
      : state?.incidents.find((incident) => incident.alias === (key === "school" ? "A" : "B"));
    if (key === "district" || !record || record.lat === null) {
      landmark = "district";
      target.set(0,0,0);
      yaw = INITIAL_YAW;
      pitch = INITIAL_PITCH;
      setZoom(1);
      return;
    }
    landmark = key;
    target.copy(choosePosition(record,0.70));
    yaw = key === "bridge" ? 0.87 : 0.34;
    pitch = key === "bridge" ? 0.52 : 0.61;
    setZoom(key === "bridge" ? 2.95 : 3.3);
  }

  stage.addEventListener("wheel",(event) => {
    if (picking) return;
    event.preventDefault();
    const units = event.deltaMode === 1 ? 15 : event.deltaMode === 2 ? 180 : 1;
    setZoom(zoom * Math.exp(THREE.MathUtils.clamp(-event.deltaY * units * .002,-.65,.65)));
  },{passive:false});

  canvas.addEventListener("keydown", (event) => {
    if (picking) return;
    switch (event.key) {
      case "+": case "=": setZoom(zoom * 1.25); break;
      case "-": setZoom(zoom / 1.25); break;
      case "ArrowLeft": rotate(-1); break;
      case "ArrowRight": rotate(1); break;
      case "ArrowUp": pitch = Math.min(1.26,pitch + .12); schedule(); break;
      case "ArrowDown": pitch = Math.max(.34,pitch - .12); schedule(); break;
      case "Home": focusLandmark("district"); break;
      default: return;
    }
    event.preventDefault();
  });
  canvas.addEventListener("pointerdown", (event) => {
    if (picking || event.button !== 0) return;
    pointers.set(event.pointerId,{x:event.clientX,y:event.clientY});
    canvas.setPointerCapture(event.pointerId);
    stage.classList.add("is-dragging");
  });
  canvas.addEventListener("pointermove", (event) => {
    const previous = pointers.get(event.pointerId);
    if (!previous) return;
    const current = {x:event.clientX,y:event.clientY};
    const other = [...pointers.entries()].find(([id]) => id !== event.pointerId)?.[1];
    if (other) {
      const before = Math.hypot(previous.x-other.x,previous.y-other.y);
      const after = Math.hypot(current.x-other.x,current.y-other.y);
      if (before > 6 && after > 6) setZoom(zoom * after/before);
    } else if (event.shiftKey) {
      const distance = (camera.top-camera.bottom) / (Math.max(height,1) * zoom);
      target.x -= (current.x-previous.x) * Math.cos(yaw) * distance;
      target.z += (current.x-previous.x) * Math.sin(yaw) * distance;
      target.x -= (current.y-previous.y) * Math.sin(yaw) * distance;
      target.z -= (current.y-previous.y) * Math.cos(yaw) * distance;
      target.x = THREE.MathUtils.clamp(target.x,-DISTRICT.halfWidth,DISTRICT.halfWidth);
      target.z = THREE.MathUtils.clamp(target.z,-DISTRICT.halfDepth,DISTRICT.halfDepth);
      landmark = "";
      updateCameraControls();
    } else {
      yaw -= (current.x-previous.x) * 0.007;
      pitch = THREE.MathUtils.clamp(pitch + (current.y-previous.y) * .005,.34,1.26);
    }
    pointers.set(event.pointerId,current);
    schedule();
  });
  for (const eventName of ["pointerup","pointercancel","lostpointercapture"]) {
    canvas.addEventListener(eventName,event => {
      pointers.delete(event.pointerId);
      stage.classList.toggle("is-dragging",pointers.size > 0);
    });
  }
  canvas.addEventListener("click", (event) => {
    if (!picking) return;
    const rect = canvas.getBoundingClientRect();
    raycaster.setFromCamera(new THREE.Vector2(
      2 * (event.clientX - rect.left) / rect.width - 1,
      1 - 2 * (event.clientY - rect.top) / rect.height,
    ),camera);
    const hit = raycaster.ray.intersectPlane(groundPlane,new THREE.Vector3());
    if (hit && withinDistrict(hit)) onPick(DISTRICT.lat - hit.z / DISTRICT.zScale,DISTRICT.lng + hit.x / DISTRICT.xScale);
  });
  const resize = new ResizeObserver(schedule);
  resize.observe(stage);
  schedule();

  return {
    render(snapshot, selected, plan) {
      state = snapshot;
      model.setBridge(snapshot.bridge.status);
      snapshot.plans.teams.forEach((team) => positionTeam(team,snapshot));
      updateRoutes(snapshot,plan);
      updateHotspots();
      updateLabels(snapshot,selected,plan);
      schedule();
    },
    setHotspots(enabled) {
      hotspotLayer.visible = enabled;
      schedule();
    },
    setPicking,
    rotate,
    zoomBy(direction) { setZoom(zoom * (direction > 0 ? 1.25 : .8)); },
    focusLandmark,
    fit() { focusLandmark("district"); },
    refresh: schedule,
  };
}
