
let mpSocket,mpState,mpRoom="",mpToken="",mpName="",mpRoundId=null,mpPending=false,mpConnected=false,mpOffset=0,mpGen=0,mpAttempts=0,mpRetry,mpPing,mpCreate=false,mpRejected=false;
let mpDraft=null,mpCategories=null,mpCategoryError=false,mpGeneratedName="";
let mpAssistMode="off",mpCooldown=null,mpCooldownTimer;
const MP_COOLDOWN_MS=1000;
let mpHintPending=false,mpHintSeen=0,mpWrong=new Map();
const mpFirstNames=["Ada","Alex","Ari","Emmy","Fin","Ivy","Jules","Kai","Kit","Leo","Lou","Max","Milo","Nico","Nova","Remy","Robin","Sam","Sasha","Sky","Tess","Wren"];
const mpTitles=["Architect","Builder","Cartographer","Climber","Crafter","Dreamer","Explorer","Gardener","Inventor","Maker","Mason","Navigator","Observer","Pilot","Planner","Ranger","Scribe","Surveyor","Thinker","Tinkerer","Weaver","Wizard"];

function mpRandomName(){
 const pick=values=>values[Math.floor(Math.random()*values.length)];
 return pick(mpFirstNames)+" the "+pick(mpTitles);
}

const mpCleanName=value=>value.replace(/[^A-Za-z _-]/g,"");

function mpUseGeneratedName(){
 let name;
 do{name=mpRandomName();}while(name===$("mp-name").value);
 $("mp-name").value=mpGeneratedName=name;
}

function mpSetupNickname(){
 const input=$("mp-name");
 mpUseGeneratedName();
 input.onfocus=input.onclick=()=>{if(input.value===mpGeneratedName)input.select();};
 input.oninput=()=>{
  mpGeneratedName="";
  const clean=mpCleanName(input.value);
  if(clean===input.value)return;
  const caret=mpCleanName(input.value.slice(0,input.selectionStart)).length;
  input.value=clean;
  input.setSelectionRange(caret,caret);
 };
 input.onblur=()=>{input.value=input.value.trim();};
 $("mp-reroll").onclick=mpUseGeneratedName;
}

const mpGet=k=>{try{return sessionStorage.getItem(k);}catch{return null;}};
const mpPut=(k,v)=>{try{sessionStorage.setItem(k,v);}catch{}};
const mpNow=()=>performance.now()+mpOffset;
const mpKey=()=> "skyscraper.room."+mpRoom;
function mpStatus(text){
 const status=$("mp-status");
 if(status.textContent!==text)status.textContent=text;
}
function mpSend(m){if(mpSocket?.readyState!==1)return false;mpSocket.send(JSON.stringify(m));return true;}
function mpResult(s=mpState){return s?.round?.results.find(x=>x.playerId===s.you);}
function mpCanPlay(){return mpState?.phase==="running"&&mpState.round.id===mpRoundId&&mpState.round.participants.includes(mpState.you)&&!mpResult()&&!mpPending&&!mpHintPending;}
const mpModeFor=settings=>settings?.domainAssist??(settings?.autoDomains?"full":"off");
const mpDetectDeadEnds=settings=>mpModeFor(settings)!=="off"||settings?.deadEndDetection!==false;

function mpCellEditable(r,c){
 return grid[r]?.[c]!==undefined&&!initial[r][c]&&
  (!grid[r][c]||(mpAssistMode==="off"&&!pencilMode));
}

function mpFilledMessage(r,c){
 if(initial[r][c])return "Given cells cannot be changed.";
 if(mpAssistMode!=="off")return "Already filled. Use Undo to remove your last move.";
 return pencilMode?"Use Pen to replace this height.":"Choose a height to replace this one.";
}

function mpUpdateNumberButton(button,value){
 const r=Math.floor(selected/n),c=selected%n;
 button.disabled=!!mpCooldown||!mpCanPlay()||!$("statistics").hidden||isInfeasible||
  !mpCellEditable(r,c)||(mpAssistMode==="full"&&!isValid(r,c,value));
 if(mpCooldown?.value===value){
  if(!button.classList.contains("mp-cooling")){
   button.style.setProperty("--mp-cooldown-offset",Math.min(0,mpCooldown.until-performance.now()-MP_COOLDOWN_MS)+"ms");
   button.classList.add("mp-cooling");
  }
 }else{
  button.classList.remove("mp-cooling");
  button.style.removeProperty("--mp-cooldown-offset");
 }
}

