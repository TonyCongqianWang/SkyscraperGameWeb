// Run with: node --test tests/history.test.cjs
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');

function engine() {
  const html = fs.readFileSync(require('node:path').join(__dirname, '../index.html'), 'utf8');
  const script = html.match(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/i);
  assert.ok(script, 'inline game engine script found');
  const sandbox = vm.createContext({});
  // Extract only the pure state management functions from the browser script.
  const functions = script[1].match(/function cloneInvalidCandidates\(source\)\{[^\n]*\}\nfunction snapshotState\(\)\{[^\n]*\}\nfunction restoreState\(state\)\{[^\n]*\}/);
  assert.ok(functions, 'state-stack helpers found');
  vm.runInContext('let grid=[[0,0],[0,0]], invalidCandidates=new Map();\n' + functions[0] + '\n' +
    'globalThis.api={snapshotState,restoreState,setGrid:x=>grid=x,exclude:(i,v)=>{if(!invalidCandidates.has(i))invalidCandidates.set(i,new Set());invalidCandidates.get(i).add(v)},has:(i,v)=>invalidCandidates.get(i)?.has(v)??false,grid:()=>grid};', sandbox);
  return sandbox.api;
}

test('backtracking restores exclusions at each parent depth without sharing Sets', () => {
  const e = engine();
  const root = e.snapshotState();
  e.setGrid([[1,0],[0,0]]);
  const parent = e.snapshotState();
  e.exclude(1,2); // child contradiction
  e.restoreState(parent);
  e.exclude(1,2); // exclusion belongs to parent, not ancestor
  assert.equal(e.has(1,2),true);
  const sibling = e.snapshotState();
  e.exclude(1,1);
  e.restoreState(sibling);
  assert.equal(e.has(1,1),false, 'sibling mutation does not leak');
  assert.equal(e.has(1,2),true, 'parent retains failed-child exclusion');
  e.restoreState(root);
  assert.equal(e.has(1,2),false, 'grandparent domain restored');
  assert.equal(e.grid()[0][0],0, 'grandparent grid restored');
});

test("solution viewing preserves assignment history, redo, selection and undo count", () => {
  const script=fs.readFileSync(require('node:path').join(__dirname,'../index.html'),'utf8').match(/<script>([\s\S]*?)<\/script>/)[1];
  const extract=(name,next)=>script.slice(script.indexOf(name),script.indexOf(next,script.indexOf(name)+name.length));
  const sources=[
    extract('function cloneInvalidCandidates','function puzzleText'),
    extract('function assistSettingsOpen','function gameCanPlay'),
    extract('let solutionView=null;','function emptyPlayerGrid'),
    extract('function isWrongAssignment','function setCell'),
    extract('function showSolution()','function checkOne'),
    extract('function historyInputLocked()','function closePicker')
  ].join('\n');
  const context=vm.createContext({structuredClone});
  vm.runInContext(`
    let survival=null,n=2,grid=[[0,0],[0,0]],solution=[[1,2],[2,1]],solutionKnown=true,history=[],redoHistory=[],moves=[],
      invalidCandidates=new Map(),wrongAssignments=new Map(),checked=new Set([1]),lastMove=-1,selected=0,
      isInfeasible=false,diagnostics={empty:[],clues:[],missing:[]},assistMode="off",
      stats={frozen:false,undos:0,solutionPeeked:false},mpCooldown=null;
    let status="";
    const $=()=>({hidden:true}),gameCanPlay=()=>true,confirmLoad=()=>{},canShowSolution=()=>true,isSolved=()=>false,
      closePicker=()=>{},render=()=>{},setStatus=text=>{status=text;},evaluateState=()=>false,diagnosticMessage=()=>"",
      undoRequired=()=>{},freezeStatistics=()=>{};
    ${sources}
    globalThis.api={
      put(index,value){recordMove({index,value});grid[Math.floor(index/n)][index%n]=value;lastMove=index;selected=index;},
      undo:undoMove,redo:redoMove,show:showSolution,showing:showingSolution,status:()=>status,
      read:()=>JSON.stringify({grid,history:history.length,redo:redoHistory.length,moves,lastMove,selected,undos:stats.undos,peeked:stats.solutionPeeked}),
      wrong:index=>wrongAssignments.get(index),yellow:solutionMismatch
    };
  `,context);
  const a=context.api,read=()=>JSON.parse(a.read());
  const fresh=read();
  a.undo();assert.equal(a.status(),"Nothing to undo.");assert.deepEqual(read(),fresh);
  a.redo();assert.equal(a.status(),"Nothing to redo.");assert.deepEqual(read(),fresh);
  a.put(0,2);a.put(1,1);a.undo();
  const prior=read();
  assert.equal(prior.undos,1);assert.equal(prior.redo,1);
  a.show();assert.equal(a.showing(),true);assert.equal(a.yellow(0),true);assert.equal(a.yellow(1),false);
  assert.equal(read().history,prior.history);assert.equal(read().redo,prior.redo);
  a.undo();assert.equal(a.showing(),false);assert.deepEqual(read(),{...prior,peeked:true});assert.equal(a.wrong(0),2);
  a.show();a.show();assert.deepEqual(read(),{...prior,peeked:true});
  a.redo();assert.deepEqual(read().grid,[[2,1],[0,0]]);assert.equal(read().undos,1);
  a.undo();a.undo();assert.deepEqual(read().grid,[[0,0],[0,0]]);assert.equal(read().undos,3);
  a.show();a.undo();assert.equal(read().undos,3);assert.equal(read().redo,2);
});

test("double-clicks require the same cell and input type, with device-specific windows",()=>{
  const html=fs.readFileSync(require('node:path').join(__dirname,'../index.html'),'utf8');
  const source=html.slice(html.indexOf("const CELL_DOUBLE_CLICK_MS="),html.indexOf("function render(",html.indexOf("const CELL_DOUBLE_CLICK_MS=")));
  const context=vm.createContext({});
  vm.runInContext(source+"\nglobalThis.api={click:isCellDoubleClick,reset:resetCellClick};",context);
  const {click,reset}=context.api;
  for(const [type,threshold] of [["touch",250],["mouse",500],["pen",250]]){
    reset();
    assert.equal(click(0,100,type),false);
    assert.equal(click(1,120,type),false,"a different cell never opens the picker");
    assert.equal(click(1,120+threshold,type),true,"same cell within the device window");
    assert.equal(click(1,140+threshold,type),false,"third click starts a new pair");
    assert.equal(click(1,141+2*threshold,type),false,"expired pair does not count");
    assert.equal(click(1,142+2*threshold,null),false,"keyboard activation resets the pair");
    assert.equal(click(1,143+2*threshold,type),false);
    reset();
    assert.equal(click(1,150+2*threshold,type),false);
    assert.equal(click(1,160+2*threshold,type),true);
  }
  reset();
  assert.equal(click(0,0,"touch"),false);
  assert.equal(click(0,300,"touch"),false,"300ms is too late for touch");
  reset();
  assert.equal(click(0,0,"mouse"),false);
  assert.equal(click(0,300,"mouse"),true,"300ms is fine for mouse");
  reset();
  assert.equal(click(0,0,"touch"),false);
  assert.equal(click(0,100,"mouse"),false,"switching devices cannot complete a pair");
  assert.equal(click(0,200,"mouse"),true);
  assert.doesNotMatch(html,/\.ondblclick\s*=/);
});
