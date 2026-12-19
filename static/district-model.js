import * as THREE from "./vendor/three.module.min.js";

export const DISTRICT = {lat: 23.0458, lng: 72.5232, xScale: 820, zScale: 615, halfWidth: 10.6, halfDepth: 6.2};
export const worldPoint = (lat, lng) => ({
  x: (lng - DISTRICT.lng) * DISTRICT.xScale,
  z: (DISTRICT.lat - lat) * DISTRICT.zScale,
});
export const ground = 0.46;
export const water = 0.15;
export const riverCenter = (z) => -z * 0.27 + 0.46 * Math.sin(z * 0.67) - 0.3;
const bankWidth = (z) => 1.3 + 0.23 * Math.cos(z * 0.56) + 0.12 * Math.sin(z);
const colors = {
  sand: 0xd8bc88, rim: 0xc0a27d, grass: 0xa5a972, lowGrass: 0x8e9a69, road: 0xc6b89a,
  water: 0x699993, concrete: 0xd5c4a4, cream: 0xf0dcb2, dark: 0x665345, roof: 0xa6563c,
};
const materialCache = new Map();
const boxGeometry = new THREE.BoxGeometry(1, 1, 1);
const sphereGeometry = new THREE.IcosahedronGeometry(1, 2);
const cylinderGeometry = new THREE.CylinderGeometry(1, 1, 1, 10);

export function matte(color) {
  if (!materialCache.has(color)) {
    materialCache.set(color, new THREE.MeshStandardMaterial({color, roughness: 0.87, side: THREE.DoubleSide}));
  }
  return materialCache.get(color);
}