const mpPencilLocked=()=>autoDomains||isInfeasible||!!mpCooldown;

function mpRefreshInput(){
 for(const button of document.querySelectorAll("#pad button,#picker-pad button")){
  mpUpdateNumberButton(button,Number(button.textContent));
 }
 const locked=!mpCanPlay()||!$("statistics").hidden;
 $("undo").disabled=locked||!!mpCooldown;
 $("pencil").disabled=locked||mpPencilLocked();
 mpRenderHints();
}

function mpClearCooldown(){
 clearTimeout(mpCooldownTimer);
 mpCooldown=null;
}

function mpRejectHeight(value){
 if(mpCooldown)return;
 mpCooldown={value,until:performance.now()+MP_COOLDOWN_MS};
 mpRefreshInput();
 setStatus("That height is unavailable here.");
 mpCooldownTimer=setTimeout(()=>{
  mpClearCooldown();
  mpRefreshInput();
 },MP_COOLDOWN_MS);
}

function mpEnterHeight(value){
 if(setCell(value)!==false)closePicker();
}

function mpEvaluateUnassisted(){
 diagnostics={empty:[],clues:[],missing:[],duplicates:false};
 if(!mpDetectDeadEnds(mpState?.settings))return false;
 for(let i=0;i<n;i++){
  const row=grid[i].filter(Boolean),column=grid.map(row=>row[i]).filter(Boolean);
  if(new Set(row).size!==row.length||new Set(column).size!==column.length)diagnostics.duplicates=true;
 }
 clues.forEach((clue,i)=>{
  if(!clue)return;
  const line=getLine(Math.floor(i/n),i%n);
  if(line.every(Boolean)&&visible(line)!==clue)diagnostics.clues.push(i);
 });
 return diagnostics.duplicates||diagnostics.clues.length>0;
}

function mpUnassistedMessage(){
 const problems=[];
 if(diagnostics.duplicates)problems.push("repeated height in a row or column");
 if(diagnostics.clues.length)problems.push("visibility clue mismatch");
 return problems.join(", ");
}

function mpUndoRequired(){
 setStatus("Contradiction: "+diagnosticMessage()+". Undo the last move to continue.");
}

function mpHintAvailable(kind){
 const r=Math.floor(selected/n),c=selected%n;
 return mpConnected&&mpCanPlay()&&$("statistics").hidden&&!mpCooldown&&
  selected>=0&&grid[r]?.[c]!==undefined&&!initial[r][c]&&
  (kind!=="check"||!!grid[r][c])&&(mpState.round.hints?.[kind]??0)>0;
}
// The server already supplies initial allowances and remaining uses.
 // Derive usage instead of maintaining a second client-side counter.
