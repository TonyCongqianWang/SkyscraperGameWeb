const {test}=require("node:test");
const assert=require("node:assert/strict");
const {pathToFileURL}=require("node:url");
const path=require("node:path");
const {chromium}=require("playwright-core");
const url=pathToFileURL(path.resolve(__dirname,"../index.html")).href;

// A legal but incorrect 2 at the top left distinguishes canonical checks
// from local checks. Control the network independently of the gameplay clock.
const api=`
const solution=size=>Array.from({length:size*size},(_,i)=>(Math.floor(i/size)+i)%size+1);
const record=({version,size,difficulty,index=0})=>({
 size,difficulty,puzzle_id:[version,size,difficulty,index].join(":"),
 clues:Array(size*4).fill(0),canonical_solution:solution(size),
 givens:solution(size).map((v,i)=>i<2*size?0:v)
});
window.requests=[];
export async function getMetadata(version){
 return {sizes:version==="v3"?{4:{easy_1:3},5:{medium_1:1}}:{5:{medium:1}}};
}
export async function getRandomPuzzle(options){return record(options)}
export async function getPuzzleById(id){
 const [version,size,difficulty,index]=id.split(":");
 return record({version,size:Number(size),difficulty,index});
}
export async function getPuzzleByIndex(options){
 requests.push(options);
 if(window.delayLoad)await new Promise(resolve=>window.releaseLoad=resolve);
 if(window.failOnce){window.failOnce=false;throw Error("offline")}
 return record(options);
}`;

