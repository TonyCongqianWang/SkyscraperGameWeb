const assert=require("node:assert/strict");
const {test}=require("node:test");
const fs=require("node:fs");
const fsp=require("node:fs/promises");
const os=require("node:os");
const path=require("node:path");
const vm=require("node:vm");
const script=fs.readFileSync(path.join(__dirname,"../index.html"),"utf8").match(/<script>([\s\S]*?)<\/script>/)[1];
const source=script.slice(script.indexOf("let puzzleCheckWorker="),script.indexOf("function showLocalControls"));
function engine(){
 const workers=[], note={textContent:""}, timers=new Map();let sequence=0;
 class Worker {
  constructor(){workers.push(this);}
  postMessage(data){this.data=data;}
  terminate(){this.terminated=true;}
 }
 const sandbox=vm.createContext({Worker,URL,window:{location:{href:"https://example.com/game/"}},$:()=>note,render(){},
  setTimeout(fn){timers.set(++sequence,fn);return sequence;},clearTimeout(id){timers.delete(id);}});
 vm.runInContext(`
 let editorActive=false,mpCooldown=null,n=4,initial=Array.from({length:4},()=>Array(4).fill(0)),clues=Array(16).fill(0),solutionKnown=false,solution=[];
 const flatten=g=>g.flat().join(" "),assistSettingsOpen=()=>false,canShowSolution=()=>solutionKnown;
 ${source}
 globalThis.api={check:checkPuzzleSolution,cancel:cancelPuzzleCheck,parse:parsePuzzleSolution,
   known:()=>solutionKnown,solution:()=>solution,duplicate:duplicateGivens,state:()=>validationState,contradictory:contradictoryGivens};
 `,sandbox);
 return {...sandbox.api,workers,note,timers};
}
test("checks at most two solutions using only clues and givens; reveal only for unique",()=>{
 const e=engine();e.check("custom");const w=e.workers[0];
 assert.match(e.note.textContent,/Checking/);assert.equal(w.data.limit,2);assert.equal(w.data.grid,Array(16).fill(0).join(" "));
 w.onmessage({data:{response:"1|100|4|1234234134124123|1|1"}});
 assert.equal(e.state(),"unique");assert.equal(e.known(),true);assert.match(e.note.textContent,/Unique/);assert.equal(e.solution()[0][0],1);
 e.check("custom");e.workers[1].onmessage({data:{response:"2|10|4|1234234134124123"}});
 assert.equal(e.known(),false);assert.match(e.note.textContent,/Multiple solutions/);
 e.check("imported");e.workers[2].onmessage({data:{response:"0|10|4|"}});
 assert.equal(e.known(),false);assert.match(e.note.textContent,/No solution/);
});
test("stale worker results, timeout and errors cannot enable reveal",()=>{
 const e=engine();e.check("custom");const old=e.workers[0];e.check("imported");
 assert.ok(old.terminated);old.onmessage({data:{response:"1|100|4|1234234134124123"}});
 assert.equal(e.known(),false);assert.match(e.note.textContent,/Checking/);
 [...e.timers.values()][0]();assert.match(e.note.textContent,/timed out/);
 e.check("custom");e.workers[2].onmessage({data:{error:"offline"}});assert.match(e.note.textContent,/unavailable/);
 assert.throws(()=>e.parse("1|5|4|9999999999999999",4));assert.throws(()=>e.parse("ERR:bad",4));
 assert.ok(e.contradictory([[1,2],[2,1]],[1,0,0,0,0,0,0,0]));assert.ok(e.duplicate([[1,1],[0,0]]));assert.ok(e.duplicate([[1,0],[1,0]]));assert.equal(e.duplicate([[1,0],[0,1]]),false);
});
test("build cache survives a later partial upstream failure and clean output directory",async t=>{
 const {stageSolver}=await import("../stage-solver.mjs");
 const dir=await fsp.mkdtemp(path.join(os.tmpdir(),"solver-cache-"));t.after(()=>fsp.rm(dir,{recursive:true,force:true}));
 const cacheFile=path.join(dir,"cache","pair.json"),output=path.join(dir,"dist");
 const {loader:js,wasm,fetcher}=require("./fixtures/solver-assets.cjs");
 assert.equal(await stageSolver(output,{cacheFile,fetcher,fallbacks:[]}),"upstream");
 await fsp.rm(output,{recursive:true});
 const partial=async url=>url.pathname.endsWith(".js")?new Response("new createSkyscraperSolver"):new Response("",{status:503});
 assert.equal(await stageSolver(output,{cacheFile,fetcher:partial,fallbacks:[]}),"build cache");
 assert.deepEqual(await fsp.readFile(path.join(output,"solver","solver.js")),js);
 assert.deepEqual(await fsp.readFile(path.join(output,"solver","solver.wasm")),wasm);
 // A header-valid but broken loader or mismatched binary must not replace the pair.
 const originalCache=await fsp.readFile(cacheFile);
 for(const bad of [
  async url=>url.pathname.endsWith(".js")?new Response("function createSkyscraperSolver() {}"):fetcher(url),
  // Both exit with status 0, but neither completed the trusted smoke test.
  async url=>url.pathname.endsWith(".js")?new Response("function createSkyscraperSolver(){return new Promise(()=>{});} module.exports=createSkyscraperSolver;"):fetcher(url),
  async url=>url.pathname.endsWith(".js")?new Response("function createSkyscraperSolver(){process.exit(0);} module.exports=createSkyscraperSolver;"):fetcher(url),
  async url=>url.pathname.endsWith(".wasm")?new Response(Buffer.concat([wasm,Buffer.from([255])])):fetcher(url)
 ]){
  assert.equal(await stageSolver(output,{cacheFile,fetcher:bad,fallbacks:[]}),"build cache");
  assert.deepEqual(fs.readFileSync(path.join(output,"solver","solver.js")),js);
  assert.deepEqual(fs.readFileSync(path.join(output,"solver","solver.wasm")),wasm);
  assert.deepEqual(await fsp.readFile(cacheFile),originalCache);
 }
 await fsp.rm(cacheFile);
 const fail=async url=>{if(url.hostname==="previous.example")return fetcher(url);throw Error("offline");};
 assert.equal(await stageSolver(output,{cacheFile,fetcher:fail,fallbacks:["https://previous.example/solver/"]}),"https://previous.example/solver/");
 await fsp.rm(cacheFile);
 await assert.rejects(stageSolver(output,{cacheFile,fetcher:async()=>{throw Error("offline");},fallbacks:[]}),/Refusing to deploy/);
});