function mpHintUses(kind){
 const remaining=mpState?.round?.hints?.[kind];
 const allowed=mpState?.settings?.[kind==="reveal"?"reveals":"checks"]??0;
 return remaining===undefined?0:Math.max(0,allowed-remaining);
}
function mpRenderHints(){
 for(const kind of ["reveal","check"]){
  const button=$("mp-"+kind);
  button.textContent=(kind==="reveal"?"Reveal":"Check")+" ("+(mpState?.round?.hints?.[kind]??0)+")";
  button.disabled=!mpHintAvailable(kind);
 }
}
function mpRequestHint(kind){
 if(!mpHintAvailable(kind))return;
 const index=selected,value=grid[Math.floor(index/n)][index%n];
 closePicker();
 mpHintPending=true;
 if(!mpSend({type:"hint",roundId:mpRoundId,kind,index,...(kind==="check"?{value}:{})}))mpHintPending=false;
 render();
}
function mpApplyHint(hint){
 if(!hint||hint.seq<=mpHintSeen)return false;
 mpHintSeen=hint.seq;mpHintPending=false;
 const {index,value,kind}=hint,r=Math.floor(index/n),c=index%n;
 if(grid[r]?.[c]===undefined||initial[r][c])return false;
 if(kind==="check"){
  if(grid[r][c]===value){
   if(hint.correct)mpWrong.delete(index);else mpWrong.set(index,value);
  }
  render();
  setStatus(hint.correct?"✓ Assignment is correct.":"✗ Assignment is incorrect.");
 }else{
  if(grid[r][c]!==value){
   history.push(snapshotState());
   moves.push({type:"reveal",index,value});
   lastMove=index;grid[r][c]=value;invalidCandidates.delete(index);checked.clear();
   isInfeasible=evaluateState();
  }
  mpWrong.delete(index);
  render();
  setStatus(isInfeasible?"Height revealed. Contradiction remains; undo to continue.":"Height revealed.");
 }
 mpSave();
 return true;
}
function mpIsWrong(index){
 if(!mpWrong.has(index))return false;
 if(grid[Math.floor(index/n)]?.[index%n]===mpWrong.get(index))return true;
 mpWrong.delete(index);return false;
}
function mpHintLimit(value){return Math.min(999,Math.max(0,Number(value)||0));}
function mpRenderHintSetting(kind,value,editable){
 const field=$("mp-"+kind),slider=$("mp-"+kind+"-range");
 field.value=String(value);field.disabled=slider.disabled=!editable;
 slider.value=String(Math.max(0,Math.min(15,value)));
}
function mpSetupHintSettings(){
 for(const kind of ["reveals","checks"]){
  const field=$("mp-"+kind),slider=$("mp-"+kind+"-range");
  field.oninput=()=>{
   field.value=field.value.replace(/[^0-9]/g,"").slice(0,3);
   slider.value=String(Math.max(0,Math.min(15,mpHintLimit(field.value))));
   if(mpCanConfigure())mpDraft=mpSettings();
  };
  field.onchange=()=>{field.value=String(mpHintLimit(field.value));mpSettingsChanged(true);};
  field.onblur=()=>{if(!field.value)field.value="0";};
  slider.oninput=()=>{field.value=slider.value;mpSettingsChanged(false);};
  slider.onchange=()=>{field.value=slider.value;mpSettingsChanged(true);};
  // Clicking the right endpoint when the textbox exceeds 15 selects 15.
  slider.onpointerup=()=>{if(Number(field.value)!==Number(slider.value)){field.value=slider.value;mpSettingsChanged(true);}};
  slider.onkeyup=e=>{if(["Home","End","ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(e.key)&&Number(field.value)!==Number(slider.value)){field.value=slider.value;mpSettingsChanged(true);}};
 }
}
function mpElapsed(){return stats.frozen?stats.elapsedCs:Math.max(0,Math.floor((mpNow()-(mpState?.round?.startAt??mpNow()))/10));}
function mpSubmit(){
 if(!mpCanPlay()||!isSolved())return;
 mpRejected=false;
 if(!mpConnected){setStatus("Solved locally; reconnect to submit.");return;}
 mpPending=true;render();setStatus("Submitting solution…");
 if(!mpSend({type:"submit",roundId:mpRoundId,grid:grid.flat()})){mpPending=false;render();}
}
function mpSave(){
 if(!mpRoundId||!grid.length)return;
 mpPut(mpKey()+".board",JSON.stringify({id:mpRoundId,grid,manual:[...manualCandidates].map(([i,v])=>[i,[...v]]),invalid:[...invalidCandidates].map(([i,v])=>[i,[...v]]),history:history.map(h=>({grid:h.grid,invalid:[...h.invalidCandidates].map(([i,v])=>[i,[...v]])})),moves,lastMove,selected,undos:stats.undos,deadEnds:stats.deadEnds,pencilMode,hintSeen:mpHintSeen,wrong:[...mpWrong]}));
}
function mpRestore(){
 try{
  const b=JSON.parse(mpGet(mpKey()+".board")||"null");
  if(b?.id!==mpRoundId||!Array.isArray(b.grid)||b.grid.length!==n||b.grid.some((row,r)=>!Array.isArray(row)||row.length!==n||row.some((v,c)=>!Number.isInteger(v)||v<0||v>n||(initial[r][c]&&initial[r][c]!==v))))return;
  const map=a=>new Map(a.map(([i,v])=>[i,new Set(v)]));
  const restoredHistory=b.history.map(h=>({grid:h.grid,invalidCandidates:map(h.invalid)}));
  const manual=map(b.manual),invalid=map(b.invalid);
  grid=b.grid;manualCandidates=manual;invalidCandidates=invalid;history=restoredHistory;moves=b.moves;
  lastMove=b.lastMove;selected=b.selected;stats.undos=b.undos;stats.deadEnds=b.deadEnds;
  pencilMode=!autoDomains&&!!b.pencilMode;isInfeasible=evaluateState();
  mpHintSeen=Number.isInteger(b.hintSeen)?b.hintSeen:0;mpWrong=new Map(b.wrong||[]);
 }catch{}
}
function mpApply(s){
 const p=s.round.puzzle;
 ++requestId;confirmLoad();pendingPuzzleId=null;solution=[];solutionKnown=false;
 n=p.size;clues=p.clues.slice();initial=Array.from({length:n},(_,r)=>p.givens.slice(r*n,(r+1)*n));
 grid=initial.map(row=>row.slice());history=[];moves=[];manualCandidates=new Map();invalidCandidates=new Map();
 checked=new Set();selected=-1;lastMove=-1;mpAssistMode=mpModeFor(s.settings);pencilMode=false;
 mpHintPending=false;mpHintSeen=0;mpWrong=new Map();
 autoDomains=mpAssistMode==="full";
 isInfeasible=evaluateState();stats=freshStatistics();stats.domainAssist=mpAssistMode!=="off";
 mpRoundId=s.round.id;mpPending=false;mpRejected=false;
 $("statistics").hidden=true;$("stats-toggle").setAttribute("aria-expanded","false");
 $("source-note").textContent=n+" × "+n+" · "+mpDifficultyLabel(p.difficulty)+" · Domain assist: "+mpAssistMode;
 closePicker();toggleHelp(false);mpRestore();$("mp-game").hidden=false;render();
 if(isInfeasible)mpUndoRequired();
 else setStatus("Round started. Solve your own board!");
}
const mpDifficultyLabel=key=>LEVELS.find(([id])=>id===key)?.[1]||key;

function mpSettings(){
 const domainAssist=$("mp-domain-assist").querySelector("input:checked").value;
 return {
  size:Number($("mp-size").value),
  difficulty:LEVELS[Number($("mp-difficulty").value)][0],
  domainAssist,
  deadEndDetection:domainAssist!=="off"||mpSwitchOn("mp-dead-ends"),
  reveals:mpHintLimit($("mp-reveals").value),checks:mpHintLimit($("mp-checks").value)
 };
}

function mpCanConfigure(){
 return mpConnected&&mpState?.host===mpState?.you&&mpState?.phase==="lobby";
}

const mpSwitchOn=id=>$(id).getAttribute("aria-checked")==="true";

function mpSetSwitch(id,valueId,on,disabled){
 $(id).setAttribute("aria-checked",String(on));
 $(id).disabled=disabled;
 $(valueId).textContent=on?"On":"Off";
}

function mpRenderSettings(){
 const s=mpState,settings=mpDraft||s.settings;
 const editable=mpCanConfigure();
 for(const kind of ["reveals","checks"])mpRenderHintSetting(kind,settings[kind]??0,editable);
 const ready=mpCategories?.size>0;
 const {size,difficulty}=settings,mode=mpModeFor(settings);
 const available=mpCategories?.has(size+":"+difficulty);
 const sizeLabel=size+" × "+size,difficultyLabel=mpDifficultyLabel(difficulty);
 $("mp-size").value=String(size);
 $("mp-size").disabled=!editable||!ready;
 $("mp-size").setAttribute("aria-valuetext",size+" by "+size);
 $("mp-size-out").textContent=sizeLabel;
 $("mp-difficulty").value=String(LEVELS.findIndex(([id])=>id===difficulty));
 $("mp-difficulty").disabled=!editable||!ready;
 $("mp-difficulty").setAttribute("aria-valuetext",difficultyLabel);
 $("mp-difficulty-out").textContent=difficultyLabel;
 const availability=$("mp-availability");
 availability.hidden=!!available;
 availability.textContent=mpCategoryError?"Puzzle availability could not be loaded."
  :!mpCategories?"Loading puzzle availability…"
  :!ready?"No multiplayer puzzles are available."
  :"No puzzles for this size and difficulty.";
 const modes=$("mp-domain-assist");
 modes.disabled=!editable;
 modes.querySelector('input[value="'+mode+'"]').checked=true;
 mpSetSwitch("mp-dead-ends","mp-dead-ends-value",mpDetectDeadEnds(settings),!editable||mode!=="off");
 $("mp-start").hidden=s.host!==s.you||s.phase!=="lobby";
 $("mp-start").disabled=!editable||!available;
}

function mpSettingsChanged(publish){
 if(!mpCanConfigure())return;
 mpDraft=mpSettings();
 mpRenderSettings();
 if(publish)mpSend({type:"settings",settings:mpDraft});
}

function mpPlayerRow(player,state){
 const row=document.createElement("tr"), name=row.insertCell(), status=row.insertCell();
 name.textContent=player.name+(player.id===state.you?" (you)":"");
 if(player.id===state.host){
  const role=document.createElement("span");
  role.className="mp-player-role";role.textContent="Host";name.append(role);
 }
 status.className="mp-player-status"+(player.online?" online":"");
 status.textContent=player.online?"Online":"Offline";
 return row;
}

function mpRenderRoom(){
 const s=mpState;if(!s)return;
 $("mp-join").hidden=true;$("mp-room").hidden=false;$("mp-room-code").textContent=mpRoom;
 const host=s.host===s.you,lobby=s.phase==="lobby";
 mpRenderSettings();
 $("mp-end").hidden=!host||s.phase!=="running";$("mp-end").disabled=!mpConnected;
 $("mp-next").hidden=!host||s.phase!=="finished";$("mp-next").disabled=!mpConnected;
 $("mp-players").replaceChildren(...s.players.map(p=>mpPlayerRow(p,s)));
 const round=s.round;$("mp-ranking").hidden=!round;
 if(round){
  const ranked=round.results.map((r,i)=>[String(i+1),r.name+(r.playerId===s.you?" (you)":""),formatTime(Math.floor(r.elapsedMs/10)),"Finished"]);
  const finished=new Set(round.results.map(r=>r.playerId));
  for(const id of round.participants)if(!finished.has(id)){
   const p=s.players.find(x=>x.id===id);ranked.push(["—",(p?.name||"Player")+(id===s.you?" (you)":""),"—",s.phase==="finished"?"Did not finish":p?.online?"Playing":"Disconnected"]);
  }
  $("mp-count").textContent=round.results.length+" / "+round.participants.length+" finished";
  $("mp-results").replaceChildren(...ranked.map(values=>{
   const row=document.createElement("tr");
   for(const value of values)row.insertCell().textContent=value;
   const status=row.lastElementChild;
   status.className="mp-player-status"+(status.textContent==="Finished"?" finished":"");
   return row;
  }));
 }
 mpStatus(!mpConnected?"Disconnected — reconnecting. Timer continues.":lobby?(host?"Configure the round and start when ready.":"Waiting for host."):s.phase==="countdown"?"Get ready…":s.phase==="finished"?"Round finished.":mpResult()?"Your solution was accepted.":"Round running.");
}
function mpOnState(s){
 const old=mpState;
 const wasPlayable=mpCanPlay();
 if(old?.phase!==s.phase){
  mpDraft=null;
  mpHintPending=false;
  mpClearCooldown();
 }
 if(s.host!==s.you)mpDraft=null;
 mpState=s;mpOffset=s.serverNow-performance.now();
 if(s.phase==="lobby"||s.phase==="countdown"){
  mpRoundId=null;mpPending=false;mpRejected=false;$("mp-game").hidden=true;
 }else if(s.round?.puzzle&&s.round.id!==mpRoundId)mpApply(s);
 if(s.round?.id===mpRoundId&&s.round?.puzzle)mpApplyHint(s.round.hints?.last);
 const result=mpResult(s);
 if(result){
  mpPending=false;stats.elapsedCs=Math.floor(result.elapsedMs/10);stats.frozen=true;
  if(!old?.round?.results.some(x=>x.playerId===s.you)){showStatistics(true);setStatus("✓ Solution accepted!");}
 }else if(s.phase==="finished"){
  mpPending=false;closePicker();
  stats.elapsedCs=Math.floor((s.round.endedAt-s.round.startAt)/10);stats.frozen=true;
  if(old?.phase!=="finished")setStatus("Round ended.");
 }
 else if(mpCanPlay()&&!mpRejected&&isSolved())mpSubmit();
 if(!$("mp-game").hidden){
  if(wasPlayable!==mpCanPlay())render();
  else mpRenderHints();
 }
 mpRenderRoom();
}
function mpOpen(create=false){
 const gen=++mpGen;clearTimeout(mpRetry);clearInterval(mpPing);
 const url=new URL("/api/rooms/"+mpRoom+"/ws",location.href);url.protocol=location.protocol==="https:"?"wss:":"ws:";
 const ws=new WebSocket(url);mpSocket=ws;mpCreate=create;mpConnected=false;mpStatus("Connecting…");
 ws.onopen=()=>{if(gen!==mpGen)return;mpSend({type:"hello",token:mpToken,name:mpName,create});mpPing=setInterval(()=>{if(ws.readyState===1)ws.send("ping");},30000);};
 ws.onmessage=e=>{
  if(gen!==mpGen||e.data==="pong")return;
  let m;try{m=JSON.parse(e.data);}catch{return;}
  if(m.type==="state"){
   mpConnected=true;mpCreate=false;mpAttempts=0;mpPut(mpKey(),JSON.stringify({token:mpToken,name:mpName,generated:mpName===mpGeneratedName}));
   const u=new URL(location.href);u.searchParams.set("room",mpRoom);window.history.replaceState(null,"",u);
   mpOnState(m);
  }else if(m.type==="hint"){
   if(m.roundId!==mpRoundId||!mpState?.round||!m.hints)return;
   mpState.round.hints={reveal:m.hints.reveal,check:m.hints.check};
   mpApplyHint(m.hints.last);
   if(mpCanPlay()&&!mpRejected&&isSolved())mpSubmit();
  }else if(m.type==="error"||m.type==="submission"){
   mpPending=false;mpHintPending=false;mpRejected=m.type==="submission";mpStatus(m.error||"Request rejected");
   if(!$("mp-game").hidden){render();setStatus(m.error||"Submission rejected");}
  }
 };
 ws.onclose=e=>{
  if(gen!==mpGen)return;
  clearInterval(mpPing);mpConnected=false;mpPending=false;mpHintPending=false;mpDraft=null;
  if(e.code===4004&&create){mpJoin(true);return;}
  if([1008,1009,4001,4003].includes(e.code)){mpClearCooldown();closePicker();mpState=null;mpRoundId=null;$("mp-game").hidden=true;$("mp-ranking").hidden=true;$("mp-join").hidden=false;$("mp-room").hidden=true;mpStatus(e.reason||"Unable to join room");return;}
  if(mpState){mpRenderRoom();if(!$("mp-game").hidden)render();}
  mpStatus("Disconnected — reconnecting…");const delay=Math.min(30000,2000*2**Math.min(mpAttempts++,4));
  mpRetry=setTimeout(()=>mpOpen(mpCreate),delay+Math.random()*1000);
 };
 ws.onerror=()=>{if(gen===mpGen)mpStatus("Connection failed; retrying…");};
}
function mpJoin(create){
 const code=create?Array.from(crypto.getRandomValues(new Uint8Array(6)),v=>v.toString(16).padStart(2,"0")).join(""):$("mp-code").value.trim().toLowerCase();
 if(!/^[a-f0-9]{12}$/.test(code)){mpStatus("Enter a valid room code.");return;}
 ++mpGen;mpSocket?.close();clearTimeout(mpRetry);clearInterval(mpPing);mpClearCooldown();closePicker();
 mpAttempts=0;mpRoom=code;mpState=null;mpDraft=null;mpRoundId=null;mpPending=false;mpHintPending=false;mpRejected=false;
 let stored;try{stored=JSON.parse(mpGet(mpKey())||"null");}catch{}
 const savedName=mpCleanName(stored?.name||"").trim();
 const enteredName=mpCleanName($("mp-name").value).trim();
 if(!savedName&&!enteredName)mpUseGeneratedName();
 if(savedName)mpGeneratedName=stored.generated?savedName:"";
 mpName=savedName||enteredName||mpGeneratedName;
 $("mp-name").value=mpName;
 mpToken=stored?.token||crypto.randomUUID();$("mp-game").hidden=true;$("mp-ranking").hidden=true;mpOpen(create);
}
function mpStartup(){
 $("show-solution").hidden=true;$("domains").disabled=true;
 mpSetupNickname();
 mpSetupHintSettings();
 for(const kind of ["reveal","check"])$("mp-"+kind).onclick=()=>mpRequestHint(kind);
 $("mp-create").onclick=()=>mpJoin(true);$("mp-connect").onclick=()=>mpJoin(false);
 $("mp-code").onkeydown=e=>{if(e.key==="Enter")mpJoin(false);};
 for(const id of ["mp-size","mp-difficulty"]){
  $(id).oninput=()=>mpSettingsChanged(false);
  $(id).onchange=()=>mpSettingsChanged(true);
 }
 $("mp-domain-assist").onchange=()=>mpSettingsChanged(true);
 $("mp-dead-ends").onclick=()=>{
  $("mp-dead-ends").setAttribute("aria-checked",String(!mpSwitchOn("mp-dead-ends")));
  mpSettingsChanged(true);
 };
 $("mp-start").onclick=()=>mpSend({type:"start",settings:mpSettings()});
 $("mp-end").onclick=()=>mpSend({type:"end"});$("mp-next").onclick=()=>mpSend({type:"next"});
 $("mp-invite").onclick=async()=>{const u=new URL(location.href);u.searchParams.set("room",mpRoom);try{await navigator.clipboard.writeText(u.href);mpStatus("Invite copied.");}catch{mpStatus("Share this URL: "+u.href);}};
 $("mp-leave").onclick=()=>{
  mpSave();
  if(mpState?.phase==="lobby"&&mpState.host!==mpState.you)mpSend({type:"leave"});
  ++mpGen;mpSocket?.close();clearTimeout(mpRetry);clearInterval(mpPing);mpClearCooldown();closePicker();
  mpState=null;mpDraft=null;mpRoundId=null;mpConnected=false;mpPending=false;mpHintPending=false;
  $("mp-game").hidden=true;$("mp-ranking").hidden=true;$("mp-room").hidden=true;$("mp-join").hidden=false;
  const u=new URL(location.href);u.searchParams.delete("room");window.history.replaceState(null,"",u);mpStatus("Left room. Enter its code to reconnect.");
 };
 const code=new URL(location.href).searchParams.get("room")?.toLowerCase();
 if(code&&/^[a-f0-9]{12}$/.test(code)){
  $("mp-code").value=code;let saved;try{saved=JSON.parse(mpGet("skyscraper.room."+code)||"null");}catch{}
  if(saved?.name){$("mp-name").value=saved.name;mpJoin(false);}
 }
 fetch("/api/puzzles",{cache:"no-store"}).then(r=>{if(!r.ok)throw Error();return r.json();}).then(data=>{
  mpCategories=new Set(data.categories.map(c=>c.size+":"+c.difficulty));
  if(mpState)mpRenderSettings();
 }).catch(()=>{
  mpCategoryError=true;
  if(mpState)mpRenderSettings();
 });
 setInterval(()=>{
  if(mpState?.phase==="countdown"&&mpConnected){const left=Math.max(0,Math.ceil((mpState.round.revealAt-mpNow())/1000));mpStatus(left?"Starting in "+left+"…":"Starting…");}
  $("mp-clock").textContent=mpState?.phase==="running"&&!mpResult()?"Time: "+formatTime(mpElapsed()):"";
 },100);
 document.addEventListener("click",mpSave);document.addEventListener("keyup",mpSave);window.addEventListener("pagehide",mpSave);
}
