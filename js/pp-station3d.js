import { makeDraggable } from './multimeter.js';
import { buildPPModel } from './pp-model.js';
import { conveyor } from './pp-physics.js';

// 视图按需重绘。避免静止时不断占用 GPU，也不更改十字工作台的相机或全局事件。
export function createPPView(canvas, T) {
  const renderer = new T.WebGLRenderer({canvas, antialias:true, alpha:true});
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFSoftShadowMap;
  const scene = new T.Scene();
  const camera = new T.OrthographicCamera(-300,300,240,-240,1,3000);
  const sun = new T.DirectionalLight(0xfff8eb, 2);
  sun.position.set(-350, 730, 460);
  sun.castShadow = true;
  Object.assign(sun.shadow.camera, {left:-340,right:340,top:440,bottom:-340,near:5,far:1600});
  sun.shadow.mapSize.set(2048,2048);
  sun.shadow.normalBias = 0.65;
  sun.shadow.bias = -0.00025;
  const rim = new T.DirectionalLight(0xc6e5ff, 1.55);
  rim.position.set(300,450,-400);
  scene.add(new T.HemisphereLight(0xf2f8ff,0x9bafc5,1.78), sun, rim);
  const floor = new T.Mesh(new T.PlaneGeometry(2000,2000), new T.ShadowMaterial({opacity:0.16}));
  floor.rotation.x = -Math.PI/2;
  floor.position.y = -31;
  floor.receiveShadow = true;
  scene.add(floor);
  const sync = buildPPModel(T, scene);
  let theta, elevation, zoom, drag, frame, state;
  function draw() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (state) sync(state);
      const d = 1100*Math.cos(elevation);
      const y = 114;
      camera.position.set(43+d*Math.sin(theta), y+1100*Math.sin(elevation), d*Math.cos(theta));
      camera.lookAt(43,y,0);
      camera.zoom = zoom;
      camera.updateProjectionMatrix();
      renderer.render(scene,camera);
    });
  }
  function reset(top = false) {
    theta = top ? 0 : -0.61;
    elevation = top ? 1.566 : 0.48;
    zoom = top ? 1.05 : 1;
    draw();
  }
  reset();
  const resize = new ResizeObserver(() => {
    const w = Math.max(1,canvas.clientWidth), h = Math.max(1,canvas.clientHeight);
    const scale = Math.max(726/w, 565/h)/2;
    Object.assign(camera, {left:-w*scale,right:w*scale,top:h*scale,bottom:-h*scale});
    renderer.setSize(w,h,false);
    draw();
  });
  resize.observe(canvas);
  const controller = new AbortController();
  const options = {signal:controller.signal};
  canvas.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    drag = {x:e.clientX, y:e.clientY, theta, elevation};
    canvas.setPointerCapture(e.pointerId);
  }, options);
  canvas.addEventListener('pointermove', e => {
    if (!drag || !canvas.hasPointerCapture(e.pointerId)) return;
    theta = drag.theta - (e.clientX-drag.x)*0.009;
    elevation = Math.min(1.568, Math.max(0.02, drag.elevation+(e.clientY-drag.y)*0.008));
    draw();
  }, options);
  canvas.addEventListener('lostpointercapture', () => { drag = null; }, options);
  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    zoom = Math.min(3,Math.max(0.58, zoom*Math.exp(-0.001*e.deltaY)));
    draw();
  }, {...options,passive:false});
  canvas.addEventListener('dblclick', () => reset(), options);

  const tracked = ['line','loose','gate','phase','slide','lift','holding','stock','remaining','entry','center','exit'];
  return {
    reset,
    update(p) {
      if (state && tracked.every(key => state[key] === p[key])) return;
      state = {...p};
      draw();
    },
    dispose() {
      cancelAnimationFrame(frame);
      resize.disconnect();
      controller.abort();
      const resources = new Set();
      scene.traverse(obj => {
        if (!obj.isMesh) return;
        if (obj.isInstancedMesh) obj.dispose();
        resources.add(obj.geometry);
        resources.add(obj.material);
        if (obj.material.map) resources.add(obj.material.map);
      });
      resources.forEach(resource => resource.dispose());
      sun.shadow.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}

export function stationStatus(p) {
  if (p.holding) return '已吸住盖子';
  if (p.vacuum) return p.stock ? '真空开启 · 未吸住' : '料槽已空 · 未吸住';
  if (p.line.some(b=>b.installed && Math.abs(b.x)<1)) return '安装完成';
  if (p.center) return '装配位有料';
  if (p.entry) return '入口有料';
  if (p.exit) return '出口有料';
  return p.line.length ? '输送区有料' : '等待上料';
}

export function openStationWindow(name, close, refill, resetStation) {
  const win = document.createElement('div');
  win.className = 'table3d-window';
  win.style.cssText = 'width:min(740px,96vw);height:min(660px,94vh);left:' +
    Math.max(4,(innerWidth-740)/2) + 'px;top:' + Math.max(4,(innerHeight-660)/2) + 'px';
  win.innerHTML = `
    <div class="table3d-title"><span class="table3d-name"></span>
      <div><button class="btn-sm" data-reset>复位视角</button>
      <button class="btn-sm" data-top>俯视</button>
      <button class="btn-sm" data-refill>补充盖子</button>
      <button class="btn-sm" data-restart title="清空工件并恢复初始状态，保留外部接线">重置</button>
      <button class="table3d-close" title="关闭">×</button></div></div>
    <div class="table3d-canvas-wrap" style="background:radial-gradient(#fff,#d2dfe9)">
      <canvas class="table3d-canvas" style="touch-action:none"></canvas>
      <span style="position:absolute;left:14px;top:12px;font-size:12px;color:#475d70;pointer-events:none">拖动旋转 · 滚轮缩放 · 双击复位</span>
    </div>
    <div class="table3d-hud" style="flex-wrap:wrap;gap:6px 16px;color:#d3dce6">
      <span data-rpm></span><span class="hud-x"></span><span class="hud-y"></span>
      <span data-state style="margin-left:auto;color:#ffcf7c"></span></div>`;
  const find = key => win.querySelector(key);
  for (const btn of win.querySelectorAll('.btn-sm')) {
    btn.style.cssText = 'background:#364656;color:#e5eef7;border:0;border-radius:5px;padding:5px 9px;font-size:12px;cursor:pointer';
  }
  find('.table3d-name').textContent = name + '  ·  3D';
  find('.table3d-close').onclick = close;
  find('[data-refill]').onclick = refill;
  find('[data-restart]').onclick = resetStation;
  find('[data-reset]').onclick = () => view?.reset();
  find('[data-top]').onclick = () => view?.reset(true);
  const release = makeDraggable(win,'button,canvas,.table3d-hud');
  const fields = ['[data-rpm]', '.hud-x', '.hud-y', '[data-state]'].map(find);
  document.body.appendChild(win);
  let view, state, speed = 0;
  (async () => {
    try {
      if (!window.THREE) await import('./three.global.js');
      if (!win.isConnected) return;
      view = createPPView(find('canvas'),window.THREE);
      if (state) view.update(state);
    } catch (e) {
      find('.table3d-canvas-wrap').textContent = '3D 初始化失败，请检查 WebGL 和本地 Three.js 库。' + e.message;
    }
  })();
  const percent = v => Math.round(v*100)+'%';
  return {
    update(p,rpm = speed) {
      state = p;
      speed = rpm;
      view?.update(p);
      const labels = [Math.round(rpm)+' rpm', 'X '+percent(p.slide)+'   Z '+percent(p.lift),
        '盖子 '+p.stock+'/5 · '+(p.gate >= conveyor.releaseAt ? '放行' : '挡停')+' · '+p.pressure.toFixed(3)+' MPa',
        (p.refillPending ? '等待补盖' : stationStatus(p))+' · 已出料 '+p.discharge];
      fields.forEach((el,i) => { if (el.textContent !== labels[i]) el.textContent = labels[i]; });
    },
    dispose() { view?.dispose(); release(); win.remove(); },
  };
}
