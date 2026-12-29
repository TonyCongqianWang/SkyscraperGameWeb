const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const script = html.match(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/i)?.[1];
assert.ok(script, 'game source exists');

function sourceBetween(start, end) {
  const begin = script.indexOf(start), finish = script.indexOf(end, begin + start.length);
  assert.ok(begin >= 0 && finish > begin, 'source boundaries found: ' + start);
  return script.slice(begin, finish);
}

function notesEngine() {
  const source = [
    sourceBetween('function cloneManualCandidates(source)', '\nfunction cloneInvalidCandidates(source)'),
    sourceBetween('function togglePencilMark(index,value)', '\nfunction setCell(value)')
  ].join('\n');
  const context = vm.createContext({});
  vm.runInContext(`let n=5,manualCandidates=new Map();
${source}
globalThis.api={
 toggle:togglePencilMark,
 clone:()=>cloneManualCandidates(manualCandidates),
 marks:index=>[...(manualCandidates.get(index)||[])].sort((a,b)=>a-b),
 replace:next=>{manualCandidates=next},
 size:()=>manualCandidates.size
};`, context);
  return context.api;
}

test('manual domains use the same candidate slots as automatic domains', () => {
  assert.match(html, /className="domain-digit"\+\(autoDomains\?/);
  assert.match(html, /digit\.textContent=autoDomains\|\|marked\?v:""/);
  assert.match(html, /\.domain-digit\.manual\{color:#555565/);
});

test('pencil notes toggle any height without feasibility validation', () => {
  const notes = notesEngine();
  assert.equal(notes.toggle(3,1), true);
  assert.equal(notes.toggle(3,5), true);
  assert.deepEqual([...notes.marks(3)], [1,5]);
  assert.equal(notes.toggle(3,1), false);
  assert.deepEqual([...notes.marks(3)], [5]);
  assert.equal(notes.toggle(3,5), false);
  assert.equal(notes.size(),0, 'empty sets are deleted');
  assert.equal(notes.toggle(3,6), null, 'out of range is rejected');
  assert.equal(notes.toggle(3,0), null);
  assert.equal(notes.toggle(3,2.5), null);
});

test('manual note snapshots are independently cloned for Undo Load', () => {
  const notes = notesEngine();
  notes.toggle(1,2);
  notes.toggle(1,4);
  const backup=notes.clone();
  notes.toggle(1,3);
  assert.deepEqual([...notes.marks(1)], [2,3,4]);
  notes.replace(backup);
  assert.deepEqual([...notes.marks(1)], [2,4]);
  notes.toggle(1,2);
  assert.equal(backup.get(1).has(2),false, 'restored state may be independently edited');
  assert.match(script, /manualCandidates:cloneManualCandidates\(manualCandidates\)/);
  assert.match(script, /manualCandidates=state\.manualCandidates/);
  assert.match(script, /autoDomains=state\.autoDomains;pencilMode=state\.pencilMode/);
});

test('pencil entry stays outside placement/undo history', () => {
  const cell=sourceBetween('function setCell(value)', '\nfunction showSolution()');
  assert.ok(cell.indexOf('togglePencilMark(selected,value)') < cell.indexOf('recordMove({index:selected,value})'));
  assert.match(cell,/if\(!autoDomains&&pencilMode\)/);
  assert.match(cell,/render\(\);setStatus\(added\?"Pencil mark added\."/);
  assert.doesNotMatch(sourceBetween('function snapshotState()', '\nfunction puzzleText()'), /manualCandidates/);
});

test('auto domains forces pen and disables pencil toggle', () => {
  assert.match(html, /id="pencil" aria-pressed="false"/);
  assert.match(html, /id="domains" aria-haspopup="dialog"/);
  assert.doesNotMatch(html,/id="check"/);
  assert.match(script,/if\(autoDomains\)\{pencilMode=false;/);
  assert.match(script,/const pencilLocked=\(\)=>autoDomains\|\|isInfeasible;/);
  assert.match(script,/updateNumberButton\(btn,v\)/);
  assert.match(script,/assistMode==="full"&&!isValid\(r,c,value\)/);
});

test('new puzzles clear pencil notes while ordinary Undo does not', () => {
  assert.match(script,/function resetBoard\(\)\{grid=initial\.map\(row=>row\.slice\(\)\);manualCandidates=new Map\(\)/);
  assert.match(script,/grid=initial\.map\(row=>row\.slice\(\)\);manualCandidates=new Map\(\);invalidCandidates=new Map\(\)/);
  assert.doesNotMatch(sourceBetween('function snapshotState()', '\nfunction puzzleText()'), /manualCandidates/);
});

test('the complete inline script remains valid JavaScript', () => {
  assert.doesNotThrow(()=>new vm.Script(script));
});

// Legacy source assertions should not depend on keyboard-handler whitespace.
const keyboardSource = sourceBetween('let pencilKeyDownAt = null', '\nupdateAvailability();beginStartup();')
  .replace(/\s+/g, '');

test('T shortcut is highlighted and routes through the existing mode toggle', () => {
  assert.match(html, /Use Pencil \(<strong>t<\/strong>\)/);
  assert.match(script, /pencil"\)\.replaceChildren\(document\.createTextNode\(pencilMode\?"Use Pen \(":"Use Pencil \("/);
  assert.match(keyboardSource, /e\.key\.toLowerCase\(\)==="t"&&!e\.ctrlKey&&!e\.metaKey&&!e\.altKey/);
  assert.match(keyboardSource, /if\(!\$\("pencil"\)\.disabled\)\{e\.preventDefault\(\);if\(pencilKeyDownAt===null\)/);
  assert.match(keyboardSource, /pencilKeyDownAt=performance\.now\(\);pencilKeyOriginalMode=pencilMode;\$\("pencil"\)\.click\(\)/);
});

test('tap T is permanent; hold T is temporary, without using key-repeat events', () => {
  const helper=sourceBetween('let pencilKeyDownAt = null', 'document.addEventListener("keydown"').replace(/\s+/g, '');
  assert.match(helper, /performance\.now\(\)-pencilKeyDownAt>=250/);
  assert.match(helper, /pencilMode=pencilKeyOriginalMode/);
  assert.match(keyboardSource, /document\.addEventListener\("keyup",e=>\{if\(editorActive\|\|\$\("puzzle-editor"\)\.open\)return;if\(e\.key\.toLowerCase\(\)==="t"\)finishPencilKey\(\);/);
  assert.match(keyboardSource, /window\.addEventListener\("blur",\(\)=>\{finishPencilKey\(true\);pendingUndo=null;\}\)/);
  assert.doesNotMatch(helper,/event\.repeat|e\.repeat/);
});

test('Assist button labels the active level and toggles the board panel', () => {
  assert.match(html, /id="domains" aria-haspopup="dialog" aria-controls="assist-dialog" aria-expanded="false" disabled>Assist: Light<\/button>/);
  assert.match(script, /\$\("domains"\)\.textContent="Assist: "\+assistLabel\(assistMode\)/);
  assert.match(script, /\$\("domains"\)\.onclick=\(\)=>\{showAssistSettings\(!assistSettingsOpen\(\)\);\}/);
});

test('singleplayer action order, shared switch and ternary assist statistics', () => {
  const actions=html.match(/<div class="actions">([^\n]+)/)[1];
  assert.deepEqual([...actions.matchAll(/<button id="([^"]+)"/g)].map(m=>m[1]),
    ["undo","redo","pencil","show-solution","stats-toggle","domains"]);
  assert.match(html, /id="assist-dead-ends" type="button" role="switch" aria-checked="true"/);
  assert.match(html, /id="assist-dead-ends-value" aria-hidden="true">On/);
  assert.match(script, /domainAssist:assistMode,/);
  assert.match(script, /stats\.domainAssist=mode/);
  assert.match(script, /stat-domains"\)\.textContent=assistLabel\(stats\.domainAssist\)/);
});

test('arrow navigation moves from virtual top-left and clamps edges', () => {
  const helper=sourceBetween('function moveSelection(key)', '\nlet pencilKeyDownAt = null');
  const context=vm.createContext({});
  vm.runInContext(`
    let n=4,grid=Array.from({length:n},()=>Array(n).fill(0)),selected=-1,
      mpCooldown=null,isInfeasible=false,locked=false,focused=-1;
    const gameCanPlay=()=>!locked,showingSolution=()=>false,
      confirmLoad=()=>{},closePicker=()=>{},render=()=>{},setStatus=()=>{},
      selectBoardCell=i=>{selected=i};
    const cells=Array.from({length:16},(_,i)=>({focus:()=>{focused=i}}));
    const $=id=>id==="statistics"?{hidden:true}:{querySelectorAll:()=>cells};
    ${helper}
    globalThis.api={move:moveSelection,select:i=>{selected=i},get:()=>selected,
      focus:()=>focused,cooldown:()=>{mpCooldown={value:1,until:1000}},lock:()=>{locked=true}};
  `,context);
  const a=context.api;
  for (const [key, index] of [['ArrowUp',0],['ArrowDown',4],['ArrowLeft',0],['ArrowRight',1]]) {
    a.select(-1);
    assert.equal(a.move(key),true);
    assert.equal(a.get(),index);
  }
  a.select(0);
  a.move('ArrowUp'); assert.equal(a.get(),0);
  a.move('ArrowLeft'); assert.equal(a.get(),0);
  a.move('ArrowRight'); assert.equal(a.get(),1);
  a.move('ArrowDown'); assert.equal(a.get(),5);
  a.move('ArrowUp'); assert.equal(a.get(),1);
  a.move('ArrowLeft'); assert.equal(a.get(),0);
  a.select(3); a.move('ArrowRight'); assert.equal(a.get(),3);
  a.select(15); a.move('ArrowDown'); assert.equal(a.get(),15);
  assert.equal(a.focus(),15);
  a.cooldown(); assert.equal(a.move('ArrowLeft'),true); assert.equal(a.get(),14);
  assert.equal(a.focus(),14);
  a.lock(); assert.equal(a.move('ArrowLeft'),false); assert.equal(a.get(),14);
});

test('plus and minus are aliases for existing history keyboard handlers', () => {
  const helper=sourceBetween('document.addEventListener("keydown", e => {', '\nupdateAvailability();beginStartup();');
  const context=vm.createContext({});
  vm.runInContext(`
    let editorActive=false,pendingUndo=null,now=0,undos=0,redos=0,arrows=0,locked=false,assistMode="light",n=4;
    const undoKeyId=e=>e.code||e.key.toLowerCase();
    const body={tagName:"BODY",closest:()=>null,matches:()=>false};
    const handlers={},document={body,activeElement:body,addEventListener:(k,fn)=>handlers[k]=fn},
      window={addEventListener:(k,fn)=>handlers[k]=fn},performance={now:()=>now};
    const $=()=>({hidden:true}),assistSettingsOpen=()=>false,historyInputLocked=()=>locked,finishPencilKey=()=>{},
      undoMove=()=>{undos++},redoMove=()=>{redos++},moveSelection=()=>{arrows++;return true};
    ${helper}
    globalThis.api={fire:(type,key,options={})=>{
      let prevented=false;
      handlers[type]({key,preventDefault:()=>{prevented=true},...options});
      return prevented;
    },time:t=>{now=t},counts:()=>[undos,redos,arrows],input:()=>{document.activeElement.tagName="INPUT"},lock:()=>{locked=true}};
  `,context);
  const a=context.api;
  assert.equal(a.fire('keydown','-'),true);
  assert.deepEqual([...a.counts()],[0,0,0]);
  a.time(100);a.fire('keyup','-');
  assert.deepEqual([...a.counts()],[1,0,0]);
  a.fire('keydown','-');a.time(500);a.fire('keyup','-');
  assert.equal(a.fire('keydown','+',{shiftKey:true}),true);
  a.fire('keydown','+',{repeat:true});
  assert.equal(a.fire('keydown','ArrowRight'),true);
  a.fire('keydown','+',{ctrlKey:true});
  assert.deepEqual([...a.counts()],[1,1,1]);
  // Releasing an overlapping alias cannot consume the first press.
  a.time(600);a.fire('keydown','u',{code:'KeyU'});
  a.fire('keydown','-',{code:'Minus'});a.fire('keyup','-',{code:'Minus'});
  assert.deepEqual([...a.counts()],[1,1,1]);
  a.time(700);a.fire('keyup','u',{code:'KeyU'});
  assert.deepEqual([...a.counts()],[2,1,1]);
  // Opposite release order, plus a repeated keydown after owner release.
  a.time(800);a.fire('keydown','-',{code:'NumpadSubtract'});
  a.fire('keydown','u',{code:'KeyU'});
  a.fire('keyup','-',{code:'NumpadSubtract'});
  a.fire('keydown','u',{code:'KeyU',repeat:true});a.fire('keyup','u',{code:'KeyU'});
  assert.deepEqual([...a.counts()],[3,1,1]);
  a.time(900);a.fire('keydown','u',{code:'KeyU'});
  a.time(1150);a.fire('keydown','u',{code:'KeyU',repeat:true});a.fire('keyup','u',{code:'KeyU'});
  a.fire('keydown','-',{code:'Minus'});a.fire('blur','');a.fire('keyup','-',{code:'Minus'});
  assert.deepEqual([...a.counts()],[3,1,1]);
  a.fire('keydown','-',{ctrlKey:true});a.fire('keyup','-');
  a.lock();a.fire('keydown','-');a.fire('keyup','-');
  // Redo retains Shift-generated plus and keypad support.
  a.fire('keydown','+',{code:'NumpadAdd'});
  a.fire('keydown','+',{code:'Equal',shiftKey:true});
  a.fire('keydown','+',{code:'NumpadAdd',repeat:true});
  assert.deepEqual([...a.counts()],[3,3,1]);
  a.input();a.fire('keydown','ArrowRight');a.fire('keydown','+');
  assert.deepEqual([...a.counts()],[3,3,1]);
});