async function game(t,mobile=false){
 const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",args:["--no-sandbox"]});
 t.after(()=>browser.close());
 const p=await browser.newPage({viewport:mobile?{width:360,height:640}:{width:1366,height:768},hasTouch:mobile,isMobile:mobile});
 const errors=[];
 p.on("pageerror",error=>errors.push(error.message));
 t.after(()=>assert.deepEqual(errors,[]));
 p.setDefaultTimeout(5000);
 await p.route("**/puzzles.js",r=>r.fulfill({contentType:"text/javascript",headers:{"access-control-allow-origin":"*"},body:api}));
 await p.clock.install({time:new Date("2026-01-01T00:00:00Z")});
 await p.clock.pauseAt(new Date("2026-01-01T00:00:01Z"));
 await p.goto(url);
 await p.locator("#puzzle-id").waitFor();
 return p;
}
async function start(p,mode){
 await p.click("#domains");
 await p.getByRole("radio",{name:mode,exact:true}).check();
 await p.click("#assist-save");
 await p.click("#survival-open");
 assert.match(await p.innerText("#setup-assist"),new RegExp(mode));
 assert.equal(await p.locator("#survival-level option").count(),50);
 assert.equal(await p.inputValue("#min-size"),"4");
 assert.equal(await p.inputValue("#max-size"),"9");
 assert.ok(await p.evaluate(()=>document.querySelector("#survival-setup").getBoundingClientRect().bottom<=innerHeight));
 await p.selectOption("#max-size","4");
 await p.selectOption("#survival-level","extreme_20");
 assert.ok(await p.isDisabled("#survival-start"));
 await p.selectOption("#survival-level","easy_1");
 await p.click("#survival-start");
}
async function end(p){
 await p.click("#survival-end");
 await p.click("#end-confirm");
 await p.locator("#survival-again").waitFor();
}
for(const mode of ["Off","Light","Full"])test("countdown, Assist lock and pen input in "+mode,async t=>{
 const mobile=mode==="Light";
 const p=await game(t,mobile);
 await start(p,mode);
 const cell=p.locator(".cell").first();
 for(const digit of [3,2,1]){
  assert.equal(await p.innerText("#countdown"),String(digit));
  assert.ok(await p.isHidden("#board"));
  assert.ok(await cell.isDisabled());
  await p.keyboard.press("ArrowRight");
  await p.keyboard.press("1");
  assert.equal(await p.evaluate(()=>selected),-1);
  await p.clock.fastForward(1000);
 }
 assert.ok(await cell.isEnabled());
 assert.ok(await p.isVisible("#board"));
 assert.equal(await p.innerText("#bank-time"),"60.0s");
 assert.equal(await p.innerText("#move-time"),"5.0s");
 assert.equal(await p.innerText("#domains"),"Assist: "+mode);
 assert.match(await p.getAttribute("#domains","title"),/cannot be changed/);
 await p.focus("#domains");
 assert.ok(await p.isVisible("#assist-lock"));
 if(mobile)await p.tap("#domains");
 else await p.keyboard.press("Enter");
 assert.ok(await p.isHidden("#assist-dialog"));
 assert.equal(await p.isHidden("#pencil"),mode==="Full");
 assert.equal((await cell.innerText()).includes("1"),mode==="Full");
 if(mode!=="Full"){
  await p.click("#pencil");
  await cell.click();
  await p.click("#pad button:nth-child(2)");
  assert.equal(await p.evaluate(()=>manualCandidates.get(0).has(2)),true);
  await p.clock.fastForward(6000);
  assert.equal(await p.innerText("#bank-time"),"59.0s");
  await p.click("#pencil");
 }
 if(mode!=="Off"){
  await cell.focus();
  await cell.click();
  await p.keyboard.press("3"); // excluded by a given
  assert.equal(await p.evaluate(()=>survival.lives),3);
  assert.equal(await p.evaluate(()=>!!mpCooldown),mode==="Light");
  await p.clock.fastForward(1100);
 }
 if(mode==="Off"){
  await cell.click();
  await p.keyboard.press("2");
 }else if(mobile){
  await cell.tap();
  await p.tap("#pad button:nth-child(2)");
 }else{
  await cell.dblclick();
  await p.click("#picker-pad button:nth-child(2)");
 }
 assert.equal(await p.evaluate(()=>survival.lives),2);
 assert.equal(await p.innerText("#bank-time"),"60.0s");
 assert.ok(await p.isHidden("#countdown"));
 assert.ok(await cell.isDisabled());
 assert.equal(await cell.innerText(),"2");
 assert.ok(await cell.evaluate(e=>e.classList.contains("mp-wrong")));
 assert.equal(await p.locator("#lives").evaluate(e=>getComputedStyle(e).color),"rgb(186, 50, 44)");
 assert.equal(await p.locator("#survival-bar").evaluate(e=>getComputedStyle(e).animationName),"mistake-pulse");
 await p.keyboard.press("1");
 await p.clock.runFor(499);
 assert.equal(await cell.innerText(),"2");
 assert.equal(await p.evaluate(()=>requests.length),1);
 await p.clock.runFor(1);
 assert.ok(await p.isHidden("#board"));
 await p.clock.runFor(40);
 assert.ok(await p.isVisible("#board"));
 assert.ok(await cell.isEnabled());
 await cell.click();
 await p.keyboard.press("1");
 for(const key of ["Backspace","Delete","Control+z","Control+y","2"])await p.keyboard.press(key);
 assert.equal(await p.evaluate(()=>grid[0][0]),1);
 assert.ok(await p.isDisabled("#show-solution"));
 await p.click("#survival-end");
 await p.clock.fastForward(7500);
 assert.equal(await p.innerText("#bank-time"),"57.5s");
 await p.click("#end-cancel");
 await end(p);
 assert.equal(await p.innerText("#partial-score"),"0.1250");
 assert.equal(await p.evaluate(()=>survival.lives),2);
 await p.click("#survival-again");
 assert.equal(await p.innerText("#countdown"),"3");
 await end(p);
 await p.clock.fastForward(80000);
 assert.equal(await p.evaluate(()=>survival.playing),false);
 assert.equal(await p.evaluate(()=>survival.lives),3);
 await p.click("#survival-exit");
 assert.equal(await p.innerText("#domains"),"Assist: "+mode);
 assert.equal(await p.getAttribute("#domains","aria-describedby"),null);
});

test("ending a run during mistake feedback cancels the queued puzzle",async t=>{
 const p=await game(t);
 await start(p,"Off");
 await p.clock.fastForward(3000);
 await p.locator(".cell").first().click();
 await p.keyboard.press("2");
 assert.ok(await p.isVisible("#board .mp-wrong"));
 await end(p);
 await p.click("#survival-exit");
 await p.clock.runFor(600);
 assert.equal(await p.evaluate(()=>requests.length),1);
 assert.ok(await p.isVisible("#board"));
 assert.equal(await p.locator("#board .mp-wrong").count(),0);
});

