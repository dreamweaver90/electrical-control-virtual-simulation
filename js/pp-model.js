// 提取安装单元，单位 mm。Y 向上，输送沿 X，横移沿 Z。
import { beams, bin, capSeat, conveyor } from './pp-physics.js';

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
  function fitting(g,x,y,z,axis='z') {
    cyl(g,trim,x,y,z,5.1,6,axis,6);
    cyl(g,black,x,y,z,4.4,9,axis);
    cyl(g,blue,x,y,z,3.7,11,axis);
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
    // 只有导轨内的滚筒随带面转动，外侧轴承座和紧固件固定在机架上。
    const mount = group(belt, '固定轴端', x, 69, 0);
    for (const side of [-1,1]) {
      if (side < 0 && x > 0) continue; // 驱动端接减速机
      cyl(mount, trim, 0, 0, side*34.5, 12, 4, 'z');
      cyl(mount, light, 0, 0, side*37, 7, 2, 'z', 6);
      cyl(mount, dark, 0, 0, side*38, 3, 0.5, 'z', 6);
    }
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
  plate(belt, '提取安装单元', -65, 65, 34.2, 72, 13);
  box(belt, trim, 185, 69, -52, 44, 47, 36);
  cyl(belt, dark, 185, 69, -73, 19, 8, 'z');
  cyl(belt, alu, 185, 69, -113, 17, 74, 'z');
  for (let z = -83; z > -146; z -= 7) cyl(belt, trim, 185, 69, z, 17.6, 2, 'z');
  cyl(belt, black, 185, 69, -152, 18, 12, 'z');
  box(belt, blue, 185, 86, -122, 23, 12, 26);
  tube(base, black, 2.2, [[185,90,-71],[193,89,-99],[190,16,-119],[142,9,-118]]);

  // 光电开关朝向带面，发射与接收镜头夹在 Y=100 的检测线两侧。
  const rounded = (w,h,r,d) => {
    const a = w/2, b = h/2, s = new T.Shape();
    s.moveTo(-a+r,-b);
    s.lineTo(a-r,-b); s.quadraticCurveTo(a,-b,a,-b+r);
    s.lineTo(a,b-r); s.quadraticCurveTo(a,b,a-r,b);
    s.lineTo(-a+r,b); s.quadraticCurveTo(-a,b,-a,b-r);
    s.lineTo(-a,-b+r); s.quadraticCurveTo(-a,-b,-a+r,-b);
    return new T.ExtrudeGeometry(s,{depth:d,bevelEnabled:false,curveSegments:5});
  };
  const shellGeo = rounded(22,36,3,11), windowGeo = rounded(20,27.5,2.3,0.65);
  const lampGeo = new T.SphereGeometry(1.65,16,10);
  const green = new T.MeshBasicMaterial({color:0x40ff85});
  const lamps = beams.map(({x}, i) => {
    const g = group(belt, 'B' + (i+1), x, 0, -46);
    box(g, trim, 0, 76, -7, 22, 21, 3);
    box(g, trim, 0, 66, 1, 22, 3, 22);
    mesh(g,shellGeo,mat(0x17191e),0,97,-5.5);
    mesh(g,windowGeo,mat(0x76111a),0,100.5,5.5);
    box(g,0x470a10,0,85,5.88,6,10,0.6);
    box(g,0x350610,0,100,6.2,6.4,9,0.5);
    for (const side of [-1,1]) {
      const y = 100+side*4;
      cyl(g,0x220611,0,y,6.5,3.1,1,'z');
      cyl(g,side>0?0xd6221a:0x600710,0,y,7.1,2.35,0.65,'z');
      cyl(g,0xff9384,-0.7,y+0.8,7.46,0.48,0.2,'z');
      cyl(g,light,side*6.7,83,5.95,2.45,1,'z');
      cyl(g,black,side*6.7,83,6.55,1.55,0.5,'z',6);
      for (const y1 of [95,98,101,104]) box(g,0xad2b29,side*7,y1,6.2,2.6,0.8,0.23);
      cyl(g,black,side*6,111.5,6.25,2.2,0.7,'z');
    }
    plate(g,'B'+(i+1),0,90,6.4,10,5.5,'#29121a');
    cyl(g,black,0,76.5,0,2.7,5);
    tube(g,black,1.4,[[0,74,0],[0,71,-4],[6,69,-14],[8,52,-18],[0,7,-23],[30,4,-29]]);
    const out = new T.MeshBasicMaterial();
    for (const [side,led] of [[-1,out],[1,green]]) {
      mesh(g,lampGeo,led,side*6,111.5,6.6).scale.z=0.6;
      // 上沿的导光条便于俯视时分辨两盏灯。
      mesh(g,new T.BoxGeometry(4,0.75,4),led,side*6,115.1,2.6);
    }
    return out;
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
  fitting(stop,14,103,80,'x');
  tube(base, hoseBlue, 2, [[42.5,103,144],[60,99,149],[77,19,147],[98,6,106],
    [103,5,20],[116,8,-7],[122,72,-21],[110,121,-32],[110,121,-45]]);

  const tray = group(scene,'接料箱');
  bin.forEach(([x,y,z,w,h,d],i) => {
    box(tray,i ? 0x196a98 : 0x264c65,x,y,z,w,h,d);
    if (i) box(tray,0x3b9bcb,x,y+h/2,z,w+2,3,d+2);
  });
  for (const x of [221,339]) for (const z of [0,128]) {
    if (x>230) box(tray,trim,x,-15.5,z,18,31,15);
  }
  for (const x of [220,238,322,340]) box(tray,0x18517a,x,26,141,4,48,3);
  plate(tray,'OUT',280,30,140.5,56,18,'#133f62');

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
  // 绕 Y 轴旋转空壳截面，保留底板、内壁及深 4 mm 的装盖止口。
  const shell = new T.Group(), lid = new T.Group();
  shell.name = '空心壳体';
  lid.name = '盖子';
  function lathe(g,color,profile,origin) {
    const points = profile.map(([r,y]) => new T.Vector2(r,y-origin));
    mesh(g,new T.LatheGeometry(points,64),mat(color),0,0,0);
  }
  lathe(shell,red,[[0,0],[19,0],[radius,1],[20,3],[19.6,3.5],[19.6,5],[20,5.5],
    [20,30],[19,31],[16.6,31],[16.6,27],[14,27],[14,4],[13,3],[0,3]],15.5);
  lathe(lid,0x0087bb,[[0,0],[15.3,0],[16,0.7],[16,5.5],[15.5,6],[0,6]],3);
  mesh(lid,new T.CylinderGeometry(13,13,0.3,48),mat(light),0,3.1,0);
  mesh(lid,new T.CylinderGeometry(10,10,0.3,48),mat(0x19415b),0,3.3,0);
  mesh(lid,new T.BoxGeometry(13,0.2,1.4),mat(light),0,3.5,0);
  const fitted = lid.clone();
  fitted.position.y = 14.5;
  shell.add(fitted);
  // 复用网格与材质，离开带面后使用刚体的四元数姿态。
  const pool = {shell:[],cap:[]};
  function syncParts(p) {
    const used = {shell:0,cap:0};
    function show(kind,x,y,z,installed=false,q=null,angle=0) {
      const n = used[kind]++;
      let g = pool[kind][n];
      if (!g) {
        g = (kind==='cap' ? lid : shell).clone();
        pool[kind].push(g);
        scene.add(g);
      }
      g.visible = true;
      g.position.set(x,y,z);
      if (q) g.quaternion.fromArray(q);
      else g.rotation.set(0,0,angle);
      if (kind==='shell') g.getObjectByName('盖子').visible = installed;
    }
    for (const part of p.line) show('shell',part.x,101.5,64,part.installed);
    for (let i=0;i<p.stock;i++) {
      const seat = capSeat(i,p.remaining);
      show('cap',seat.x,seat.y,seat.z,false,null,seat.angle);
    }
    if (p.holding) show('cap',0,172+lift.position.y,slide.position.z);
    for (const b of p.loose) show(b.kind,b.x,b.y,b.z,b.installed,b.q);
    for (const kind of ['shell','cap']) {
      for (let i=used[kind];i<pool[kind].length;i++) pool[kind][i].visible = false;
    }
  }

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
    for (const x of i<2 ? [110] : [93,110]) fitting(base,x,y,-50);
    if (i<2) plate(base,i===0?'V':'S',93,y,-53,14,11);
    cyl(base,0xffbc39,134,y,-54,1.6,2,'z');
  }
  // V：阀岛单管供气 → 文丘里真空发生器 → 吸盘软管。
  // 后置 L 形支架留出立柱与接头的装拆间隙，真空管从立柱后侧引出。
  const venturiZ = -136;
  box(base,trim,100,158,-119,31,36,6);
  box(base,light,100,176,-135,43,6,38);
  for (const x of [91,109]) bolt(base,x,151,-122,'z');
  box(base,trim,100,189,venturiZ,40,20,28);
  box(base,blue,100,189,venturiZ-15,33,17,4);
  const backLabel = group(base,'真空发生器',100,189,venturiZ-17.2);
  backLabel.rotation.y = pi;
  plate(backLabel,'VAC',0,0,0,24,10);
  fitting(base,122,189,venturiZ,'x');
  fitting(base,78,189,venturiZ,'x');
  cyl(base,0xc49d65,110,204,venturiZ-1,4,13);
  tube(base,hoseBlue,2,[[110,101,-44.5],[139,97,-17],[165,121,-34],[157,177,-124],[127.5,189,venturiZ]]);
  // X：缸体固定，两个工作口分别接前、后端盖。
  for (const [x,z] of [[93,-109],[110,70]]) {
    fitting(base,69,239,z,'x');
    tube(base,hoseBlue,2,[[x,161,-44.5],[x+5,165,-21],[x+14,209,-15],[94,231,z],[74.5,239,z]]);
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
  for (const y of [216,269]) fitting(slide,-21,y,-7,'x');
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
    // 两根 Z 缸管从阀岛绕过横梁，真空管从发生器跟随升降端。
    const path = i===2
      ? [[72.5,189,venturiZ],[48,191,-139],[-6,213,-148],[-85,259,-94]]
      : [[93+17*i,141,-44.5],[103+24*i,146,-12],[130+16*i,231,-48],
         [85+16*i,300,-89],[-10,344+19*i,-73],[-63-12*i,324+18*i,-36]];
    const points = path.map(a=>new V(...a));
    const bend = new V(), end = new V();
    const curve = new T.CatmullRomCurve3([...points,bend,end]);
    const geometry = new T.TubeGeometry(curve, 32, 2.3, 8);
    const hose = mesh(base, geometry, mat(i === 1 ? black : hoseBlue), 0,0,0);
    hose.frustumCulled = false;
    return () => {
      if (i===2) end.set(-23,lift.position.y+191,slide.position.z);
      else end.set(-26.5,216+i*53,slide.position.z-7);
      bend.set(-65-i*6,end.y+20,end.z-10);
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
    syncParts(p);
    stripes.position.x = ((p.phase*travel)%26+26)%26;
    rollers.forEach(r => r.rotation.z = -p.phase*6*pi);
    [p.entry,p.center,p.exit].forEach((lit,i) => lamps[i].color.setHex(lit ? 0xff3320 : 0x291317));
  };
}
