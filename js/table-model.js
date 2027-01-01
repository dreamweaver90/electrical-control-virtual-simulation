// 教学用十字工作台。世界 X、Z 对应滑台 X、Y，单位 mm。
export function buildTableModel(T, scene) {
  const baseColor = 0x526577, plate = 0x344a60, rail = 0xb7c7d4, silver = 0xe0e7ed;
  const dark = 0x1d2b38, blue = 0x1688d0, green = 0x198c67;
  const materials = new Map();
  const cube = new T.BoxGeometry();
  const cylinder = new T.CylinderGeometry(1, 1, 1, 32);
  const halfPi = Math.PI / 2;

  function group(parent, name, x = 0, y = 0, z = 0) {
    const g = new T.Group();
    g.name = name;
    g.position.set(x, y, z);
    parent.add(g);
    return g;
  }
  function part(parent, geometry, color, x, y, z) {
    if (!materials.has(color)) {
      materials.set(color, new T.MeshPhongMaterial({ color, shininess: 30, specular: 0x292f35 }));
    }
    const mesh = new T.Mesh(geometry, materials.get(color));
    mesh.position.set(x, y, z);
    mesh.castShadow = mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  }
  function box(parent, color, x, y, z, w, h, d) {
    part(parent, cube, color, x, y, z).scale.set(w, h, d);
  }
  function shaft(parent, color, z, radius, length) {
    const mesh = part(parent, cylinder, color, 0, 0, z);
    mesh.scale.set(radius, length, radius);
    mesh.rotation.x = halfPi;
  }

  const base = group(scene, '工作台底座');
  const yCarriage = group(base, 'Y 滑台');
  const xCarriage = group(yCarriage, 'X 滑台');
  box(base, baseColor, 0, 4, 0, 210, 8, 210);
  box(yCarriage, plate, 0, 25, 0, 210, 6, 48);
  box(xCarriage, plate, 0, 45, 0, 68, 6, 58);
  box(xCarriage, rail, 0, 49, 0, 68, 2, 58);
  for (const x of [-27, 27]) for (const z of [-22, 22]) {
    part(xCarriage, cylinder, dark, x, 50, z).scale.set(1.9, .25, 1.9);
  }
  box(xCarriage, blue, 0, 57, 0, 27, 14, 27);

  // 两轴使用同一套简化机构，X 的导轨及电机整体跟随 Y 滑台。
  function axis(parent, slider, letter, height, spacing, color) {
    const fixed = group(parent, letter + ' 轴导轨', 0, height, 0);
    const moving = group(slider, letter + ' 轴滑块', 0, height, 0);
    if (letter === 'X') fixed.rotation.y = moving.rotation.y = halfPi;
    for (const x of [-spacing, spacing]) {
      box(fixed, rail, x, 4.5, 0, 9, 9, 200);
      box(fixed, silver, x, 9.5, 0, 6, 1, 200);
      box(moving, baseColor, x, 12, 0, 13, 4, 32);
    }
    const screw = group(fixed, letter + ' 轴丝杠', 0, 7, 0);
    shaft(screw, rail, 0, 3, 200);
    box(screw, baseColor, 0, 2.93, 0, 1.1, .24, 190);
    box(moving, baseColor, 0, 8, 0, 13, 12, 16);
    for (const z of [-100, 100]) box(fixed, dark, 0, 7, z, 15, 14, 8);
    const motor = group(fixed, letter + ' 轴电机', 0, 7, 104);
    shaft(motor, silver, 3, 3.5, 6);
    shaft(motor, rail, 7, 11, 3);
    shaft(motor, dark, 20, 10, 24);
    shaft(motor, color, 30, 10.1, 2.2);
    shaft(motor, baseColor, 33, 8, 2);
    return screw;
  }
  const rotorY = axis(base, yCarriage, 'Y', 8, 36, green);
  const rotorX = axis(yCarriage, xCarriage, 'X', 28, 16, blue);

  // 仅在底座角落标明两个正方向。
  const origin = group(base, '轴向标记', -91, 9.2, 54);
  for (const [letter, color] of [['X', blue], ['Y', green]]) {
    const arrow = group(origin, letter + ' 正方向');
    if (letter === 'X') arrow.rotation.y = halfPi;
    box(arrow, color, 0, 0, 13, 2.2, 1.2, 26);
    const tip = part(arrow, new T.ConeGeometry(3.4, 8, 16), color, 0, 0, 28);
    tip.rotation.x = halfPi;
    tip.scale.z = .32;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 64;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = letter === 'X' ? '#68caff' : '#60e9ae';
    ctx.textAlign = 'center';
    ctx.font = 'bold 56px Arial';
    ctx.fillText(letter, 32, 52);
    const map = new T.CanvasTexture(canvas);
    map.colorSpace = T.SRGBColorSpace;
    const label = new T.Mesh(new T.PlaneGeometry(13, 13), new T.MeshBasicMaterial({ map, transparent: true }));
    label.position.set(letter === 'X' ? 39 : 0, 0, letter === 'Y' ? 39 : 0);
    label.rotation.x = -halfPi;
    origin.add(label);
  }

  return (x, y) => {
    yCarriage.position.z = y;
    xCarriage.position.x = x;
    rotorX.rotation.z = -x * Math.PI / 3;
    rotorY.rotation.z = -y * Math.PI / 3;
  };
}
