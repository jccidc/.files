"""Production UI smoke test. Run after npm run build with Python Playwright and Edge.
All browser requests resolve from dist or are aborted. Tauri IPC uses synthetic data.
"""
from playwright.sync_api import sync_playwright
from pathlib import Path
from urllib.parse import urlparse
import os, tempfile
output = Path(os.environ.get('RUNNER_TEMP') or tempfile.gettempdir()) / 'ui-smoke'
output.mkdir(parents=True,exist_ok=True)
with sync_playwright() as p:
 b=p.chromium.launch(channel='msedge',headless=True)
 pg=b.new_page(viewport={'width':1280,'height':800})
 errors=[]
 pg.on('pageerror',lambda err:errors.append(str(err)[:240]))
 pg.set_default_timeout(15000)
 def respond(r):
  path=Path("dist")/(urlparse(r.request.url).path.lstrip('/') or 'index.html')
  if path.is_file() and path.resolve().is_relative_to(Path('dist').resolve()):r.fulfill(path=path)
  else:r.abort()
 pg.route('**/*',respond)
 pg.add_init_script(r"""
 window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
 window.__TAURI_INTERNALS__={metadata:{currentWindow:{label:'main'},currentWebview:{label:'main'}},transformCallback:()=>1,unregisterCallback(){},convertFileSrc:s=>s,invoke:async(cmd,args)=>{
 if(cmd==='read_dir')return {path:args.path,entries:Array.from({length:1000},(_,i)=>{const name=i%10?'project-'+i+'.md':'dev-'+i;return {name,path:args.path.replace(/[\\]+$/,'')+'\\'+name,extension:i%10?'md':null,is_dir:i%10===0,size:253,modified:'2026-12-15T12:00:00',is_hidden:false}})};
 if(cmd==='spawn_pty'){(window.shells??=[]).push(args.id);return}
 if(cmd==='kill_pty'){(window.stopped??=[]).push(args.id);return}
 if(cmd==='load_settings')return {icon_pack:'material-filled'};
 if(cmd==='get_drives')return [{letter:'C:\\',drive_type:'fixed',is_cloud:false,label:'Test drive',total_bytes:50000,free_bytes:10000}];
 if(cmd==='index_status')return {running:false,count:window.queries?1000:0,updated:window.queries?1800000000:0,skipped:0,drives:['C:\\']};
 if(cmd==='scoped_search'){
   window.queries=(window.queries||0)+1;
   if(window.queries===1)return {results:[],limited:false,index:{running:true,count:10,updated:0,skipped:0,drives:['C:\\']}};
   return {results:[{name:'test.msg',path:'C:\\test.msg',is_dir:false}],limited:false};
 }
 if(cmd==='clipboard_read_files')return [[],false];
 if(cmd==='paste_data'){window.pasteDest=args.dest;return args.dest+'\\Clipboard.txt'}
 if(cmd==='copy_files_with_progress'){
   window.transfer=args;
   return await new Promise(resolve=>window.finish=()=>resolve({skipped:[],undo_safe:false,cancelled:true}));
 }
 if(cmd==='pause_file_op'){window.paused=args.paused;return}
 if(cmd==='cancel_file_op'){window.finish();return}
 if(cmd==='folder_summary')return [13,812];
 if(cmd==='plugin:event|listen')return 1;
 if(cmd.includes('get_')||cmd.includes('list')||cmd.includes('detect_'))return [];
 return null}};
 """)
 pg.goto('https://fixture.test/')
 pg.locator('[data-filepath]').first.wait_for()
 def shot(name):
  assert not pg.locator('#app-failure').count(), pg.locator('#app-failure').inner_text()
  print(name,'passed')
  pg.screenshot(path=output/(name+'.png'))
 shot('start')
 def edit_window():
  pg.get_by_role('button', name='Edit layout',exact=True).click()
  pg.get_by_role('dialog',name='Edit layout').wait_for()
 def drag_layout(a,b):
  a.scroll_into_view_if_needed()
  aa=a.bounding_box()
  bb=b.bounding_box()
  pg.mouse.move(aa['x']+aa['width']/2,aa['y']+aa['height']/2)
  pg.mouse.down()
  pg.mouse.move(bb['x']+bb['width']/2,bb['y']+bb['height']/2,steps=12)
  pg.mouse.up()
 home=pg.locator('[data-tool="Home"]').first
 back=pg.locator('[data-tool="Back"]').first
 trash=pg.locator('[data-tool="Delete"]').first
 zone=pg.locator('[data-hide-zone]')
 def section(name):return pg.locator('[data-layout-section="'+name+'"]')
 edit_window()
 drag_layout(trash,zone)
 assert not trash.is_visible()
 drag_layout(back,home)
 assert back.bounding_box()['x']>home.bounding_box()['x']
 drag_layout(section('home'),section('this-pc'))
 assert section('home').bounding_box()['y']>section('this-pc').bounding_box()['y']
 drag_layout(section('recents'),zone)
 assert section('recents').count()==0
 pg.get_by_role('button',name='Bottom',exact=True).click()
 shot('on-window')
 pg.keyboard.press('Escape')
 assert trash.is_visible() and back.bounding_box()['x']<home.bounding_box()['x']
 edit_window()
 drag_layout(trash,zone)
 pg.get_by_role('button',name='Done',exact=True).click()
 assert not trash.is_visible()
 pg.reload()
 pg.locator('[data-filepath]').first.wait_for()
 assert not trash.is_visible()
 edit_window()
 pg.get_by_role('button',name='+ Delete',exact=True).click()
 assert trash.is_visible()
 pg.get_by_role('button',name='Reset',exact=True).click()
 pg.get_by_role('button',name='Done',exact=True).click()
 assert trash.is_visible()
 print('direct edits, cancel, persistence and restore passed')
 bar=pg.get_by_role('navigation',name='Saved workspaces')
 def save_workspace(name):
  bar.get_by_role('button',name='New workspace',exact=True).click()
  field=pg.get_by_label('Workspace name')
  field.wait_for()
  pg.wait_for_function("document.activeElement?.getAttribute('aria-label')==='Workspace name'")
  field.fill(name)
  pg.get_by_role('button',name='Save workspace').click()
  pg.keyboard.press('Escape')
  bar.get_by_role('button',name=name,exact=True).wait_for()
 save_workspace('Development')
 shot('workspace-bar')
 for view in ['Grid','Tiles','Gallery']:
  pg.get_by_title(view+' view',exact=True).first.click()
  pg.wait_for_timeout(140)
  assert 0<pg.locator('[data-filepath]').count()<220, (view,pg.locator('[data-filepath]').count())
  print(view,pg.locator('[data-filepath]').count())
  pg.locator('[data-filepath]').first.evaluate("""el=>{
   let p=el.parentElement;
   while(p && getComputedStyle(p).overflow!=='auto' && getComputedStyle(p).overflowY!=='auto' && getComputedStyle(p).overflowX!=='auto')p=p.parentElement;
   p.scrollTop=p.scrollHeight;p.scrollLeft=p.scrollWidth;
  }""")
  pg.wait_for_timeout(200)
  assert pg.locator('[data-filepath$="project-999.md"]').count()==1, view
 pg.get_by_title('List view',exact=True).first.click()
 pg.keyboard.press('Control+v')
 pg.wait_for_function(r"window.pasteDest==='C:\\'")
 print('clipboard dispatch passed')
 pg.locator('[data-filepath]').first.click()
 pg.get_by_title('Explorer tools',exact=True).first.click()
 shot('tools')
 pg.get_by_text('Add selection',exact=False).first.click()
 pg.get_by_role('button',name='Layout',exact=True).click()
 pg.get_by_label('Vertical tabs').check()
 pg.get_by_label('Home',exact=True).first.uncheck()
 assert not pg.locator('[data-tool="Home"]').first.is_visible()
 pg.get_by_label('Home',exact=True).first.check()
 pg.get_by_label('Move Back down',exact=True).click()
 assert pg.locator('[data-tool="Back"]').first.evaluate("el=>getComputedStyle(el).order")=='1'
 shot('editor')
 pg.keyboard.press('Escape')
 pg.get_by_title('Columns view',exact=True).first.click()
 pg.get_by_title('Filter',exact=True).first.click()
 pg.get_by_placeholder('Filter...',exact=True).fill('dev')
 pg.wait_for_timeout(350)
 shot('columns')
 pg.keyboard.press('Escape')
 pg.keyboard.press('Control+p')
 pg.get_by_text('Entire computer',exact=True).click()
 pg.get_by_label('Exact name').check()
 pg.get_by_placeholder('Search files...').fill('test.msg')
 pg.get_by_text('test.msg',exact=True).wait_for()
 assert pg.evaluate('window.queries')==2
 assert pg.get_by_text('Build index',exact=True).count()==0
 shot('search')
 pg.keyboard.press('Escape')
 pg.get_by_title('Split right (Ctrl+Shift+D)').first.click()
 pg.get_by_title('Explorer tools',exact=True).first.click()
 pg.get_by_role('button',name='Compare',exact=True).click()
 shot('compare')
 pg.get_by_role('button',name='Link browsing').click()
 pg.locator('[data-filepath]').first.click()
 pg.wait_for_function("document.querySelectorAll('[data-drop-directory$=dev-0]').length===2")
 print('linked',pg.locator('[data-drop-directory]').evaluate_all("items=>items.map(i=>i.dataset.dropDirectory)"))
 assert pg.locator('[data-drop-directory]').evaluate_all("items=>items.filter(i=>i.dataset.dropDirectory.endsWith('dev-0')).length") == 2
 assert bar.count()==1
 save_workspace('Design')
 bar.get_by_role('button',name='Manage workspaces').click()
 shot('workspaces')
 toggle=pg.get_by_label('Show workspace bar above tabs')
 toggle.uncheck()
 assert bar.count()==0
 pg.keyboard.press('Escape')
 pg.get_by_title('Explorer tools',exact=True).first.click()
 pg.get_by_role('button',name='Workspaces',exact=True).click()
 toggle.check()
 assert bar.count()==1
 pg.keyboard.press('Escape')
 bar.get_by_role('button',name='Development',exact=True).click()
 pg.wait_for_function("document.querySelectorAll('[title=\"Explorer tools\"]').length===1")
 pg.wait_for_function("document.querySelectorAll('[data-drop-directory$=dev-0]').length===0")
 assert bar.locator('[aria-current=true]').inner_text()=='Development'
 bar.get_by_role('button',name='Design',exact=True).click()
 assert bar.locator('[aria-current=true]').inner_text()=='Design'
 pg.wait_for_function("document.querySelectorAll('[data-drop-directory$=dev-0]').length===2")
 shot('restored')
 assert pg.locator('[data-drop-directory]').evaluate_all("items=>items.filter(i=>i.dataset.dropDirectory.endsWith('dev-0')).length") == 2
 pg.locator('[data-filepath]').first.click(button='right')
 pg.get_by_text('Add to Shelf',exact=True).click()
 pg.get_by_title('Explorer tools',exact=True).first.click()
 pg.get_by_role('button',name='Shelf',exact=True).click()
 shot('shelf')
 assert pg.get_by_role('button',name='Remove C:',exact=False).count()==2
 pg.get_by_role('button',name='Copy here',exact=True).click()
 pg.wait_for_function("window.transfer?.sources.length===2")
 pg.get_by_role('button',name='Pause',exact=True).click()
 pg.wait_for_function("window.paused===true")
 pg.get_by_role('button',name='Resume',exact=True).click()
 pg.wait_for_function("window.paused===false")
 pg.get_by_role('button',name='Cancel',exact=True).click()
 pg.get_by_text('Cancelled',exact=True).wait_for()
 print('transfer controls passed')
 pg.get_by_title('New terminal (Ctrl+Shift+T)',exact=True).first.click()
 pg.wait_for_function("window.shells?.length===1")
 save_workspace('Console')
 for expected in [2,3]:
  previous=pg.evaluate("window.shells.at(-1)")
  bar.get_by_role('button',name='Console',exact=True).click()
  pg.wait_for_function("n=>window.shells.length===n",arg=expected)
  pg.wait_for_function("id=>window.stopped?.includes(id)",arg=previous)
  assert pg.evaluate("window.shells.at(-1)")!=previous
  assert pg.get_by_role('dialog',name='Explorer tools').count()==0
 previous=pg.evaluate("window.shells.at(-1)")
 bar.get_by_role('button',name='Development',exact=True).click()
 pg.wait_for_function("id=>window.stopped.includes(id)",arg=previous)
 assert pg.locator('.xterm').count()==0
 bar.get_by_role('button',name='Console',exact=True).click()
 pg.wait_for_function("window.shells.length===4")
 assert pg.locator('.xterm').count()==1
 assert pg.get_by_role('dialog',name='Explorer tools').count()==0
 print('direct workspace terminal restarts passed')
 pg.get_by_text('Terminal',exact=True).first.click(button='right')
 pg.get_by_text('Pin Tab',exact=True).first.click()
 save_workspace('Pinned')
 for expected,name in enumerate(['Development','Pinned','Pinned'],start=5):
  previous=pg.evaluate("window.shells.at(-1)")
  bar.get_by_role('button',name=name,exact=True).click()
  pg.wait_for_function("n=>window.shells.length===n",arg=expected)
  pg.wait_for_function("id=>window.stopped.includes(id)",arg=previous)
  assert pg.locator('.xterm').count()==1
  assert pg.get_by_role('dialog',name='Explorer tools').count()==0
 print('pinned terminal reopens exactly once')
 pg.get_by_title('New terminal (Ctrl+Shift+T)',exact=True).last.click()
 pg.wait_for_function("window.shells.length===8")
 save_workspace('Pair')
 bar.get_by_role('button',name='Pair',exact=True).click()
 pg.wait_for_function("window.shells.length===10")
 pg.wait_for_function("window.shells.slice(0,8).every(id=>window.stopped.includes(id))")
 assert pg.locator('.xterm').count()==2
 assert pg.evaluate("new Set(window.shells).size===10")
 print('split terminals restarted without duplicate sessions')
 assert not errors, errors
 b.close()
