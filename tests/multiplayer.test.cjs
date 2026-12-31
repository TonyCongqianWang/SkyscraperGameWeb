const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const {execFileSync}=require("node:child_process");
const root=path.resolve(__dirname,"..");
test("generated multiplayer nicknames have varied names and jobs within the server limit",()=>{
 const {names,jobs}=require("../cloudflare/nicknames.json");
 const combinations=new Set(names.flatMap(name=>jobs.map(job=>name+" the "+job)));
 assert.ok(new Set(names).size>=40);
 assert.ok(new Set(jobs).size>=20);
 assert.equal(combinations.size,names.length*jobs.length);
 for(const name of combinations)assert.match(name,/^[A-Za-z ]{1,24}$/);
});
test("packed 9x9 puzzles keep the odd digit padding separate from the given mask",async()=>{
 const {unpackPuzzle}=await import("../cloudflare/puzzle-codec.mjs");
 const clues="0".repeat(36),solution="123456789".repeat(9);
 const digits=clues+solution+"0";
 const mask="80"+"00".repeat(9)+"80";
 const payload=Array.from(Buffer.from(digits+mask,"hex"));
 assert.deepEqual(unpackPuzzle({size:9,difficulty:"extreme_5plus",payload}),{
  size:9,difficulty:"extreme_5plus",clues,solution,givens:"1"+"0".repeat(79)+"9"
 });
 assert.throws(()=>unpackPuzzle({size:9,payload:payload.slice(1)}),/Invalid packed puzzle length/);
});
test("canonical comparison rejects malformed and different grids",async()=>{
 const {matchesSolution}=await import("../cloudflare/validation.mjs");
 const puzzle={size:4,solution:"1234234134124123"};
 const grid=[...puzzle.solution].map(Number);
 assert.equal(matchesSolution(grid,puzzle),true);
 assert.equal(matchesSolution(grid.slice(1),puzzle),false);
 assert.equal(matchesSolution(grid.map(String),puzzle),false);
 assert.equal(matchesSolution(grid.map((v,i)=>i===0?2:v),puzzle),false);
 assert.equal(matchesSolution(null,puzzle),false);
});
test("room snapshots conceal solution and countdown puzzle; rank by server finish",async()=>{
 const {roomView}=await import("../cloudflare/validation.mjs");
 const room={host:"a",phase:"countdown",settings:{autoDomains:false},players:[{id:"a",name:"A",token:"private-token"}],round:{id:"r",revealAt:100,startAt:null,participants:["a"],puzzle:{size:4,difficulty:"easy",clues:"0000000000000000",givens:"0000000000000000",solution:"1234234134124123"},results:[]}};
 let view=roomView(room,"a",new Set(["a"]),50);
 assert.equal(view.round.puzzle,undefined);
 assert.ok(!JSON.stringify(view).includes("private-token"));
 room.phase="running";room.round.startAt=100;
 room.round.results=[{playerId:"b",finishedAt:200},{playerId:"a",finishedAt:150}];
 view=roomView(room,"a",new Set(["a"]),200);
 assert.equal(view.round.puzzle.solution,undefined);
 assert.ok(!JSON.stringify(view).includes(room.round.puzzle.solution));
 assert.deepEqual(view.round.results.map(x=>x.playerId),["a","b"]);
});
test("Cloudflare build leaves original intact and generates syntactically valid scripts",()=>{
 const original=fs.readFileSync(path.join(root,"index.html"),"utf8");
 execFileSync(process.execPath,["cloudflare/build.mjs","--test-solver-fixture"],{cwd:root});
 assert.equal(fs.readFileSync(path.join(root,"index.html"),"utf8"),original);
 const html=fs.readFileSync(path.join(root,"cloudflare/dist/multiplayer.html"),"utf8");
 assert.ok(html.includes('id="mp-ranking"'));
 assert.ok(html.includes('<a href="./">Play offline singleplayer</a>'));
 assert.match(html, /<\/dl><button id="mp-next-puzzle"[^>]*>Next puzzle<\/button><p id="mp-finish-place" hidden><\/p><\/section>/);
 assert.match(html, /class="mp-main-actions"><div class="mp-history-slot"><div id="mp-history"[^\n]*id="pencil"[^\n]*class="mp-extra-actions"/);
 assert.ok(html.includes('.mp-history-slot > [hidden]{visibility:hidden;pointer-events:none}'));
 assert.ok(html.includes("mpStartup();"));
 for(const kind of ["reveals","checks"]){
  assert.ok(html.includes('id="mp-'+kind+'-range" type="range" min="0" max="15" step="1" value="0"'));
  assert.ok(html.includes('id="stat-'+kind+'">0</dd>'));
 }
 assert.ok(!html.includes('id="stat-solution"'));
 assert.ok(!html.includes('id="stat-domains"'));
 const landing=fs.readFileSync(path.join(root,"cloudflare/dist/index.html"),"utf8");
 for(const page of [landing,html])assert.ok(page.includes('rel="icon" type="image/svg+xml" href="./favicon.svg"'));
 assert.deepEqual(fs.readFileSync(path.join(root,"cloudflare/dist/favicon.svg")),fs.readFileSync(path.join(root,"favicon.svg")));
 assert.ok(landing.includes('id="stat-solution"'));
 assert.ok(landing.includes('id="stat-domains"'));
 for(const m of html.matchAll(/<script>([\s\S]*?)<\/script>/g))assert.doesNotThrow(()=>new Function(m[1]));
 assert.ok(fs.readFileSync(path.join(root,"cloudflare/dist/index.html"),"utf8").includes("Play multiplayer"));
 assert.deepEqual(fs.readdirSync(path.join(root,"cloudflare/dist")).sort(),["favicon.svg","index.html","multiplayer.html","puzzle-solver-worker.js","solver"]);
 assert.deepEqual(fs.readdirSync(path.join(root,"cloudflare/dist/solver")).sort(),["solver.js","solver.wasm"]);
 const {loader,wasm}=require("./fixtures/solver-assets.cjs");
 assert.deepEqual(fs.readFileSync(path.join(root,"cloudflare/dist/solver/solver.js")),loader);
 assert.deepEqual(fs.readFileSync(path.join(root,"cloudflare/dist/solver/solver.wasm")),wasm);
 assert.doesNotThrow(()=>new Function(fs.readFileSync(path.join(root,"cloudflare/dist/puzzle-solver-worker.js"),"utf8")));
 for(const m of landing.matchAll(/<script>([\s\S]*?)<\/script>/g))assert.doesNotThrow(()=>new Function(m[1]));
});