test("cancel loading, ignore late results and retry the same record",async t=>{
 const p=await game(t);
 await p.evaluate(()=>window.delayLoad=true);
 await start(p,"Light");
 assert.ok(await p.isHidden("#countdown"));
 await end(p);
 await p.evaluate(()=>{window.delayLoad=false;window.failOnce=true});
 await p.click("#survival-again");
 await p.click("#survival-retry");
 assert.equal(await p.evaluate(()=>requests.length),3);
 assert.deepEqual(await p.evaluate(()=>requests[1]),await p.evaluate(()=>requests[2]));
 await p.clock.fastForward(1000);
 await p.evaluate(()=>releaseLoad());
 assert.equal(await p.innerText("#countdown"),"2");
 await p.clock.fastForward(2000);
 await p.evaluate(()=>window.delayLoad=true);
 await p.locator(".cell").first().click();
 await p.keyboard.press("2");
 await p.clock.runFor(550);
 assert.equal(await p.evaluate(()=>survival.lives),2);
 await end(p);
 assert.ok(await p.isVisible("#board"));
 await p.click("#survival-exit");
 await p.evaluate(()=>releaseLoad());
 await p.clock.fastForward(80000);
 assert.equal(await p.evaluate(()=>survival),null);
 assert.equal(await p.locator(".cell").count(),25);
});

test("regular settings and full board state survive a run, including undo and redo",async t=>{
 const p=await game(t);
 await p.click("#pencil");
 await p.locator(".cell").nth(2).click();
 await p.click("#pad button:first-child");
 await p.click("#pencil");
 for(let i=0;i<2;i++){
  await p.locator(".cell").nth(i).click();
  await p.keyboard.press(String(i+1));
 }
 await p.click("#undo");
 await p.clock.fastForward(12340);
 await p.click("#stats-toggle");
 const snapshot=()=>p.evaluate(()=>{
  const state=capturePuzzle();
  delete state.feedback;
  delete state.stats.startedAt; // The elapsed time is restored with a new clock origin.
  return JSON.stringify(state,(_,v)=>v instanceof Map||v instanceof Set?[...v]:v);
 });
 const before=await snapshot();
 assert.equal(await p.evaluate(()=>history.length+redoHistory.length),2);
 await p.click("#survival-open");
 await p.click("#survival-start");
 await p.clock.fastForward(3000);
 await p.clock.fastForward(8000);
 await end(p);
 await p.click("#survival-exit");
 assert.equal(await snapshot(),before);
});

test("regular links and imported IDs round-trip for every bank",async t=>{
 const p=await game(t);
 for(const version of ["v1","v2","v3"]){
  const level=version==="v3"?"medium_1":"medium";
  await p.goto(url+"?bank="+version);
  await p.locator("#puzzle-id").waitFor();
  assert.equal(new URL(p.url()).searchParams.get("puzzle"),version+":5:"+level+":0");
  const id=version+":5:"+level+":1";
  await p.fill("#puzzle",id);
  await p.click("#load");
  await p.locator("#puzzle-id").filter({hasText:id}).waitFor();
  assert.equal(new URL(p.url()).searchParams.get("puzzle"),id);
  await p.reload();
  await p.locator("#puzzle-id").filter({hasText:id}).waitFor();
  assert.equal(await p.evaluate(()=>bankVersion),version);
 }
});

test("a solve carries the bank forward and the first timeout ends the run",async t=>{
 const p=await game(t);
 await start(p,"Light");
 await p.clock.fastForward(3000);
 await p.clock.fastForward(7000);
 for(let i=0;i<8;i++){
  await p.locator(".cell").nth(i).click();
  await p.keyboard.press(String((Math.floor(i/4)+i)%4+1));
 }
 assert.equal(await p.innerText("#solved-count"),"1");
 assert.equal(await p.innerText("#partial-score"),"0.0000");
 assert.equal(await p.innerText("#bank-time"),"58.0s");
 assert.ok(await p.isHidden("#countdown"));
 await p.click("#survival-end");
 await p.clock.fastForward(63000);
 assert.ok(await p.isHidden("#end-dialog"));
 assert.equal(await p.innerText("#lives"),"3 / 3");
 assert.match(await p.innerText("#survival-message"),/Time expired.*1 solved/);
 assert.ok(await p.isVisible("#survival-again"));
 assert.ok(await p.isVisible("#survival-exit"));
 assert.equal(await p.evaluate(()=>requests.length),2);
});

