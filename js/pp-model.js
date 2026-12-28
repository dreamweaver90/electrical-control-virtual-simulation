// PP 提取安装站，单位 mm。Y 向上，输送沿 X，横移沿 Z。
// 机械尺寸和放行阈值同时供扫描和视图使用。
export const conveyor = Object.freeze({
  travel: 312, radius: 20, stopWidth: 6, releaseAt: 0.8,
});

// 同一刚体内重复的紧固件和型材合并为实例，运动只更新刚体变换。
export function buildPPModel(T, scene) {
  const { travel, radius, stopWidth } = conveyor;
  const pi = Math.PI, V = T.Vector3;
  const alu = 0xb4c2ce, light = 0xe0e7ec, trim = 0x62788b, dark = 0x243444;
  const black = 0x101820, blue = 0x0077bc, hoseBlue = 0x008bf0, red = 0xdf2924;
  const geometries = new Map(), materials = new Map(), batches = new Map();
  function group(parent, name, x = 0, y = 0, z = 0) {
    const g = new T.Group();
    g.name = name;
    g.position.set(x, y, z);
    parent.add(g);
    return g;
  }
  function mat(color) {
    if (!materials.has(color)) materials.set(color, new T.MeshPhongMaterial({
      color, specular: color === black ? 0x171717 : 0x464e55, shininess: 48,
    }));
    return materials.get(color);
  }
  function mesh(g, geo, material, x, y, z) {
    const obj = new T.Mesh(geo, material);
    obj.position.set(x, y, z);
    obj.castShadow = obj.receiveShadow = true;
    g.add(obj);
    return obj;
  }
  function solid(g, kind, color, x, y, z, w, h, d, axis) {
    if (!batches.has(g)) batches.set(g, new Map());
    const map = batches.get(g), key = kind + '/' + color;
    if (!map.has(key)) map.set(key, { kind, color, transforms: [] });
    const m = new T.Matrix4();
    if (axis === 'z') m.makeRotationX(pi / 2);
    if (axis === 'x') m.makeRotationZ(-pi / 2);
    m.scale(new V(w, h, d)).setPosition(x, y, z);
    map.get(key).transforms.push(m);
  }
  const box = (g, c, x, y, z, w, h, d) => solid(g, 'box', c, x, y, z, w, h, d);
  const cyl = (g, c, x, y, z, r, h, axis = 'y', sides = 32) =>
    solid(g, sides, c, x, y, z, r, h, r, axis);
  function bolt(g, x, y, z, axis = 'y') {
    cyl(g, trim, x, y, z, 3, 1.8, axis, 12);
    cyl(g, dark, x, y, z, 1.5, 2.1, axis, 6);
  }
  function tube(g, color, r, points) {
    const path = new T.CatmullRomCurve3(points.map(a => new V(...a)));
    return mesh(g, new T.TubeGeometry(path, 32, r, 8), mat(color), 0, 0, 0);
  }
  function plate(g, text, x, y, z, w, h, bg = '#126ca9') {
    const canvas = document.createElement('canvas');
    canvas.width = 384;
    canvas.height = Math.round(384 * h / w);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 384, canvas.height);
    ctx.fillStyle = 'white';
    ctx.font = 'bold ' + Math.floor(canvas.height * 0.72) + 'px Arial';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 192, canvas.height * 0.54, 348);
    const map = new T.CanvasTexture(canvas);
    map.colorSpace = T.SRGBColorSpace;
    mesh(g, new T.PlaneGeometry(w, h), new T.MeshBasicMaterial({map}), x, y, z);
  }

  const base = group(scene, '铝型材底板');
  box(base, trim, 0, -12, 0, 460, 18, 320);
  for (let z = -150; z <= 150; z += 20) {
    box(base, alu, 0, -2, z, 460, 4, 17.5);
    box(base, dark, 0, -2.8, z + 10, 460, 0.8, 2.6);
    for (const x of [-230, 230]) box(base, trim, x, -9, z, 1, 6, 11);
  }
  box(base, dark, 0, -12, 160, 457, 13, 2);
  box(base, light, 0, -4, 160, 457, 2, 2);
  for (const x of [-213, 213]) for (const z of [-142, 142]) {
    cyl(base, black, x, -26, z, 11, 10);
    bolt(base, x, 0.7, z);
  }

  // 连续带、钢制滚筒、双侧导轨及减速电机。
  const belt = group(scene, '输送模块', 0, 0, 64);
  for (const x of [-131, 131]) {
    box(belt, trim, x, 4, 0, 54, 8, 98);
    box(belt, alu, x, 29, 0, 32, 42, 54);
    for (const z of [-40, 40]) for (const dx of [-17, 17]) bolt(belt, x+dx, 8.5, z);
    for (const dx of [-8, 8]) box(belt, dark, x+dx, 28, 27, 3, 40, 1);
  }
  box(belt, black, 0, 84, 0, 370, 4, 48);
  box(belt, black, 0, 54, 0, 370, 4, 48);
  const stripes = group(belt, '带面标线');
  for (let i = 0; i < 14; i++) {
    for (const z of [-17, 17]) box(stripes, 0x82a1af, -182+i*26, 86.12, z, 2, 0.2, 9);
  }
  const rollers = [];
  for (const x of [-185, 185]) {
    const roll = group(belt, '滚筒', x, 69, 0);
    rollers.push(roll);
    cyl(roll, black, 0, 0, 0, 17, 48, 'z', 48);
    cyl(roll, trim, 0, 0, 0, 12, 73, 'z');
    cyl(roll, light, 0, 0, 0, 7, 76, 'z', 6);
    box(roll, dark, 0, 0, 38, 10, 2, 1);
  }
  const guides = group(belt, '输送导轨');
  for (const s of [-1, 1]) {
    box(belt, alu, 0, 66, s*29, 396, 34, 9);
    for (const y of [56, 75]) box(belt, trim, 0, y, s*33.5, 394, 3, 1);
    for (const x of [-165, -107, 107, 165]) {
      box(belt, dark, x, 80, s*35, 10, 34, 6);
      box(belt, dark, x, 96, s*30, 10, 5, 13);
      bolt(belt, x, 79, s*38, 'z');
    }
    for (const x of [-105, 105]) box(guides, light, x, 95, s*24, 170, 5, 4);
  }
  plate(belt, 'PP   /   CONVEYOR', -65, 65, 34.2, 72, 13);
  box(belt, trim, 185, 69, -52, 44, 47, 36);
  cyl(belt, dark, 185, 69, -73, 19, 8, 'z');
  cyl(belt, alu, 185, 69, -113, 17, 74, 'z');
  for (let z = -83; z > -146; z -= 7) cyl(belt, trim, 185, 69, z, 17.6, 2, 'z');
  cyl(belt, black, 185, 69, -152, 18, 12, 'z');
  box(belt, blue, 185, 86, -122, 23, 12, 26);
  tube(base, black, 2.2, [[185,90,-71],[193,89,-99],[190,16,-119],[142,9,-118]]);

  // 三只光电开关及前侧单作用挡停器。
  const lamps = [-travel/2, 0, travel/2].map((x, i) => {
    const g = group(belt, 'B' + (i+1), x, 0, -39);
    box(g, dark, 0, 83, 0, 15, 48, 10);
    box(g, blue, 0, 99, 0, 14, 19, 13);
    cyl(g, red, 0, 100, 7, 4, 2, 'z');
    plate(g, 'B'+(i+1), 0, 89, 7, 13, 7, '#20303a');
    tube(g, black, 1.4, [[0,76,-4],[8,52,-15],[0,7,-23],[30,4,-29]]);
    return mesh(g, new T.BoxGeometry(10, 2.5, 8), new T.MeshBasicMaterial(), 0, 109, 0);
  });
  // 以带中心为伸出端。挡块下沿 Y=100，越过 Y=97.5 的导轨，左面与装配位壳体相切。
  const stop = group(base, '挡停器', radius + stopWidth/2, 0, belt.position.z);
  const axisY = 106, stroke = 36, gland = 44, halfDepth = 5;
  box(stop, trim, 0, 5, 67, 42, 10, 53);
  box(stop, alu, 0, 51.5, 72, 22, 83, 20);
  box(stop, dark, 0, 51.5, 82.5, 4, 65, 1);
  box(stop, alu, 0, axisY, 69, 23, 26, 34);
  for (const z of [49,89]) box(stop, dark, 0, axisY, z, 24, 27, 6);
  plate(stop, 'S', 0, axisY, 92.5, 14, 14);
  cyl(stop, trim, 0, axisY, gland+1, 6, 2, 'z');
  const head = group(stop, '挡块', 0, axisY, 0);
  box(head, 0xffad1a, 0, 0, 0, stopWidth, 12, 2*halfDepth);
  const rod = mesh(stop, new T.CylinderGeometry(3,3,1,32), mat(light), 0, axisY, 0);
  rod.name = '挡停杆';
  rod.rotation.x = pi/2;
  tube(base, hoseBlue, 2, [[34,103,144],[60,97,149],[82,12,148],[100,7,105],[104,5,-74]]);

  // 嵌件料道，末端嵌件与装配面等高。
  const feeder = group(base, '斜料槽', 0, 0, -51);
  for (const x of [-163,-22]) {
    const h = 103 - x*0.18;
    box(feeder, trim, x, 4, 0, 36, 8, 70);
    box(feeder, alu, x, h/2, 0, 21, h, 23);
    box(feeder, dark, x, h/2, 12, 4, h, 1);
    for (const z of [-27,27]) bolt(feeder, x, 9, z);
  }
  const chute = group(feeder, '滑道', -21, 113, 0);
  chute.rotation.z = -0.18;
  box(chute, alu, -81, -4, 0, 162, 8, 43);
  box(chute, dark, -81, 0, 0, 162, 1, 35);
  for (const z of [-20,20]) box(chute, trim, -81, 4, z, 162, 12, 5);
  box(feeder, alu, 0, 109, 0, 43, 8, 44);
  for (const z of [-20,20]) box(feeder, trim, 0, 117, z, 43, 10, 5);
  box(feeder, dark, 19, 117, 0, 5, 10, 41);
  function insert(g, x, y) {
    cyl(g, 0x0681b7, x, y+3, 0, 16, 6);
    cyl(g, light, x, y+6.1, 0, 13, 0.3);
    cyl(g, 0x19415b, x, y+6.3, 0, 10, 0.3);
    box(g, light, x, y+6.5, 0, 13, 0.3, 1.4);
  }
  for (let i = 0; i < 4; i++) insert(chute, -18-i*36, 0.5);
  const disc = group(scene, '活动嵌件');
  insert(disc, 0, 0);
  const part = group(scene, '工件壳体', -travel/2, 86, belt.position.z);
  cyl(part, red, 0, 13.5, 0, radius, 27, 'y', 64);
  cyl(part, 0x90231c, 0, 4, 0, 20.1, 2, 'y', 64);
  cyl(part, dark, 0, 27, 0, 16, 0.25);
  const rim = new T.Shape();
  rim.absarc(0, 0, radius, 0, 2*pi);
  const hole = new T.Path();
  hole.absarc(0, 0, 16.5, 0, 2*pi, true);
  rim.holes.push(hole);
  mesh(part, new T.ExtrudeGeometry(rim, {depth: 4, bevelEnabled: false}), mat(red), 0, 31, 0).rotation.x = pi/2;

  // 立柱、阀岛、导向轴、移动滑座。
  box(base, trim, 61, 6, -88, 85, 12, 95);
  for (const x of [30,92]) for (const z of [-122,-54]) bolt(base, x, 13, z);
  box(base, alu, 61, 118, -88, 42, 216, 44);
  for (const dx of [-10,10]) {
    box(base, trim, 61+dx, 119, -65.8, 5, 213, 1);
    box(base, dark, 61+dx, 119, -65.2, 2.4, 213, 1);
    for (const x of [40,82]) box(base, trim, x, 119, -88+dx, 1, 212, 4);
  }
  box(base, dark, 61, 228, -88, 44, 6, 46);
  box(base, trim, 98, 132, -88, 35, 96, 57);
  for (let i=0; i<4; i++) {
    const y = 101+i*20;
    box(base, light, 103, y, -77, 45, 18, 47);
    box(base, dark, 128, y, -77, 14, 18, 46);
    box(base, blue, 126, y, -53, 9, 9, 3);
    for (const x of [93,110]) {
      cyl(base, black, x, y, -51, 5, 7, 'z');
      cyl(base, blue, x, y, -47, 4, 2, 'z');
    }
    tube(base, hoseBlue, 2.1, [[110,y,-46],[114,y,-25],[147,y-10,-34],[151,38,-45],[128+i*6,5,-92]]);
  }
  box(base, alu, 49, 240, -19, 34, 46, 212);
  box(base, blue, 49, 263, -19, 26, 2, 188);
  for (const z of [-127,89]) box(base, dark, 49, 240, z, 37, 48, 10);
  for (const y of [225,255]) {
    cyl(base, light, 24, y, -19, 4, 210, 'z');
    for (const z of [-119,81]) box(base, trim, 27, y, z, 19, 15, 13);
  }
  cyl(base, trim, 24, 240, -19, 5, 206, 'z');
  plate(base, 'X', 49, 241, 94.2, 22, 17);
  for (const x of [37,61]) for (const y of [224,256]) bolt(base, x, y, 94, 'z');
  const slide = group(base, 'X 横移滑台');
  box(slide, trim, 20, 240, 0, 21, 50, 43);
  box(slide, alu, 0, 242, 0, 36, 66, 36);
  for (const y of [211,275]) box(slide, dark, 0, y, 0, 38, 9, 38);
  for (const x of [-12,12]) box(slide, trim, x, 243, 18, 3, 54, 1);
  plate(slide, 'Z', 0, 243, 18.8, 18, 19);
  for (const y of [211,275]) for (const x of [-12,12]) bolt(slide, x, y, 19, 'z');

  const lift = group(slide, 'Z 升降吸盘');
  for (const x of [-11,11]) cyl(lift, light, x, 272, 0, 3, 135);
  cyl(lift, alu, 0, 229, 0, 5, 56);
  box(lift, trim, 0, 341, 0, 31, 5, 11);
  box(lift, alu, 0, 201, 0, 38, 9, 36);
  cyl(lift, dark, 0, 194, 0, 7, 6, 'y', 6);
  cyl(lift, light, 0, 188, 0, 4, 9);
  for (let i=0; i<3; i++) {
    mesh(lift, new T.CylinderGeometry(5,9,3,32), mat(black), 0, 183-i*3, 0);
  }
  cyl(lift, blue, 0, 175.8, 0, 9, 1.6);
  cyl(lift, dark, -13, 191, 0, 3.6, 20, 'x');
  // 软管在固定端和滑台之间弯曲。更新已有顶点，避免每帧分配几何和 GPU 缓冲区。
  const hoses = [0,1,2].map(i => {
    const start = new V(57+i*8, 254, -112+i*11);
    const end = new V();
    const curve = new T.CubicBezierCurve3(start, new V(46,376,-165+i*21), new V(), end);
    const geometry = new T.TubeGeometry(curve, 32, 2.3, 8);
    const hose = mesh(base, geometry, mat(i === 1 ? black : hoseBlue), 0,0,0);
    hose.frustumCulled = false;
    return () => {
      end.set(i === 2 ? -23 : -17, i === 2 ? lift.position.y+191 : 215+i*55, slide.position.z+i*5-10);
      if (i === 2) end.z = slide.position.z;
      curve.v2.set(-96+i*10, i===2 ? 256 : 360, end.z+26);
      curve.updateArcLengths();
      const {normals,binormals} = curve.computeFrenetFrames(32, false);
      const {position,normal} = geometry.attributes;
      const n = new V(), point = new V();
      for (let j=0; j<=32; j++) {
        curve.getPointAt(j/32, point);
        for (let k=0; k<=8; k++) {
          const a = k*pi/4, idx = j*9+k;
          n.copy(normals[j]).multiplyScalar(-Math.cos(a)).addScaledVector(binormals[j],Math.sin(a));
          normal.setXYZ(idx,n.x,n.y,n.z);
          n.multiplyScalar(2.3).add(point);
          position.setXYZ(idx,n.x,n.y,n.z);
        }
      }
      position.needsUpdate = normal.needsUpdate = true;
    };
  });

  for (const [g, map] of batches) for (const {kind,color,transforms} of map.values()) {
    if (!geometries.has(kind)) geometries.set(kind, kind === 'box'
      ? new T.BoxGeometry() : new T.CylinderGeometry(1,1,1,kind));
    const inst = new T.InstancedMesh(geometries.get(kind), mat(color), transforms.length);
    transforms.forEach((m,i) => inst.setMatrixAt(i,m));
    inst.castShadow = inst.receiveShadow = true;
    g.add(inst);
  }
  let lastSlide, lastLift;
  return p => {
    slide.position.z = -51+115*p.slide;
    lift.position.y = -56*p.lift;
    if (lastSlide !== p.slide || lastLift !== p.lift) {
      hoses.forEach(fn => fn());
      lastSlide = p.slide;
      lastLift = p.lift;
    }
    head.position.z = stroke*p.gate;
    // 只画挡块后面到缸口的外露杆段，缸口端固定，缩回时不会从尾盖伸出。
    const tip = head.position.z + halfDepth;
    rod.scale.y = gland - tip;
    rod.position.z = (gland + tip)/2;
    part.position.x = (p.part-0.5)*travel;
    stripes.position.x = ((p.phase*travel)%26+26)%26;
    rollers.forEach(r => r.rotation.z = -p.phase*6*pi);
    disc.visible = !p.dropped;
    if (p.holding) disc.position.set(0,168.5+lift.position.y,slide.position.z);
    else if (p.installed) disc.position.set(part.position.x,113,64);
    else disc.position.set(0,113,-51);
    [p.entry,p.center,p.exit].forEach((lit,i) => lamps[i].material.color.setHex(lit ? 0x45ff89 : 0x334652));
  };
}