test("hint limits, private receipts, and independent player budgets",async()=>{
 const {validHintLimit,consumeHint,roomView}=await import("../cloudflare/validation.mjs");
 for(const v of [0,1,15,999])assert.equal(validHintLimit(v),true);
 for(const v of [-1,1000,1.5,"1",null])assert.equal(validHintLimit(v),false);
 const settings={reveals:1,checks:2};
 const round={id:"r",participants:["a","b"],puzzle:{size:4,difficulty:"easy",clues:"0000000000000000",givens:"1000000000000000",solution:"1234234134124123"},results:[],hints:{}};
 const room={host:"a",phase:"running",settings,players:[{id:"a",name:"A"},{id:"b",name:"B"}],round};
 const use=(player,kind,index,value)=>consumeHint(round,player,settings,{kind,index,value});
 assert.equal(use("a","check",0,1),null);
 assert.equal(use("a","check",1,0),null);
 assert.equal(use("a","reveal",16),null);
 round.hints.a=use("a","check",1,3);
 assert.deepEqual(round.hints.a,{reveal:1,check:1,last:{seq:1,kind:"check",index:1,value:3,correct:false}});
 round.hints.a=use("a","check",1,2);
 assert.equal(round.hints.a.last.correct,true);
 assert.equal(use("a","check",1,2),null);
 round.hints.a=use("a","reveal",2);
 assert.equal(round.hints.a.last.value,3);
 assert.equal(round.hints.a.reveal,0);
 assert.equal(use("a","reveal",3),null);
 const viewA=roomView(room,"a",new Set(),0),viewB=roomView(room,"b",new Set(),0);
 assert.deepEqual(viewA.round.hints,{reveal:0,check:0});
 assert.deepEqual(viewB.round.hints,{reveal:1,check:2});
 assert.deepEqual(roomView(room,"a",new Set(),0,true).round.hints,round.hints.a);
 assert.deepEqual(roomView(room,"b",new Set(),0,true).round.hints,{reveal:1,check:2});
 assert.equal(viewA.round.puzzle.solution,undefined);
 assert.equal(consumeHint(round,"b",{}, {kind:"reveal",index:1}),null);
});

test("host grant updates all player balances without changing lobby allowance",async()=>{
 const {grantHint,consumeHint,roomView}=await import("../cloudflare/validation.mjs");
 const settings={reveals:1,checks:1},round={participants:["a","b"],puzzle:{size:4,solution:"1234234134124123",givens:"0000000000000000",clues:"0000000000000000"},results:[],hints:{}};
 round.hints.a=consumeHint(round,"a",settings,{kind:"check",index:0,value:2});
 assert.equal(grantHint(round,settings,"check"),true);
 assert.equal(round.hints.a.check,1);assert.equal(round.hints.b.check,2);
 assert.equal(round.hints.a.last.correct,false);assert.equal(settings.checks,1);
 assert.equal(grantHint(round,settings,"reveal"),true);
 assert.equal(round.hints.a.reveal,2);assert.equal(round.hints.b.reveal,2);
 assert.equal(grantHint(round,settings,"invalid"),false);
 const room={host:"a",settings,players:[{id:"a",name:"A"},{id:"b",name:"B"}],phase:"running",round};
 round.solutionRevealed=true;
 assert.equal(roomView(room,"b",new Set(),0).round.reviewSolution,undefined);
 room.phase="finished";round.results.push({playerId:"a",finishedAt:1});
 assert.equal(roomView(room,"a",new Set(),0).round.reviewSolution,undefined);
 assert.deepEqual(roomView(room,"b",new Set(),0).round.reviewSolution,[...round.puzzle.solution].map(Number));
});

