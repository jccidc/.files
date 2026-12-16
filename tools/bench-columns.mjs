import { build } from 'vite';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import fs from 'node:fs';
const dir = process.argv[2] || process.env.RUNNER_TEMP || os.tmpdir();
fs.mkdirSync(dir, { recursive: true });
const src = fs.readFileSync('src/components/explorer/ExplorerTab.tsx', 'utf8');
const sorter =
  'function sortEntries(' + src.split('function sortEntries(')[1].split('// ---- Column definitions')[0];
const entry =
  String.raw`
import {nameOrder} from '/src/api/filesystem';
import React from 'react';
import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import {MillerColumns} from '/src/components/explorer/MillerColumns';
import {createFileNameMatcher} from '/src/utils/fileFilter';
import {useSettingsStore} from '/src/stores/settings';
const path="D:\\fixture";
let rows=[];
window.__TAURI_INTERNALS__={convertFileSrc:s=>s,invoke:async(cmd,args)=>cmd==="read_dir"?{path,entries:rows}:null};
useSettingsStore.setState({loaded:true,settings:{...useSettingsStore.getState().settings,icon_pack:'material-filled',folder_icons:{}}});
const root=createRoot(document.getElementById('root'));
const noop=()=>{};
const render=(filterText)=>{
 const matches=createFileNameMatcher(filterText);
 const activeEntries=rows.filter(e=>matches(e.name));
 flushSync(()=>root.render(<MillerColumns initialPath={path} unfilteredEntries={rows} activeEntries={activeEntries} selectedPaths={new Set()} filterText={filterText} refreshToken={0} renamingPath={null} onRenameDone={noop} onNavigate={noop} onOpenFile={noop} onSelect={noop} onContextMenu={noop}/>));
};
const frame=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));

window.bench=async n=>{
rows=Array.from({length:n},(_,i)=>{let name=(i%10===0?'dev-':'project-')+i+'.ts';return {name,path:path+'\\'+name,extension:'ts',is_dir:false,size:34,modified:'',is_hidden:false}});
render('');await frame();
const mounted=document.querySelectorAll('[data-filepath]').length;
if(!mounted||mounted>70)throw Error("unbounded or empty viewport: "+mounted);
let result={n,mounted,filter:[],clear:[],sort:[]};
for(let j=0;j<3;j++){
 for (let q of ['dev','']){
 let t=performance.now();render(q);let height=document.querySelector('[data-drop-directory]').scrollHeight;
 let ms=Math.round(performance.now()-t);let count=document.querySelectorAll('[data-filepath]').length;
 if(!count||count>70||height<(q?n/10:n)*28||height>(q?n/10:n)*28+100)throw Error('wrong match count '+height);
 result[q?'filter':'clear'].push(ms);await frame();
 }
 let t=performance.now(),x=sortEntries(rows,'name',true);result.sort.push(+(performance.now()-t).toFixed(1));if(x[0].name!=='dev-0.ts'||x[1].name!=='dev-10.ts')throw Error('sort mismatch');
}
const viewport=document.querySelector('[data-drop-directory]');
viewport.scrollTop=viewport.scrollHeight;
await frame();
if(![...document.querySelectorAll('[data-filepath]')].some(e=>e.dataset.filepath===rows[n-1].path))throw Error('last file inaccessible');
viewport.scrollTop=0;await frame();
return result;
};
render('');
` + sorter;
const built = await build({
  logLevel: 'error',
  plugins: [
    {
      name: 'isolated',
      resolveId(id) {
        if (id === 'qa.tsx') return process.cwd() + '/qa.tsx';
      },
      load(id) {
        if (id === process.cwd() + '/qa.tsx') return entry;
      },
    },
  ],
  build: {
    write: false,
    assetsInlineLimit: 1000000,
    rollupOptions: { input: 'qa.tsx', output: { inlineDynamicImports: true } },
  },
});
const bundle = built.output.find((x) => x.isEntry).code;
const py = String.raw`
from playwright.sync_api import sync_playwright
import json,sys
js=sys.stdin.buffer.read().decode()
with sync_playwright() as p:
 b=p.chromium.launch(channel='msedge',headless=True)
 pg=b.new_page(viewport={'width':1100,'height':800})
 pg.on('pageerror',lambda err:print(str(err),file=sys.stderr))
 pg.route('http://fixture.test/**',lambda r:r.fulfill(content_type='application/javascript',body=js) if r.request.url.endswith('bench.js') else r.fulfill(content_type='text/html',body='<div style="height:480px;display:flex" id="root"></div><script type="module" src="/bench.js"></script>'))
 pg.goto('http://fixture.test/')
 pg.wait_for_function("typeof window.bench==='function'",timeout=6000)
 print(json.dumps({'edge':b.version,'samples':[pg.evaluate('(n)=>window.bench(n)',n) for n in [1000,10000]]}))
 b.close()
`;
const run = spawnSync('python', ['-c', py], { input: bundle, encoding: 'utf8', timeout: 60000 });
console.log(run.stdout, run.stderr);
if (run.status !== 0) process.exit(1);
fs.writeFileSync(dir + '/columns-windowed.json', run.stdout);
for (const sample of JSON.parse(run.stdout).samples) {
  for (const metric of ['filter', 'clear', 'sort']) {
    if (sample[metric].sort((a, b) => a - b)[1] > 50)
      throw Error(metric + ' exceeded 50ms median at ' + sample.n);
  }
}