test("a throttled late correct height cannot rescue the run or change partial scores",async t=>{
 const p=await game(t);
 await start(p,"Off");
 await p.clock.fastForward(3000);
 await p.locator(".cell").first().click();
 await p.keyboard.press("1");
 await p.locator(".cell").nth(1).click();
 await p.evaluate(()=>clearInterval(survival.timer));
 await p.clock.fastForward(65001);
 await p.keyboard.press("2");
 assert.match(await p.innerText("#survival-message"),/Time expired.*0.1250 partial/);
 assert.deepEqual(await p.evaluate(()=>[grid[0][1],survival.lives,survival.bank,requests.length]),[0,3,0,1]);
 assert.ok(await p.isVisible("#survival-again"));
});

test("ending after a failed first draw restores board visibility",async t=>{
 const p=await game(t);
 await p.evaluate(()=>window.failOnce=true);
 await start(p,"Off");
 await p.locator("#survival-retry").waitFor();
 await end(p);
 assert.ok(await p.isVisible("#board"));
 assert.equal(await p.evaluate(()=>mistakeFlash),null);
 await p.click("#survival-exit");
 assert.ok(await p.isVisible("#board"));
});

test("mistake feedback, a failed load and a delayed retry take no playable time",async t=>{
 const p=await game(t);
 await start(p,"Off");
 await p.clock.fastForward(3000);
 await p.clock.fastForward(8000);
 await p.evaluate(()=>window.failOnce=true);
 await p.locator(".cell").first().click();
 await p.keyboard.press("2");
 await p.clock.runFor(550);
 await p.locator("#survival-retry").waitFor();
 assert.ok(await p.isVisible("#board"));
 assert.equal(await p.locator("#board .mp-wrong").count(),0);
 assert.equal(await p.evaluate(()=>grid[0][0]),0);
 await p.clock.fastForward(90000);
 await p.evaluate(()=>window.delayLoad=true);
 await p.click("#survival-retry");
 await p.clock.fastForward(9000);
 await p.evaluate(()=>releaseLoad());
 assert.deepEqual(await p.evaluate(()=>[survival.lives,survival.bank,survival.playing]),[2,60000,true]);
 assert.equal(await p.innerText("#move-time"),"5.0s");
 await p.evaluate(()=>{window.delayLoad=false;window.failOnce=true});
 await p.locator(".cell").first().click();
 await p.keyboard.press("2");
 await p.clock.runFor(550);
 await p.locator("#survival-retry").waitFor();
 await end(p);
 assert.ok(await p.isVisible("#board"));
 assert.equal(await p.innerText("#lives"),"1 / 3");
});

test("last mistake ends immediately and replay cancels its visual feedback",async t=>{
 const p=await game(t);
 await p.click("#survival-open");
 await p.fill("#run-lives","1");
 await p.click("#survival-start");
 await p.clock.fastForward(3000);
 await p.locator(".cell").first().click();
 await p.keyboard.press("2");
 assert.match(await p.innerText("#survival-message"),/No lives left/);
 assert.ok(await p.isVisible("#board .mp-wrong"));
 await p.click("#survival-again");
 await p.clock.runFor(600);
 assert.ok(await p.isHidden("#board"));
 assert.ok(await p.isVisible("#countdown"));
 assert.equal(await p.evaluate(()=>requests.length),2);
 await p.clock.fastForward(2400);
 assert.ok(await p.isVisible("#board"));
 assert.equal(await p.locator("#board .mp-wrong").count(),0);
});

test("older API deployments still allow regular play but cannot start Survival",async t=>{
 const p=await game(t);
 await p.evaluate(async()=>{
  const {getMetadata,getRandomPuzzle,getPuzzleById}=await getApi();
  curatedApi=Promise.resolve({getMetadata,getRandomPuzzle,getPuzzleById});
 });
 await p.click("#survival-open");
 assert.ok(await p.isDisabled("#survival-start"));
 assert.match(await p.innerText("#survival-available"),/updated puzzle service/);
 await p.keyboard.press("Escape");
 await p.click("#new");
 await p.locator(".cell").first().click();
 await p.keyboard.press("1");
 assert.equal(await p.evaluate(()=>grid[0][0]),1);
});