test("structural validation accepts conflicting givens and rejects malformed data",()=>{
 const source=script.slice(script.indexOf("function validatePuzzleDefinition"),script.indexOf("function applyPuzzleDefinition"));
 const context=vm.createContext({});
 vm.runInContext(source+"\nglobalThis.parse=parsePuzzleDefinition;",context);
 const clues=Array(16).fill(0).join(" "),givens=[1,1,...Array(14).fill(0)].join(" ");
 const valid='"'+clues+'" "'+givens+'"';
 assert.equal(context.parse(valid).givens.join(" "),givens);
 for(const malformed of [valid+" garbage",'"'+clues+'" "1 2"',valid.replace("1 1","5 1"),valid.replace("1 1","1.0 1"),valid.replace("1 1","-1 1")])assert.throws(()=>context.parse(malformed));
});

test("solver validation runs with enforced least privilege and no inherited environment",async t=>{
 const {stageSolver}=await import("../stage-solver.mjs");
 const dir=await fsp.mkdtemp(path.join(os.tmpdir(),"solver-permissions-"));
 t.after(()=>fsp.rm(dir,{recursive:true,force:true}));
 const outside=path.join(dir,"private.txt"),attempt=path.join(dir,"unauthorized.txt");
 await fsp.writeFile(outside,"private test data");
 const old=process.env.SKYSCRAPER_TEST_SECRET;
 process.env.SKYSCRAPER_TEST_SECRET="must not be inherited";
 t.after(()=>{if(old===undefined)delete process.env.SKYSCRAPER_TEST_SECRET;else process.env.SKYSCRAPER_TEST_SECRET=old;});
 const {loader,wasm,fetcher}=require("./fixtures/solver-assets.cjs");
 // The loader itself checks denied operations, then runs the usual fixtures.
 // The network probe uses loopback only; permission denial must precede I/O.
 const restricted=Buffer.concat([Buffer.from(`
 const assert=require("node:assert/strict"),fs=require("node:fs");
 const denied={code:"ERR_ACCESS_DENIED"};
 assert.equal(process.env.SKYSCRAPER_TEST_SECRET,undefined);
 assert.ok(process.permission);
 assert.throws(()=>fs.readFileSync(${JSON.stringify(outside)}),denied);
 assert.throws(()=>fs.writeFileSync(${JSON.stringify(attempt)},"bad"),denied);
 assert.throws(()=>require("node:child_process").spawnSync(process.execPath,["-e","process.exit(0)"]),denied);
 assert.throws(()=>new (require("node:worker_threads").Worker)("0",{eval:true}),denied);
 `),loader,Buffer.from(`
 const originalFactory=module.exports;
 module.exports=async options=>{
  await require("./solver-network-permission.cjs").verifyNetworkDenied();
  return originalFactory(options);
 };
 `)]);
 const candidate=async url=>url.pathname.endsWith(".js")?new Response(restricted):fetcher(url);
 const cacheFile=path.join(dir,"cache.json"),output=path.join(dir,"dist");
 assert.equal(await stageSolver(output,{cacheFile,fetcher:candidate,fallbacks:[]}),"upstream");
 assert.deepEqual(await fsp.readFile(path.join(output,"solver","solver.js")),restricted);
 assert.deepEqual(await fsp.readFile(path.join(output,"solver","solver.wasm")),wasm);
 await assert.rejects(fsp.access(attempt),{code:"ENOENT"});
 assert.equal(await fsp.readFile(outside,"utf8"),"private test data");
});

