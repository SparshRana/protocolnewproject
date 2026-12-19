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
  canvas.setAttribute("aria-hidden","true");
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
  let drag = null;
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
    camera.updateProjectionMatrix();
    const distance = 32;
    camera.position.set(
      distance * Math.cos(pitch) * Math.sin(yaw),
      distance * Math.sin(pitch),
      distance * Math.cos(pitch) * Math.cos(yaw),
    );
    camera.lookAt(target);
    camera.updateMatrixWorld();
    renderer.render(scene,camera);

    for (const {node,position,offset} of points) {
      const clip = position.clone().project(camera);
      const x = (clip.x + 1) * w / 2 + offset[0];
      const y = (1 - clip.y) * h / 2 + offset[1];
      node.style.left = Math.min(w - 50,Math.max(50,x)) + "px";
      node.style.top = Math.min(h - 12,Math.max(40,y)) + "px";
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

  canvas.addEventListener("pointerdown", (event) => {
    if (picking || event.button !== 0) return;
    drag = {id: event.pointerId,x: event.clientX,y: event.clientY};
    canvas.setPointerCapture(event.pointerId);
    stage.classList.add("is-dragging");
  });
  canvas.addEventListener("pointermove", (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    yaw -= (event.clientX - drag.x) * 0.007;
    pitch = Math.min(1.26,Math.max(0.41,pitch + (event.clientY - drag.y) * 0.005));
    drag = {id: event.pointerId,x: event.clientX,y: event.clientY};
    schedule();
  });
  for (const eventName of ["pointerup","pointercancel","lostpointercapture"]) {
    canvas.addEventListener(eventName,() => {
      drag = null;
      stage.classList.remove("is-dragging");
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
    rotate(direction) {
      yaw += direction * Math.PI / 6;
      schedule();
    },
    fit() {
      yaw = INITIAL_YAW; pitch = INITIAL_PITCH;
      schedule();
    },
    refresh: schedule,
  };
}