test("both mode panels stay visible and the last played mode leads across reloads",async t=>{
 const p=await game(t);
 const first=()=>p.locator(".mode-section").first().getAttribute("id");
 assert.equal(await first(),"training-controls");
 await p.evaluate(()=>window.delayLoad=true);
 await start(p,"Light");
 assert.equal(await first(),"survival-controls");
 assert.ok(await p.isHidden("#board"));
 for(const selector of ["#size","#new","#puzzle","#load","#edit-puzzle","#stats-toggle"]){
  assert.ok(await p.isVisible(selector),selector);
  assert.ok(await p.isDisabled(selector),selector);
 }
 await p.evaluate(()=>releaseLoad());
 assert.equal(await p.innerText("#countdown"),"3");
 assert.ok(await p.isHidden("#board"));
 await p.clock.fastForward(3000);
 assert.ok(await p.isVisible("#board"));
 await end(p);
 await p.click("#survival-exit");
 assert.ok(await p.isEnabled("#new"));
 assert.ok(await p.isVisible("#survival-open"));
 await p.reload();
 await p.locator("#puzzle-id").waitFor();
 assert.equal(await first(),"survival-controls");
 await p.locator(".cell").first().click();
 await p.keyboard.press("1");
 assert.equal(await first(),"training-controls");
 await p.reload();
 assert.equal(await first(),"training-controls");
});

test("survival setup and start share the training action colors",async t=>{
 const p=await game(t);
 const style=id=>p.locator(id).evaluate(button=>{
  const {backgroundImage,borderColor,boxShadow}=getComputedStyle(button);
  return {backgroundImage,borderColor,boxShadow};
 });
 await p.mouse.move(0,0);
 const normal=await style("#new");
 assert.match(normal.backgroundImage,/linear-gradient/);
 assert.deepEqual(await style("#survival-open"),normal);
 await p.hover("#new");
 const hover=await style("#new");
 assert.notDeepEqual(hover,normal);
 const setup=p.getByRole("button",{name:"Set up survival",exact:true});
 await setup.hover();
 assert.deepEqual(await style("#survival-open"),hover);
 await setup.click();
 await p.mouse.move(0,0);
 const start=p.getByRole("button",{name:"Start survival",exact:true});
 await start.waitFor();
 assert.deepEqual(await style("#survival-start"),normal);
 await start.hover();
 assert.deepEqual(await style("#survival-start"),hover);
 await p.selectOption("#survival-level","extreme_20");
 assert.ok(await start.isDisabled());
 assert.notDeepEqual(await style("#survival-start"),normal);
});

test("temporary assist and run edits are discarded on Cancel or Escape",async t=>{
 const p=await game(t,true);
 await p.setViewportSize({width:320,height:568});
 await p.locator(".cell").first().tap();
 await p.tap("#pad button:first-child");
 const state=()=>p.evaluate(()=>JSON.stringify([grid,selected,assistMode,autoDomains,deadEndDetection,
  history,redoHistory,stats,localStorage.getItem(modePreference),requests]));
 const before=await state();
 for(const cancel of ["button","Escape"]){
  await p.tap("#survival-open");
  assert.equal(await p.inputValue("#run-lives"),"3");
  assert.equal(await p.inputValue("#run-move"),"5");
  assert.equal(await p.inputValue("#run-bank"),"60");
  assert.equal(await p.inputValue("#max-size"),"9");
  assert.equal(await p.innerText("#setup-assist"),"Assist: Light");
  assert.ok(await p.evaluate(()=>$("survival-start").getBoundingClientRect().bottom<=innerHeight));
  await p.selectOption("#max-size","4");
  await p.fill("#run-bank","7");
  await p.tap("#setup-assist");
  assert.ok(await p.isVisible("#survival-setup"));
  const dialog=p.locator("#survival-assist");
  assert.ok(await dialog.isVisible());
  assert.equal(await dialog.getByRole("switch").count(),0);
  await dialog.getByRole("radio",{name:"Off"}).check();
  await p.tap("#run-assist-save");
  assert.equal(await p.innerText("#setup-assist"),"Assist: Off");
  assert.equal(await state(),before);
  if(cancel==="button")await p.tap("#setup-cancel");
  else await p.keyboard.press("Escape");
  assert.ok(await p.isHidden("#survival-setup"));
  assert.equal(await p.inputValue("#run-bank"),"60");
  assert.equal(await state(),before);
 }
});

