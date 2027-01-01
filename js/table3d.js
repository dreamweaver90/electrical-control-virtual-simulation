import { buildTableModel } from './table-model.js';

// 输入沿用十字工作台的归一化位置。渲染、交互与电机扫描互相独立。
export class Table3DView {
  constructor(canvas) {
    const T=window.THREE;
    if (!T) throw new Error('Three.js 未加载');
    this._canvas=canvas;
    const renderer=this._renderer=new T.WebGLRenderer({canvas,antialias:true,alpha:true});
    renderer.setPixelRatio(Math.min(2,window.devicePixelRatio));
    renderer.shadowMap.enabled=true;
    renderer.shadowMap.type=T.PCFSoftShadowMap;
    canvas.style.background='radial-gradient(ellipse at 43% 38%, #fff 0%, #e8eff5 64%, #d6e1ec 100%)';
    canvas.style.touchAction='none';
    const scene=this._scene=new T.Scene();
    this._camera=new T.OrthographicCamera(-180,180,140,-140,1,1600);
    const sun=this._sun=new T.DirectionalLight(0xfff6e6,1.95);
    sun.position.set(-180,470,230);
    sun.castShadow=true;
    Object.assign(sun.shadow.camera,{left:-218,right:218,bottom:-210,top:210,near:1,far:995});
    sun.shadow.mapSize.set(2048,2048);
    sun.shadow.normalBias=.28;
    sun.shadow.bias=-.00022;
    const rim=new T.DirectionalLight(0xd4e8ff,1.4);
    rim.position.set(240,180,-250);
    scene.add(sun,rim,new T.HemisphereLight(0xf3f9ff,0xa1b0c2,1.74));
    const floor=new T.Mesh(new T.PlaneGeometry(1200,1200),new T.ShadowMaterial({opacity:.12}));
    floor.rotation.x=-Math.PI/2;
    floor.receiveShadow=true;
    scene.add(floor);
    this._move=buildTableModel(T,scene);
    this._cx=this._cy=this._tx=this._ty=0;
    this._pending=0;
    this._running=false;
    this._first=true;
    this._controller=new AbortController();
    this.reset();
    this._bindOrbit();
    this._resize=new ResizeObserver(()=>this.resize());
    this._resize.observe(canvas.parentElement);
  }

  setState(x01,y01) {
    const x=(x01-.5)*120, y=(y01-.5)*120;
    if (!this._first && this._tx===x && this._ty===y) return;
    this._tx=x; this._ty=y;
    if(this._first) {
      this._cx=x; this._cy=y;
      this._first=false;
    }
    this._draw();
  }

  reset(top=false) {
    this._theta=top?0:.33;
    this._elevation=top?Math.PI/2-.001:.94;
    this._camera.zoom=1;
    this._draw();
  }

  resize() {
    const c=this._canvas;
    const w=Math.max(1,c.clientWidth),h=Math.max(1,c.clientHeight);
    this._renderer.setSize(w,h,false);
    this._draw();
  }

  start() {
    this._running=true;
    this._draw();
  }

  stop() {
    this._running=false;
    cancelAnimationFrame(this._pending);
    this._pending=0;
  }

  // 仅在位置、视角或尺寸变化时绘制。停止运动后对齐目标，不让端点漂移。
  _draw() {
    if(!this._running || this._pending) return;
    this._pending=requestAnimationFrame(now=>{
      this._pending=0;
      const dt=Math.min(.08,(now-(this._last||now-16))/1000);
      this._last=now;
      const smooth=(cur,target)=>Math.abs(target-cur)<.015?target:cur+(target-cur)*(1-Math.exp(-dt*38));
      this._cx=smooth(this._cx,this._tx);
      this._cy=smooth(this._cy,this._ty);
      this._move(this._cx,this._cy);
      const a=this._theta, b=this._elevation, cam=this._camera;
      const d=700*Math.cos(b);
      // 俯视时让伸出的两台电机也完整入画。
      const top=Math.max(0,(b-1.1)/(.5*Math.PI-1.1));
      const cx=9+8*top, cz=10+7*top;
      cam.position.set(cx+d*Math.sin(a),17+700*Math.sin(b),cz+d*Math.cos(a));
      cam.lookAt(cx,17,cz);
      const aspect=this._canvas.clientWidth/Math.max(1,this._canvas.clientHeight)||1;
      const half=Math.max(170/aspect,145);
      Object.assign(cam,{left:-half*aspect,right:half*aspect,top:half,bottom:-half});
      cam.updateProjectionMatrix();
      this._renderer.render(this._scene,cam);
      if(this._cx!==this._tx || this._cy!==this._ty) this._draw();
    });
  }

  _bindOrbit() {
    const c=this._canvas, signal=this._controller.signal;
    let drag;
    c.addEventListener('pointerdown',e=>{
      if(e.button!==0) return;
      drag={x:e.clientX,y:e.clientY,a:this._theta,b:this._elevation};
      c.setPointerCapture(e.pointerId);
    },{signal});
    c.addEventListener('pointermove',e=>{
      if(!drag || !c.hasPointerCapture(e.pointerId)) return;
      this._theta=drag.a-(e.clientX-drag.x)*.009;
      this._elevation=Math.max(.06,Math.min(Math.PI/2-.001,drag.b+(e.clientY-drag.y)*.008));
      this._draw();
    },{signal});
    c.addEventListener('lostpointercapture',()=>{drag=null},{signal});
    c.addEventListener('wheel',e=>{
      e.preventDefault();
      this._camera.zoom=Math.max(.55,Math.min(3.8,this._camera.zoom*Math.exp(-e.deltaY*.001)));
      this._draw();
    },{signal,passive:false});
    c.addEventListener('dblclick',()=>this.reset(),{signal});
  }

  dispose() {
    this.stop();
    this._resize.disconnect();
    this._controller.abort();
    const resources=new Set();
    this._scene.traverse(o=>{
      if(!o.isMesh) return;
      if(o.isInstancedMesh) o.dispose();
      resources.add(o.geometry);
      resources.add(o.material);
      if(o.material.map) resources.add(o.material.map);
    });
    for(const resource of resources) resource.dispose();
    this._sun.shadow.dispose();
    this._renderer.dispose();
    this._renderer.forceContextLoss();
  }
}