function place(parent, geometry, color, x, y, z, scale, shadow = true) {
  const mesh = new THREE.Mesh(geometry, typeof color === "number" ? matte(color) : color);
  mesh.position.set(x, y, z);
  mesh.scale.set(...scale);
  mesh.castShadow = shadow;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function block(parent, color, x, y, z, w, h, d, shadow = true) {
  return place(parent, boxGeometry, color, x, y, z, [w, h, d], shadow);
}

function groupAt(parent, x, y, z, yaw = 0) {
  const group = new THREE.Group();
  group.position.set(x, y, z);
  group.rotation.y = yaw;
  parent.add(group);
  return group;
}

function outline(points) {
  const shape = new THREE.Shape();
  points.forEach(([x, z], i) => i ? shape.lineTo(x, -z) : shape.moveTo(x, -z));
  shape.closePath();
  return shape;
}

function slab(parent, shape, color, top, depth = 0) {
  const geometry = depth ? new THREE.ExtrudeGeometry(shape, {depth, bevelEnabled: false, curveSegments: 14})
    : new THREE.ShapeGeometry(shape, 14);
  geometry.rotateX(-Math.PI / 2);
  return place(parent, geometry, color, 0, top - depth, 0, [1, 1, 1], Boolean(depth));
}

function roundedOutline(x, z, r) {
  const s = new THREE.Shape();
  s.moveTo(-x + r, -z);
  s.lineTo(x - r, -z); s.quadraticCurveTo(x, -z, x, -z + r);
  s.lineTo(x, z - r); s.quadraticCurveTo(x, z, x - r, z);
  s.lineTo(-x + r, z); s.quadraticCurveTo(-x, z, -x, z - r);
  s.lineTo(-x, -z + r); s.quadraticCurveTo(-x, -z, -x + r, -z);
  return s;
}

function smooth(points, y, resolution = 36) {
  return new THREE.CatmullRomCurve3(points.map(([x, z]) => new THREE.Vector3(x, y, z)))
    .getPoints(resolution);
}

function ribbon(parent, points, width, color, y, smoothPath = true) {
  const run = smoothPath ? smooth(points, y) : points.map(([x, z]) => new THREE.Vector3(x, y, z));
  const vertices = [];
  const indices = [];
  for (let i = 0; i < run.length; i++) {
    const t = run[Math.min(i + 1, run.length - 1)].clone().sub(run[Math.max(i - 1, 0)]).normalize();
    const n = new THREE.Vector3(t.z, 0, -t.x).multiplyScalar(width / 2);
    const point = run[i];
    vertices.push(...point.clone().sub(n).toArray(), ...point.clone().add(n).toArray());
    if (i > 0) indices.push(i * 2 - 2, i * 2 - 1, i * 2, i * 2 - 1, i * 2 + 1, i * 2);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return place(parent, geometry, color, 0, 0, 0, [1, 1, 1], false);
}

export async function districtTextures() {
  const loader = new THREE.TextureLoader();
  const load = async (name) => {
    const texture = await loader.loadAsync("/static/fixtures/" + name);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 8;
    return texture;
  };
  const [aerial, atlas] = await Promise.allSettled([load("banyan-orthophoto.jpg"),load("district-materials.jpg")]);
  const texture = atlas.value;
  const surfaces = {};
  if (texture) {
    for (const [name,x,y] of [["roof",0,1],["wall",1,1],["paving",0,0],["leaves",1,0]]) {
      const map = texture.clone();
      map.repeat.set(0.47,0.47);
      map.offset.set(x * .5 + .015,y * .5 + .015);
      map.needsUpdate = true;
      surfaces[name] = new THREE.MeshStandardMaterial({map, roughness: name === "paving" ? .77 : .92});
    }
  }
  return {aerial: aerial.value, ...surfaces};
}

function photographicLand(parent, texture) {
  const width = DISTRICT.halfWidth;
  const depth = DISTRICT.halfDepth;
  const geometry = new THREE.PlaneGeometry(width * 2, depth * 2, 118, 72);
  geometry.rotateX(-Math.PI / 2);
  const points = geometry.getAttribute("position");
  for (let index = 0; index < points.count; index++) {
    const x = points.getX(index);
    const z = points.getZ(index);
    const shore = THREE.MathUtils.smoothstep(Math.abs(x-riverCenter(z)),bankWidth(z)-.16,bankWidth(z)+.30);
    const variation = .022 * Math.sin(x * 1.8) * Math.cos(z * 1.5);
    points.setY(index,water + (ground-water+variation)*shore);
  }
  geometry.computeVertexNormals();
  const surface = new THREE.MeshStandardMaterial({map:texture,roughness:.92});
  place(parent,geometry,surface,0,0,0,[1,1,1],false);

  const [nx,nz] = [118,72];
  const edge = [];
  for (let x = 0; x <= nx; x++) edge.push(x);
  for (let z = 1; z <= nz; z++) edge.push(z * (nx + 1) + nx);
  for (let x = nx - 1; x >= 0; x--) edge.push(nz * (nx + 1) + x);
  for (let z = nz - 1; z >= 0; z--) edge.push(z * (nx + 1));
  const faces = [];
  for (let index = 1; index < edge.length; index++) {
    const a = edge[index-1], b = edge[index];
    const top = (i) => [points.getX(i),points.getY(i),points.getZ(i)];
    const bottom = (i) => [points.getX(i),-.19,points.getZ(i)];
    faces.push(...top(a),...bottom(a),...top(b),...bottom(a),...bottom(b),...top(b));
  }
  const rim = new THREE.BufferGeometry();
  rim.setAttribute("position",new THREE.Float32BufferAttribute(faces,3));
  rim.computeVertexNormals();
  place(parent,rim,0x887253,0,0,0,[1,1,1],true);
}

function makeLand(parent) {
  const {halfWidth: width, halfDepth: depth} = DISTRICT;
  slab(parent, roundedOutline(width + 0.14, depth + 0.14, 0.94), colors.rim, -0.50, 0.25);
  slab(parent, roundedOutline(width, depth, 0.88), colors.sand, 0.07, 0.59);
  const curveSteps = Array.from({length: 33}, (_, i) => -depth + i * depth / 16);
  const edge = (z, sign) => [riverCenter(z) + sign * bankWidth(z), z];
  const bank = (sign) => [
    [sign * (width - 0.83), -depth], [sign * (width - 0.34), -depth + 0.18],
    [sign * width, -depth + 0.81], [sign * width, depth - 0.81],
    [sign * (width - 0.34), depth - 0.18], [sign * (width - 0.83), depth],
    ...curveSteps.slice().reverse().map((z) => edge(z, sign)),
  ];
  const river = outline([...curveSteps.map((z) => edge(z, -1)), ...curveSteps.slice().reverse().map((z) => edge(z, 1))]);
  slab(parent, river, new THREE.MeshStandardMaterial({
    color: colors.water, roughness: 0.48, metalness: 0.06, side: THREE.DoubleSide,
  }), water);
  slab(parent, outline(bank(-1)), colors.grass, ground, ground - water + 0.10);
  slab(parent, outline(bank(1)), colors.lowGrass, ground, ground - water + 0.10);
  for (const side of [-1, 1]) {
    ribbon(parent, curveSteps.map((z) => [riverCenter(z) + side * (bankWidth(z) + 0.14), z]),
      0.27, 0xcfb789, ground + 0.006, false);
  }
  for (let i = 0; i < 21; i++) {
    const z = -5.88 + i * 0.55;
    const bias = Math.sin(i * 9.345) * 0.84;
    ribbon(parent, [[riverCenter(z) + bias, z], [riverCenter(z + 0.13) + bias + 0.08, z + 0.16],
      [riverCenter(z + 0.38) + bias, z + 0.38]], i % 4 === 0 ? 0.025 : 0.012,
    i % 4 === 0 ? 0x9ebbb0 : 0x85ada1, water + 0.012);
  }
  const wetEast = [[1.35,-4.6],[2.5,-4.8],[3.3,-4.15],[4.7,-4.23],[5.25,-3.7],[6.9,-3.76],
    [7.7,-2.8],[7.2,-1.7],[5.9,-1.5],[5.1,-1.95],[3.8,-1.85],[2.3,-1.45],[1.5,-1.85]];
  slab(parent, outline(wetEast), 0x89a792, ground + 0.02);
  slab(parent, outline([[2.0,2.1],[3.13,2.2],[5.0,2.82],[6.2,3.92],[6.08,5.26],[4.4,5.8],[2.6,5.42],[1.7,4.36]]),
    0x95a983, ground + 0.02);

  for (const [x,z,w,d,yaw,c] of [
    [-7.8,-4.4,3.9,2.08,-0.13,0x89945f],[-6.24,4.38,4.87,2.02,0.11,0xa1a56c],
    [7.7,3.7,3.9,2.4,-0.2,0xa6a86c],[7.9,-4.85,3.1,1.57,0.12,0x9fa16a],
  ]) {
    const field = groupAt(parent,x,ground + 0.018,z,yaw);
    block(field,c,0,0,0,w,0.033,d,false);
    for (let row = 0; row < 10; row++) {
      block(field,row % 2 ? 0xb4b17c : 0x818c60,(row / 10 - 0.45) * w,0.028,0,0.08,0.036,d * 0.91,false);
    }
  }
}

function makeRoads(parent) {
  for (const [points, width] of [
    [[[-10.53,-0.55],[-8.10,-0.23],[-6.16,0.13],[-4.6,-0.04],[-1.52,0.05]],0.67],
    [[[1.25,0.05],[3.22,0.31],[5.01,0.36],[7.35,0.18],[10.54,-0.27]],0.67],
    [[[-6.2,-6.15],[-6.0,-4.1],[-5.36,-2.35],[-5.64,0.05],[-5.32,2.12],[-4.88,4.39],[-5.2,6.13]],0.42],
    [[[8.13,6.17],[7.62,4.69],[6.19,2.64],[5.0,0.37],[5.74,-1.68],[6.43,-2.65],[7.12,-4.18],[7.54,-6.15]],0.44],
    [[[-10.57,1.92],[-8.56,1.70],[-6.94,2.14],[-5.36,2.16],[-3.54,2.38],[-2.63,2.03]],0.27],
    [[[4.27,5.89],[4.36,3.08],[3.43,1.71],[3.29,0.24]],0.25],
    [[[-8.67,-5.93],[-8.96,-3.86],[-8.31,-1.83],[-8.09,-0.33]],0.27],
  ]) {
    ribbon(parent, points, width + 0.065, 0xad9875, ground + 0.025);
    ribbon(parent, points, width, colors.road, ground + 0.035);
  }
}

function porchHouse(parent, x, z, width, height, depth, wallColor, roofColor, yaw = 0, surfaces = {}) {
  const g = groupAt(parent,x,ground + 0.015,z,yaw);
  block(g,0xbeab84,0,0.035,0,width + 0.11,0.07,depth + 0.12);
  block(g,surfaces.wall || wallColor,0,height / 2,0,width,height,depth);
  const roofPitch = 0.30;
  const span = (width / 2 + 0.085) / Math.cos(roofPitch);
  const roofZ = depth + 0.17;
  for (const side of [-1,1]) {
    const sheet = block(g,surfaces.roof || roofColor,side * width / 4,height + width * 0.078,0,span,0.073,roofZ);
    sheet.rotation.z = -side * roofPitch;
    for (const zOffset of surfaces.roof ? [] : [-0.35,0,0.34]) {
      const tile = block(g,roofColor,side * width / 4,height + width * 0.078 + 0.037,zOffset * roofZ,
        span,0.019,0.025,false);
      tile.rotation.z = -side * roofPitch;
    }
  }
  block(g,roofColor,0,height + width * 0.158,0,0.075,0.068,roofZ + 0.025);
  const front = depth / 2 + 0.012;
  block(g,colors.dark,width * -0.16,height * 0.24,front,0.16,height * 0.49,0.028,false);
  block(g,0x698378,width * 0.21,height * 0.55,front,Math.min(0.19,width * .23),height * 0.25,0.028,false);
  if (width > 0.8) block(g,0x64786d,-width * 0.35,height * 0.55,front,0.17,height * 0.25,0.03,false);
  return g;
}

function school(parent, x, z, surfaces) {
  const site = groupAt(parent,x,ground,z);
  block(site,0xc4af84,0,0.055,0,2.22,0.11,1.72);
  block(site,surfaces.wall || 0xedcda0,-0.16,0.45,-0.16,1.69,0.74,0.94);
  block(site,surfaces.wall || 0xe0b981,0.63,0.40,0.40,0.75,0.65,0.76);
  const mainRoof = block(site,surfaces.roof || 0xa85740,-0.16,0.88,-0.16,1.87,0.17,1.10);
  mainRoof.rotation.z = 0.04;
  block(site,surfaces.roof || 0xa75a40,0.63,0.78,0.40,0.85,0.14,0.91);
  block(site,0xf1d3a4,-0.18,0.37,0.34,1.55,0.12,0.12);
  for (let i = 0; i < 4; i++) {
    block(site,0x6b7770,-0.72 + i * 0.37,0.54,0.318,0.20,0.23,0.017,false);
    block(site,0xb79766,-0.76 + i * 0.39,0.222,0.51,0.06,0.33,0.07);
  }
  block(site,0xe8d4ac,-0.56,0.18,0.65,0.68,0.085,0.38);
  block(site,0x8d5d49,-0.94,0.18,0.75,0.075,0.33,0.07);
  block(site,0xc78a52,-0.94,0.35,0.75,0.42,0.13,0.057);
}

function rooftop(parent, x, z, surfaces) {
  const g = groupAt(parent,x,ground,z,-0.14);
  block(g,surfaces.wall || 0xb79168,0,0.45,0,1.41,0.91,1.12);
  block(g,0xa78463,0,0.28,0.56,1.41,0.28,0.033);
  block(g,surfaces.paving || 0xe1ccb0,0,0.96,0,1.53,0.12,1.21);
  for (const side of [-1,1]) {
    block(g,0xe6d3b2,side * 0.73,1.05,0,0.075,0.12,1.16);
    block(g,0xe6d3b2,0,1.05,side * 0.56,1.50,0.12,0.065);
  }
  for (const xOffset of [-0.43,0,0.43]) {
    block(g,0x607672,xOffset,0.65,0.566,0.235,0.22,0.028,false);
    block(g,0x95795a,xOffset,0.79,0.59,0.29,0.047,0.067,false);
  }
  const people = [[-0.38,-0.2,0xba6147],[-0.13,-0.17,0x9c7143],[0.13,0.08,0x63857a],[0.38,-0.11,0xa75942]];
  for (const [px,pz,color] of people) {
    place(g,cylinderGeometry,color,px,1.14,pz,[0.048,0.22,0.048]);
    place(g,sphereGeometry,0xc29571,px,1.28,pz,[0.042,0.048,0.042],false);
  }
}

function makeBridge(parent, surfaces) {
  const g = groupAt(parent,0,ground,0.06);
  for (const x of [-0.87,0.73]) block(g,0xa6947e,x,-0.11,0,0.34,0.62,0.65);
  const sections = [-1.19,-0.14,0.91].map((x) => {
    const piece = groupAt(g,x,0.11,0);
    block(piece,colors.concrete,0,0,0,1.055,0.26,0.82);
    block(piece,surfaces.paving || 0xb6a58c,0,0.142,0,1.055,0.037,0.7);
    for (const side of [-1,1]) {
      block(piece,0xeee1c3,0,0.32,side * 0.397,1.055,0.068,0.055);
      for (const pos of [-0.40,-0.04,0.36]) block(piece,colors.concrete,pos,0.228,side * 0.397,0.063,0.19,0.066);
    }
    block(piece,0xe7d8b9,0,0.165,0,0.38,0.009,0.026,false);
    return {piece,x};
  });
  return (status) => {
    const collapsed = status === "COLLAPSED";
    sections.forEach(({piece,x},i) => {
      piece.visible = !collapsed || i !== 1;
      piece.rotation.z = collapsed ? (i === 0 ? -0.21 : 0.19) : 0;
      piece.position.set(x, collapsed ? 0.02 : 0.11, 0);
    });
  };
}

function trees(parent, surfaces) {
  let seed = 32134;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const bands = [
    [-9.6,-4.1,1.1,1.35,9],[-3.4,-4.8,1.06,0.92,8],[-3.0,3.75,0.73,1.55,10],
    [-9.35,4.90,0.84,0.76,6],[2.4,4.15,0.6,1.24,8],[9.42,2.01,0.64,1.24,8],
    [8.6,-5.35,1.52,0.60,8],[3.5,-5.25,0.78,0.72,6],
  ];
  const greens = [0x69794b,0x758754,0x84935f,0x587552,0x909858];
  for (const [cx,cz,dx,dz,count] of bands) {
    for (let i = 0; i < count; i++) {
      const x = cx + (2 * random() - 1) * dx;
      const z = cz + (2 * random() - 1) * dz;
      if (Math.abs(x) > 10.32 || Math.abs(z) > 5.98 || Math.abs(x - riverCenter(z)) < bankWidth(z) + 0.38) continue;
      const scale = 0.6 + random() * 0.63;
      const color = greens[Math.floor(random() * greens.length)];
      const tree = groupAt(parent,x,ground,z,random() * Math.PI);
      tree.scale.setScalar(scale);
      place(tree,cylinderGeometry,0x7d654a,0,0.24,0,[0.043,0.45,0.043]);
      place(tree,sphereGeometry,surfaces.leaves || color,-0.1,0.63,0,[0.32,0.31,0.293]);
      place(tree,sphereGeometry,surfaces.leaves || color,0.139,0.72,0.02,[0.294,0.35,0.28]);
      place(tree,sphereGeometry,surfaces.leaves || color,-0.055,0.87,-0.065,[0.245,0.30,0.25]);
    }
  }
}

export function makeBoat(parent) {
  const boat = groupAt(parent,0,water + 0.08,0);
  const hull = outline([[0,-0.56],[0.23,-0.3],[0.27,0.29],[0.2,0.49],[-0.2,0.49],[-0.27,0.29],[-0.23,-0.3]]);
  slab(boat,hull,0xb95538,0.18,0.16);
  slab(boat,outline([[0,-0.44],[0.18,-0.23],[0.19,0.31],[-0.19,0.31],[-0.18,-0.24]]),
    0xe2a768,0.192);
  for (const z of [-0.12,0.17]) block(boat,0xf1ce9b,0,0.225,z,0.39,0.052,0.082);
  block(boat,0x55554a,0,0.175,0.51,0.16,0.20,0.14);
  return boat;
}

export function makeTruck(parent) {
  const truck = groupAt(parent,0,ground,0,Math.PI * 0.48);
  block(truck,0x5d7160,0,0.27,0,0.51,0.28,1.07);
  block(truck,0xc7934d,0,0.43,-0.26,0.53,0.35,0.40);
  block(truck,0x596f69,0,0.51,-0.475,0.43,0.15,0.02);
  block(truck,0xd3b980,0,0.42,0.22,0.45,0.15,0.45);
  for (const x of [-0.26,0.26]) for (const z of [-0.35,0.34]) {
    const wheel = place(truck,cylinderGeometry,0x3a3f36,x,0.14,z,[0.135,0.105,0.135]);
    wheel.rotation.z = Math.PI / 2;
    const cap = place(truck,cylinderGeometry,0x998770,x * 1.18,0.14,z,[0.056,0.012,0.056],false);
    cap.rotation.z = Math.PI / 2;
  }
  block(truck,0xeee2c5,0,0.66,-0.19,0.115,0.058,0.075);
  return truck;
}

export function buildDistrict(scene, surfaces = {}) {
  const terrain = new THREE.Group();
  scene.add(terrain);
  const floor = place(scene,new THREE.PlaneGeometry(110,110),0xefe6d5,0,-0.78,0,[1,1,1],false);
  floor.rotation.x = -Math.PI / 2;
  if (surfaces.aerial) photographicLand(terrain,surfaces.aerial);
  else { makeLand(terrain); makeRoads(terrain); }
  const setBridge = makeBridge(terrain,surfaces);
  const schoolLocation = worldPoint(23.0459,72.5272);
  const roofLocation = worldPoint(23.0501,72.5312);
  school(terrain,schoolLocation.x,schoolLocation.z,surfaces);
  rooftop(terrain,roofLocation.x,roofLocation.z,surfaces);

  const roofs = [0xa45c46,0xb36d49,0x8e6753,0xa17f4b,0xb26648];
  for (const [index, [x,z,w,h,d,yaw]] of [
    [-7.3,0.76,.72,.52,.64,0.06],[-6.66,1.16,.79,.51,.58,0.04],[-7.72,1.40,.58,.39,.45,-.12],
    [-8.74,.71,.93,.55,.73,.04],[-7.13,-1.67,.63,.47,.57,-.18],[-6.37,-1.46,.68,.50,.62,-.15],
    [-4.71,-1.38,.69,.49,.57,-0.16],[-3.8,-1.09,.75,.55,.61,0.03],
    [-4.16,1.01,.75,.52,.55,0.22],[-3.29,1.57,.60,.41,.47,.15],[-6.2,2.95,.68,.49,.52,0.20],
    [2.52,1.49,.63,.47,.49,-.11],[3.35,1.84,.60,.41,.53,-.16],[4.56,1.41,.76,.58,.64,0.16],
    [5.68,1.08,.77,.55,.62,.04],[6.43,.94,.57,.45,.53,-.09],[7.5,-.80,.68,.45,.58,-.07],
    [8.22,-1.04,.84,.55,.61,.04],[5.5,-2.04,.65,.48,.60,.19],[6,-3.78,.64,.48,.60,-.09],
    [7.41,-3.33,.81,.55,.67,0.03],[8.03,-2.65,.63,.45,.55,0.07],[5.54,2.88,.78,.60,.66,-.09],
  ].entries()) {
    porchHouse(terrain,x,z,w,h,d,index % 4 === 0 ? 0xe3c295 : 0xd4bc91,roofs[index % roofs.length],yaw,surfaces);
  }
  trees(terrain,surfaces);
  return {setBridge, boat: makeBoat(scene), truck: makeTruck(scene)};
}