test("digits-only settings and a separate assist choice apply to the run and replay",async t=>{
 const p=await game(t);
 await p.click("#survival-open");
 for(const id of ["run-lives","run-move","run-bank"]){
  assert.equal(await p.getAttribute("#"+id,"type"),"text");
  assert.equal(await p.getAttribute("#"+id,"inputmode"),"numeric");
  await p.fill("#"+id,"");
  assert.ok(await p.isDisabled("#survival-start"));
  await p.fill("#"+id,"x-2.3e");
  assert.equal(await p.inputValue("#"+id),"23");
 }
 await p.fill("#run-lives","0");
 assert.ok(await p.isDisabled("#survival-start"));
 await p.fill("#run-lives","2");
 await p.fill("#run-move","0");
 await p.fill("#run-bank","0");
 assert.ok(await p.isDisabled("#survival-start"));
 await p.fill("#run-move","2");
 assert.ok(await p.isEnabled("#survival-start"));
 await p.fill("#run-bank","8");
 await p.click("#setup-assist");
 await p.locator("#survival-assist").getByRole("radio",{name:"Full"}).check();
 await p.click("#run-assist-save");
 assert.ok(await p.isVisible("#survival-setup"));
 await p.click("#survival-start");
 for(let i=0;i<2;i++){
  await p.clock.fastForward(3000);
  assert.equal(await p.innerText("#domains"),"Assist: Full");
  assert.ok(await p.isHidden("#pencil"));
  assert.equal(await p.innerText("#lives"),"2 / 2");
  assert.equal(await p.innerText("#move-time"),"2.0s");
  assert.equal(await p.innerText("#bank-time"),"8.0s");
  await p.clock.fastForward(3500);
  assert.equal(await p.innerText("#bank-time"),"6.5s");
  await p.clock.fastForward(6500);
  assert.equal(await p.innerText("#lives"),"2 / 2");
  assert.match(await p.innerText("#survival-message"),/Time expired/);
  if(i===0)await p.click("#survival-again");
 }
 await p.click("#survival-exit");
 assert.equal(await p.innerText("#domains"),"Assist: Light");
 assert.ok(await p.isVisible("#pencil"));
 await p.click("#survival-open");
 assert.equal(await p.innerText("#setup-assist"),"Assist: Light");
});

test("training assist edits commit together only on Save",async t=>{
 const p=await game(t);
 const dialog=p.locator("#assist-dialog");
 const current=()=>p.evaluate(()=>[assistMode,deadEndDetection,autoDomains,pencilMode,stats.domainAssist,redoHistory.length]);
 await p.locator(".cell").first().click();
 await p.keyboard.press("1");
 await p.click("#undo");
 await p.click("#pencil");
 const before=await current();
 assert.deepEqual(before,["light",true,false,true,"light",1]);
 for(const close of ["#assist-cancel","#assist-close","Escape","#domains","#assist-save"]){
  await p.click("#domains");
  assert.ok(await dialog.getByRole("radio",{name:"Light"}).isChecked());
  await dialog.getByRole("radio",{name:"Full"}).check();
  await dialog.getByRole("radio",{name:"Off"}).check();
  const detection=dialog.getByRole("switch");
  assert.equal(await detection.getAttribute("aria-checked"),"true");
  await detection.click();
  assert.equal(await detection.getAttribute("aria-checked"),"false");
  assert.deepEqual(await current(),before);
  if(close==="Escape")await p.keyboard.press(close);
  else await p.click(close);
  assert.ok(await dialog.isHidden());
  if(close!=="#assist-save")assert.deepEqual(await current(),before);
 }
 assert.deepEqual(await current(),["off",false,false,true,"off",0]);
 await p.click("#domains");
 await dialog.getByRole("switch").click();
 assert.equal(await p.evaluate(()=>deadEndDetection),false);
 await p.click("#assist-save");
 assert.equal(await p.evaluate(()=>deadEndDetection),true);
 await p.click("#domains");
 await dialog.getByRole("radio",{name:"Full"}).check();
 assert.equal(await p.evaluate(()=>pencilMode),true);
 await p.click("#assist-save");
 assert.deepEqual(await current(),["full",true,true,false,"full",0]);
});