test("network permission probe accepts only permission denial and cleans up sockets",async()=>{
 const {EventEmitter}=require("node:events");
 const {verifyNetworkDenied}=require("../solver-network-permission.cjs");
 const permissionError=()=>Object.assign(Error("denied"),{code:"ERR_ACCESS_DENIED"});
 class ProbeSocket extends EventEmitter{
  constructor(action){super();this.action=action;this.destroyed=false;}
  connect(){this.action(this);}
  destroy(){
   this.destroyed=true;
   queueMicrotask(()=>this.emit("close"));
  }
 }
 const cases=[
  ["asynchronous denial",s=>queueMicrotask(()=>s.emit("error",permissionError())),null],
  ["synchronous denial",()=>{throw permissionError();},null],
  ["connection refused",s=>queueMicrotask(()=>s.emit("error",Object.assign(Error("refused"),{code:"ECONNREFUSED"}))),/Unexpected network probe error/],
  ["connection success",s=>queueMicrotask(()=>s.emit("connect")),/unexpectedly connected/],
  ["premature close",s=>queueMicrotask(()=>s.emit("close")),/closed without permission denial/],
  ["timeout",()=>{},/timed out/]
 ];
 for(const [name,action,expected] of cases){
  const socket=new ProbeSocket(action);
  const promise=verifyNetworkDenied({createSocket:()=>socket,timeoutMs:20});
  if(expected)await assert.rejects(promise,expected,name);else await promise;
  assert.equal(socket.destroyed,true,name);
  assert.equal(socket.listenerCount("connect"),0,name);
  assert.equal(socket.listenerCount("error"),0,name);
  assert.equal(socket.listenerCount("close"),0,name);
 }
});