test("incomplete scores penalize wrong assignments and detailed results retain per-puzzle hint usage",async()=>{
 const {correctAssignments,rankedProgress,roundDetails,roomView}=await import("../cloudflare/validation.mjs");
 const puzzle={size:4,solution:"1234234134124123",givens:"1000000000000000",clues:"0000000000000000"};
 const board=[1,2,1,1,...Array(12).fill(0)];
 assert.equal(correctAssignments(board,puzzle),-1);
 assert.equal(correctAssignments([1,2,0,0,...Array(12).fill(0)],puzzle),1);
 const round={id:"round",puzzles:[puzzle,puzzle],startAt:100,endedAt:1000,participants:["a","b","c"],results:[{playerId:"a",name:"A",elapsedMs:500,finishedAt:600}],hints:{b:{reveal:0,check:1,last:null}},progress:{
 a:{index:1,startedAt:400,completed:[{elapsedMs:200},{elapsedMs:200}]},
 b:{index:0,startedAt:100,completed:[],board,hintUses:{0:{reveal:1,check:1}}},
 c:{index:0,startedAt:100,completed:[],board:[1,2,0,0,...Array(12).fill(0)]}
 }};
 const room={host:"a",settings:{reveals:1,checks:2},phase:"finished",players:[{id:"a",name:"A"},{id:"b",name:"B"},{id:"c",name:"C"}],round};
 assert.deepEqual(rankedProgress(room).map(r=>r.playerId),["a","c","b"]);
 const b=roundDetails(room).find(r=>r.playerId==="b");
 assert.equal(b.correct,-1);assert.equal(b.checks,1);assert.equal(b.reveals,1);
 assert.deepEqual(b.puzzles,[{elapsedMs:900,completed:false,checks:1,reveals:1},{elapsedMs:null,completed:false,checks:0,reveals:0}]);
 assert.equal(roomView(room,"a",new Set(),1000).round.completedPuzzles.length,2);
 room.phase="running";
 assert.equal(roomView(room,"b",new Set(),500).round.details,undefined);
 assert.ok(rankedProgress(room).every(r=>r.correct===undefined));
});

test("both game modes share one satin gold theme without altering feedback colors",()=>{
 const original=fs.readFileSync(path.join(root,"index.html"),"utf8");
 const multiplayer=fs.readFileSync(path.join(root,"cloudflare/multiplayer.css"),"utf8");
 const styles=original.match(/<style>([\s\S]*?)<\/style>/)[1];
 const definitions=new Set([...styles.matchAll(/(--theme-[\w-]+)\s*:/g)].map(m=>m[1]));
 for(const [,token] of (styles+multiplayer).matchAll(/var\((--theme-[\w-]+)/g))assert.ok(definitions.has(token),token);
 const palette=new Map([...styles.matchAll(/(--palette-[\w-]+):(#\w{6});/g)].map(m=>[m[1],m[2]]));
 assert.equal(palette.size,16);
 for(const [,token] of styles.matchAll(/var\((--palette-[\w-]+)/g))assert.ok(palette.has(token),token);
 // Match the main branch's panel, normal cell, and given cell exactly.
 assert.equal(palette.get("--palette-parchment-light"),"#fffdfa");
 assert.equal(palette.get("--palette-sand-light"),"#fffaf0");
 assert.equal(palette.get("--palette-sand-soft"),"#f0dfbd");
 assert.match(styles,/--theme-panel:var\(--palette-parchment-light\)/);
 assert.match(styles,/--theme-cell:var\(--palette-sand-light\)/);
 assert.match(styles,/--theme-given:var\(--palette-sand-soft\)/);
 assert.match(styles,/--theme-gold-top:var\(--palette-ochre-soft\)/);
 assert.match(styles,/--theme-gold-bottom:var\(--palette-ochre-medium\)/);
 assert.match(multiplayer,/#mp-panel #mp-start:not\(:disabled\)[^{]*\{background:var\(--theme-primary\)/);
 assert.match(styles,/\.cell\.solution-mismatch\{background:#fff0a5!important/);
 assert.match(styles,/\.cell\.mp-wrong\{background:#ffe0dc!important/);
 assert.match(styles,/\.cell\.given\{background:var\(--theme-given\)/);
 assert.match(styles,/\.cell\.latest\{background:var\(--theme-last-move\)!important;box-shadow:inset 0 0 0 3px var\(--theme-last-move-border\)/);
 assert.match(styles,/\.cell\.contradiction\{background:#e7a69c!important/);
});