test("survival assist dismissals keep the last saved setup choice",async t=>{
 const p=await game(t,true);
 await p.tap("#survival-open");
 const dialog=p.locator("#survival-assist");
 await p.tap("#setup-assist");
 await dialog.getByRole("radio",{name:"Full"}).check();
 assert.equal(await p.innerText("#setup-assist"),"Assist: Light");
 await dialog.getByRole("button",{name:"Save",exact:true}).tap();
 for(const close of ["#run-assist-cancel","#run-assist-close","Escape"]){
  await p.tap("#setup-assist");
  assert.ok(await dialog.getByRole("radio",{name:"Full"}).isChecked());
  await dialog.getByRole("radio",{name:"Off"}).check();
  if(close==="Escape")await p.keyboard.press(close);
  else await p.tap(close);
  assert.ok(await dialog.isHidden());
  assert.equal(await p.innerText("#setup-assist"),"Assist: Full");
  assert.equal(await p.innerText("#domains"),"Assist: Light");
 }
 await p.tap("#survival-start");
 await p.clock.fastForward(3000);
 assert.equal(await p.innerText("#domains"),"Assist: Full");
 await end(p);
 await p.tap("#survival-exit");
 assert.equal(await p.innerText("#domains"),"Assist: Light");
});

test("ending before reveal keeps both Training and replay puzzles concealed",async t=>{
 const p=await game(t);
 const original=await p.innerText("#board");
 await p.evaluate(()=>window.delayLoad=true);
 await start(p,"Light");
 await end(p);
 assert.ok(await p.isHidden("#board"));
 await p.evaluate(()=>window.delayLoad=false);
 await p.click("#survival-again");
 await p.locator("#countdown").waitFor();
 await end(p);
 await p.evaluate(()=>releaseLoad());
 await p.clock.fastForward(70000);
 assert.ok(await p.isHidden("#board"));
 assert.ok(await p.isHidden("#countdown"));
 await p.click("#survival-exit");
 assert.ok(await p.isVisible("#board"));
 assert.equal(await p.innerText("#board"),original);
});

test("confirmation reconciles a throttled clock exactly once without fetching",async t=>{
 const p=await game(t);
 await start(p,"Off");
 for(const elapsed of [64999,65000]){
  await p.clock.fastForward(3000);
  await p.locator(".cell").first().click();
  await p.keyboard.press("1");
  await p.click("#survival-end");
  await p.evaluate(()=>clearInterval(survival.timer));
  await p.clock.fastForward(elapsed);
  await p.click("#end-confirm");
  assert.equal(await p.innerText("#partial-score"),"0.1250");
  assert.equal(await p.innerText("#lives"),"3 / 3");
  assert.equal(await p.evaluate(()=>requests.length),elapsed===65000?2:1);
  if(elapsed<65000)await p.click("#survival-again");
 }
});

test("held shortcuts cannot alter Training or the next Survival board",async t=>{
 const p=await game(t);
 await p.keyboard.down("u");
 await p.keyboard.down("t");
 await p.click("#survival-open");
 await p.click("#survival-start");
 assert.deepEqual(await p.evaluate(()=>[survival.saved.pencilMode,pendingUndo,pencilKeyDownAt]),[false,null,null]);
 await p.clock.fastForward(3000);
 await p.keyboard.down("t"); // auto-repeat from Training
 await p.keyboard.up("t");
 await p.keyboard.up("u");
 assert.equal(await p.evaluate(()=>pencilMode),false);
 await p.locator(".cell").first().click();
 await p.click("#pencil");
 await p.locator(".cell").first().focus();
 await p.keyboard.down("t");
 await p.keyboard.press("2");
 await p.clock.runFor(550);
 await p.keyboard.up("t");
 assert.deepEqual(await p.evaluate(()=>[survival.lives,pencilMode]),[2,false]);
 await end(p);
 await p.click("#survival-exit");
 assert.equal(await p.evaluate(()=>pencilMode),false);
});

