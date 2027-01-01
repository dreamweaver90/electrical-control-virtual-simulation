// 在项目根目录执行 node tests/build-pp-preview.mjs，生成无网络、无服务器的单文件试运行页。
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { posix } from 'node:path';
const read = name => readFileSync(name,'utf8').replace(/^\uFEFF/,'');
const imports = {};
function bundle(name) {
  return read(name).replace(/from '(\.\.?\/[^']+\.js)'/g,(_,relative)=>{
    const path = posix.join(posix.dirname(name),relative);
    if (!(path in imports)) {
      imports[path] = '';
      const source = bundle(path);
      imports[path] = 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
    }
    return "from '"+path+"'";
  });
}
const html = bundle('pp-station.html')
  .replace('<a href="./index.html">打开接线仿真系统 ↗</a>','<span>离线试运行</span>')
  .replace(/<script>\s*if\(location\.protocol[\s\S]*?<\/script>/,'')
  .replace("import './js/three.global.js';",'')
  .replace("await (await fetch('./components/mechanical/pp_station.json')).json()",()=>read('components/mechanical/pp_station.json'))
  .replace('<script type="module">',()=>'<script>\n'+read('js/vendor/cannon-es/LICENSE')+'\n'
    +read('js/three.global.js')+'\n</script>\n<script type="importmap">'+JSON.stringify({imports})
    +'</script>\n<script type="module">');
mkdirSync('output',{recursive:true});
writeFileSync('output/提取安装单元-离线试运行.html',html);