test("bad metadata and inconsistent solutions cannot start the clock or consume a ticket",async t=>{
 const p=await game(t);
 await p.evaluate(async()=>{
  const api=await getApi();
  let badMetadata=true;
  curatedApi=Promise.resolve({...api,
   async getMetadata(version){
    if(badMetadata){badMetadata=false;return {sizes:null}}
    return api.getMetadata(version);
   },
   async getPuzzleByIndex(options){
    const puzzle=await api.getPuzzleByIndex(options);
    if(requests.length===1)puzzle.givens[0]=2;
    if(requests.length===2)puzzle.canonical_solution[0]=2;
    if(requests.length===3)puzzle.clues[0]=1;
    return puzzle;
   }
  });
 });
 await p.click("#survival-open");
 await p.selectOption("#max-size","5");
 assert.ok(await p.isDisabled("#survival-start"));
 await p.keyboard.press("Escape");
 await start(p,"Light");
 for(let i=0;i<3;i++){
  await p.locator("#survival-retry").waitFor();
  await p.clock.fastForward(70000);
  assert.ok(await p.isHidden("#board"));
  assert.equal(await p.innerText("#lives"),"3 / 3");
  await p.click("#survival-retry");
 }
 await p.locator("#countdown").waitFor();
 assert.equal(await p.evaluate(()=>new Set(requests.map(r=>r.index)).size),1);
});

test("late clipboard results and initial render cost stay outside gameplay",async t=>{
 const p=await game(t);
 await p.evaluate(()=>{
  Object.defineProperty(navigator,"clipboard",{value:{writeText:()=>new Promise(resolve=>window.finishCopy=resolve)}});
  const now=performance.now.bind(performance),draw=render;
  let cost=0;
  performance.now=()=>now()+cost;
  render=(...args)=>{
   draw(...args);
   if(survival?.playing&&$("board").classList.contains("concealed"))cost+=1500;
  };
 });
 await p.click("#copy");
 await start(p,"Light");
 await p.clock.fastForward(3000);
 assert.equal(await p.evaluate(()=>performance.now()-survival.started),0);
 const status=await p.innerText("#status");
 await p.evaluate(()=>finishCopy());
 assert.equal(await p.innerText("#status"),status);
});

for(const mobile of [false,true])test("Survival menu and score rows on "+(mobile?"mobile":"desktop"),async t=>{
 const p=await game(t,mobile);
 if(mobile)await p.setViewportSize({width:320,height:640});
 const original=p.url();
 await start(p,"Light");
 const actions=p.locator("#survival-controls button:visible");
 assert.deepEqual(await actions.allTextContents(),["End run"]);
 await p.clock.fastForward(3000);
 const [lives,move,bank,solved,tie]=await p.locator("#survival-bar b").evaluateAll(items=>
  items.map(item=>item.getBoundingClientRect().top));
 assert.equal(lives,move);
 assert.equal(move,bank);
 assert.ok(solved>bank);
 assert.equal(solved,tie);
 await end(p);
 assert.deepEqual(await actions.allTextContents(),["Play again","Change settings","Return to training mode"]);
 const boxes=await actions.evaluateAll(buttons=>buttons.map(button=>button.getBoundingClientRect().toJSON()));
 assert.ok(boxes[0].bottom<boxes[1].top&&boxes[1].bottom<boxes[2].top);
 const result=await p.innerText("#survival-message");
 await p.click("#survival-change");
 await p.fill("#run-lives","7");
 await p.keyboard.press("Escape");
 assert.equal(await p.innerText("#survival-message"),result);
 await p.click("#survival-change");
 assert.equal(await p.inputValue("#run-lives"),"3");
 assert.equal(await p.inputValue("#max-size"),"4");
 await p.fill("#run-lives","1");
 await p.fill("#run-bank","0");
 await p.click("#setup-assist");
 await p.locator("#survival-assist").getByRole("radio",{name:"Full"}).check();
 await p.click("#run-assist-save");
 await p.click("#survival-start");
 assert.deepEqual(await actions.allTextContents(),["End run"]);
 assert.ok(await p.isVisible("#countdown"));
 await p.clock.fastForward(3000);
 assert.equal(await p.innerText("#lives"),"1 / 1");
 assert.equal(await p.innerText("#domains"),"Assist: Full");
 await p.clock.fastForward(5000);
 await p.click("#survival-change");
 assert.equal(await p.innerText("#setup-assist"),"Assist: Full");
 await p.click("#setup-cancel");
 await p.click("#survival-exit");
 assert.equal(await p.innerText("#domains"),"Assist: Light");
 assert.equal(p.url(),original);
 assert.deepEqual(await actions.allTextContents(),["Set up survival"]);
});
