
let mpSocket,mpState,mpRoom="",mpToken="",mpName="",mpRoundId=null,mpPending=false,mpConnected=false,mpOffset=0,mpGen=0,mpAttempts=0,mpRetry,mpPing,mpCreate=false,mpRejected=false;
let mpDraft=null,mpCategories=null,mpCategoryError=false,mpGeneratedName="";
let mpHintPending=false,mpHintSeen=0,mpPuzzleIndex=0,mpLastBoardSent=null,mpAdvancePending=false;

function mpRandomName(){
 const pick=values=>values[Math.floor(Math.random()*values.length)];
 return pick(mpNicknames.names)+" the "+pick(mpNicknames.jobs);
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

// Keep room credentials across reloads/browser restarts; preserve existing
// session-storage credentials during migration. Board snapshots stay local.
const mpGet=k=>{try{const session=sessionStorage.getItem(k);if(session!==null)return session;}catch{}try{return localStorage.getItem(k);}catch{return null;}};
const mpPut=(k,v)=>{try{sessionStorage.setItem(k,v);}catch{}try{localStorage.setItem(k,v);}catch{}};
const mpNow=()=>performance.now()+mpOffset;
const mpKey=()=> "skyscraper.room."+mpRoom;
function mpStatus(text){
 const status=$("mp-status");
 if(status.textContent!==text)status.textContent=text;
}
function mpSend(m){if(mpSocket?.readyState!==1)return false;mpSocket.send(JSON.stringify(m));return true;}
function mpResult(s=mpState){return s?.round?.results.find(x=>x.playerId===s.you);}
function mpOrdinal(rank){
 const mod=rank%100;
 return rank+(mod>=11&&mod<=13?"th":({1:"st",2:"nd",3:"rd"}[rank%10]??"th"));
}
function mpFinishLabel(rank){return rank===1?"Winner 👑":"Finished "+mpOrdinal(rank);}
function mpFinishMessage(s=mpState){
 const rank=s?.round?.ranking?.find(r=>r.playerId===s.you)?.rank;
 return rank?mpFinishLabel(rank):"Finished";
}
function mpCanPlay(){
 const round=mpState?.round;
 if(mistakeFlash||mpState?.phase!=="running"||!round)return false;
 if(mpSurviving()&&(!mpConnected||round.eliminated||round.transitionUntil))return false;
 return round.id===mpRoundId&&round.puzzleIndex===mpPuzzleIndex&&round.participants.includes(mpState.you)&&
  !mpResult()&&!round.puzzleFinished&&!mpPending&&!mpHintPending&&!mpAdvancePending;
}
function mpShouldAdvance(){return mpState?.phase==="running"&&mpState.round.id===mpRoundId&&mpState.round.puzzleIndex===mpPuzzleIndex&&!!mpState.round.puzzleFinished&&!mpResult();}
function mpAdvance(){
 if(!mpShouldAdvance()||mpAdvancePending)return;
 if(!mpConnected){setStatus("Reconnect to open the next puzzle.");return;}
 mpSave();mpAdvancePending=true;
 if(!mpSend({type:"advance",roundId:mpRoundId,puzzleIndex:mpPuzzleIndex}))mpAdvancePending=false;
 mpRenderReview();
}
function mpSyncBoard(){
 if(mpSurviving())return;
 if(!mpCanPlay()||showingSolution()||!grid.length)return;
 mpSave();
 if(!mpConnected)return;
 const flat=grid.flat(),key=flat.join(",");
 if(key===mpLastBoardSent)return;
 if(mpSend({type:"progress",roundId:mpRoundId,puzzleIndex:mpPuzzleIndex,grid:flat}))mpLastBoardSent=key;
}
function mpBrowse(index){
 const entry=mpState?.round?.completedPuzzles?.[index];
 if(!mpResult()||!entry||index===mpPuzzleIndex)return;
 mpSave();
 mpApply(mpState,index,entry);
 stats.frozen=true;stats.elapsedCs=Math.floor(entry.elapsedMs/10);
 $("mp-finish-place").textContent=mpFinishMessage();$("mp-finish-place").hidden=false;
 render();updateStatistics();
 setStatus(mpFinishMessage()+" · Puzzle "+(index+1)+" of "+mpState.round.puzzleCount+".");
}
function mpBoardKey(){return mpKey()+".board."+mpRoundId+"."+mpPuzzleIndex;}
function mpCanReviewSolution(){return mpState?.phase==="finished"&&mpState.round?.id===mpRoundId&&!!mpState.round.reviewSolution&&!mpResult()&&solutionKnown;}
function mpRenderReview(){
 document.querySelector(".mp-hint-actions").hidden=mpSurviving();
 if(mpSurviving()){
  $("stats-toggle").hidden=true;
  const watching=!!mpState.round?.targets?.length;
  $("show-solution").hidden=$("mp-history").hidden=$("mp-next-puzzle").hidden=true;
  $("mp-browse").hidden=!watching;
  $("mp-previous-puzzle").disabled=$("mp-browse-next").disabled=!watching;
  return;
 }
 $("stats-toggle").hidden=false;
 const available=mpCanReviewSolution();
 $("show-solution").hidden=!available;
 const browsing=!!mpResult()&&(mpState?.round?.completedPuzzles?.length??0)>0;
 $("mp-history").hidden=available||browsing;
 $("mp-browse").hidden=!browsing;
 $("mp-previous-puzzle").disabled=!browsing||mpPuzzleIndex===0;
 $("mp-browse-next").disabled=!browsing||mpPuzzleIndex===mpState.round.puzzleCount-1;
 $("mp-next-puzzle").hidden=!mpShouldAdvance();
 $("mp-next-puzzle").disabled=mpAdvancePending||!mpConnected;
}
const mpModeFor=settings=>settings?.domainAssist??(settings?.autoDomains?"full":"off");
const mpDetectDeadEnds=settings=>mpModeFor(settings)!=="off"||settings?.deadEndDetection!==false;

function mpHintAvailable(kind){
 const r=Math.floor(selected/n),c=selected%n;
 return mpConnected&&mpCanPlay()&&$("statistics").hidden&&(!mpCooldown||kind==="check")&&
  selected>=0&&grid[r]?.[c]!==undefined&&!initial[r][c]&&
  (kind!=="check"||!!grid[r][c])&&(mpState.round.hints?.[kind]??0)>0;
}
// The server already supplies initial allowances and remaining uses.
 // Derive usage instead of maintaining a second client-side counter.
function mpHintUses(kind){
 const remaining=mpState?.round?.hints?.[kind];
 const allowed=(mpState?.settings?.[kind==="reveal"?"reveals":"checks"]??0)+(mpState?.round?.grants?.[kind]??0);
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
 if(!mpSend({type:"hint",roundId:mpRoundId,puzzleIndex:mpPuzzleIndex,kind,index,...(kind==="check"?{value}:{})}))mpHintPending=false;
 render();
}
function mpApplyHint(hint){
 if(!hint||hint.seq<=mpHintSeen)return false;
 mpHintSeen=hint.seq;mpHintPending=false;
 const {index,value,kind}=hint,r=Math.floor(index/n),c=index%n;
 if(grid[r]?.[c]===undefined||initial[r][c])return false;
 if(kind==="check"){
  if(grid[r][c]===value){
   if(hint.correct)wrongAssignments.delete(index);else wrongAssignments.set(index,value);
  }
  render();
  setStatus(hint.correct?"✓ Assignment is correct.":"✗ Assignment is incorrect.");
 }else{
  if(grid[r][c]!==value){
   recordMove({type:"reveal",index,value});
   lastMove=index;grid[r][c]=value;invalidCandidates.delete(index);checked.clear();
   isInfeasible=evaluateState();
  }
  wrongAssignments.delete(index);
  render();
  setStatus(isInfeasible?"Height revealed. Contradiction remains; undo to continue.":"Height revealed.");
 }
 mpSave();
 return true;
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
function mpElapsed(){return stats.frozen?stats.elapsedCs:Math.max(0,Math.floor((mpNow()-(mpState?.round?.puzzleStartedAt??mpState?.round?.startAt??mpNow()))/10));}
function mpRoundElapsed(){return Math.max(0,Math.floor((mpNow()-(mpState?.round?.startAt??mpNow()))/10));}
function mpSubmit(){
 if(mpSurviving())return;
 if(!mpCanPlay()||!isSolved())return;
 mpRejected=false;
 if(!mpConnected){setStatus("Solved locally; reconnect to submit.");return;}
 mpPending=true;render();setStatus("Submitting solution…");
 if(!mpSend({type:"submit",roundId:mpRoundId,puzzleIndex:mpPuzzleIndex,grid:grid.flat()})){mpPending=false;render();}
}
function mpSave(){
 if(mpSurviving())return;
 if(!mpRoundId||!grid.length||showingSolution())return;
 mpPut(mpBoardKey(),JSON.stringify({id:mpRoundId,grid,manual:[...manualCandidates].map(([i,v])=>[i,[...v]]),invalid:[...invalidCandidates].map(([i,v])=>[i,[...v]]),history:history.map(h=>({grid:h.grid,invalid:[...h.invalidCandidates].map(([i,v])=>[i,[...v]])})),redo:redoHistory.map(h=>({state:{grid:h.state.grid,invalid:[...h.state.invalidCandidates].map(([i,v])=>[i,[...v]])},move:h.move,lastMove:h.lastMove,checked:[...h.checked]})),moves,lastMove,selected,undos:stats.undos,deadEnds:stats.deadEnds,pencilMode,hintSeen:mpHintSeen,wrong:[...wrongAssignments]}));
}
function mpRestore(){
 if(mpSurviving())return;
 try{
  const b=JSON.parse(mpGet(mpBoardKey())||(mpPuzzleIndex===0?mpGet(mpKey()+".board"):null)||"null");
  if(b?.id!==mpRoundId||!Array.isArray(b.grid)||b.grid.length!==n||b.grid.some((row,r)=>!Array.isArray(row)||row.length!==n||row.some((v,c)=>!Number.isInteger(v)||v<0||v>n||(initial[r][c]&&initial[r][c]!==v))))return;
  const map=a=>new Map(a.map(([i,v])=>[i,new Set(v)]));
  const restoredHistory=b.history.map(h=>({grid:h.grid,invalidCandidates:map(h.invalid)}));
  const manual=map(b.manual),invalid=map(b.invalid);
  grid=b.grid;manualCandidates=manual;invalidCandidates=invalid;history=restoredHistory;moves=b.moves;redoHistory=(b.redo||[]).map(h=>({state:{grid:h.state.grid,invalidCandidates:map(h.state.invalid)},move:h.move,lastMove:h.lastMove,checked:new Set(h.checked)}));
  lastMove=b.lastMove;selected=b.selected;stats.undos=b.undos;stats.deadEnds=b.deadEnds;
  pencilMode=!autoDomains&&!!b.pencilMode;isInfeasible=evaluateState();
  mpHintSeen=Number.isInteger(b.hintSeen)?b.hintSeen:0;wrongAssignments=new Map(b.wrong||[]);
  return true;
 }catch{}
 return false;
}
function mpApply(s,index=s.round.puzzleIndex,entry=null){
 const p=entry?.puzzle??s.round.puzzle;
 mpPuzzleIndex=index;mpAdvancePending=false;mpLastBoardSent=null;clearCooldown();
 $("mp-finish-place").hidden=true;
 ++requestId;confirmLoad();pendingPuzzleId=null;solution=[];solutionKnown=false;
 n=p.size;clues=p.clues.slice();initial=Array.from({length:n},(_,r)=>p.givens.slice(r*n,(r+1)*n));
 grid=initial.map(row=>row.slice());solutionView=null;history=[];redoHistory=[];moves=[];manualCandidates=new Map();invalidCandidates=new Map();
 checked=new Set();selected=-1;lastMove=-1;assistMode=mpModeFor(s.settings);deadEndDetection=mpDetectDeadEnds(s.settings);pencilMode=false;
 mpHintPending=false;mpHintSeen=0;wrongAssignments=new Map();
 autoDomains=assistMode==="full";
 isInfeasible=evaluateState();stats=freshStatistics();
 mpRoundId=s.round.id;mpPending=false;mpRejected=false;
 if(!entry){
  $("statistics").hidden=true;$("stats-toggle").setAttribute("aria-expanded","false");
 }
 $("source-note").textContent=(s.round.puzzleCount>1?"Puzzle "+(index+1)+" / "+s.round.puzzleCount+" · ":"")+n+" × "+n+" · "+mpDifficultyLabel(p.difficulty)+" · Assist: "+assistMode;
 closePicker();toggleHelp(false);
 const restored=mpRestore();
 // A finished board is authoritative. When local storage is unavailable or
 // stale, resume the server's latest acknowledged assignments.
 const authoritative=entry?.board??(s.round.puzzleFinished?s.round.myBoard:null);
 const serverBoard=authoritative??(!restored?s.round.myBoard:null);
 if(serverBoard&&!grid.flat().every((value,i)=>value===serverBoard[i])){
  grid=Array.from({length:n},(_,r)=>serverBoard.slice(r*n,(r+1)*n));
  history=[];redoHistory=[];moves=[];invalidCandidates=new Map();lastMove=-1;
 }
 isInfeasible=evaluateState();
 $("mp-game").hidden=false;render(false);
 if(isInfeasible)undoRequired();
 else setStatus("Round started. Solve your own board!");
}
let mpLevels=LEVELS;
let mpBankRequest;
const mpDifficultyLabel=key=>mpLevels.find(([id])=>id===key)?.[1]||key;

function mpLoadBank(version){
 if(mpBankRequest?.version===version)return;
 const request={version};
 mpBankRequest=request;
 mpCategories=null;mpCategoryError=false;
 mpLevels=version==="v3"?V3_LEVELS:version==="v2"?V2_LEVELS:LEVELS;
 const url=version?"/api/puzzles?bank="+version:"/api/puzzles";
 fetch(url,{cache:"no-store"}).then(r=>{if(!r.ok)throw Error();return r.json();}).then(data=>{
  if(mpBankRequest!==request)return;
  mpLevels=data.version==="v3"?V3_LEVELS:data.version==="v2"?V2_LEVELS:LEVELS;
  mpCategories=new Set(data.categories.map(c=>c.size+":"+c.difficulty));
  if(mpState)mpRenderSettings();
 }).catch(()=>{
  if(mpBankRequest!==request)return;
  mpCategoryError=true;
  if(mpState)mpRenderSettings();
 });
}

function mpSettings(){
 const domainAssist=$("mp-domain-assist").querySelector("input:checked").value;
 return {
  mode:$("mp-survival").getAttribute("aria-pressed")==="true"?"survival":"standard",
  bankSeconds:Number($("mp-bank").value),moveSeconds:Number($("mp-move").value),
  penaltySeconds:Number($("mp-penalty").value),
  size:Number($("mp-size").value),
  difficulty:mpLevels[Number($("mp-difficulty").value)][0],
  domainAssist,
  deadEndDetection:domainAssist!=="off"||mpSwitchOn("mp-dead-ends"),
  reveals:mpHintLimit($("mp-reveals").value),checks:mpHintLimit($("mp-checks").value),
  puzzleCount:mpPuzzleCount($("mp-puzzle-count").value)
 };
}

function mpPuzzleCount(value){return Math.min(15,Math.max(1,Math.trunc(Number(value)||1)));}
function mpSetupPuzzleCount(){
 const field=$("mp-puzzle-count"),slider=$("mp-puzzle-count-range");
 field.oninput=()=>{field.value=field.value.replace(/[^0-9]/g,"").slice(0,2);slider.value=String(mpPuzzleCount(field.value));if(mpCanConfigure())mpDraft=mpSettings();};
 field.onchange=field.onblur=()=>{const value=String(mpPuzzleCount(field.value));if(field.value!==value||Number(mpState?.settings?.puzzleCount??1)!==Number(value)){field.value=value;mpSettingsChanged(true);}};
 slider.oninput=()=>{field.value=slider.value;mpSettingsChanged(false);};
 slider.onchange=()=>{field.value=slider.value;mpSettingsChanged(true);};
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
 const editable=mpCanConfigure(),run=settings.mode==="survival";
 $("mp-standard-settings").hidden=run;
 $("mp-survival-settings").hidden=!run;
 for(const mode of ["standard","survival"]){
  const button=$("mp-"+mode);
  button.disabled=!editable;
  button.setAttribute("aria-pressed",String((mode==="survival")===run));
 }
 for(const [key,fallback] of [["bank",300],["move",5],["penalty",60]]){
  const field=$("mp-"+key),value=settings[key+"Seconds"]??fallback;
  field.disabled=!editable;
  field.value=value;
  $("mp-"+key+"-label").textContent=key==="bank"?mpBankTime(value*1000):(key==="penalty"?"−":"")+value+"s";
 }
 for(const kind of ["reveals","checks"])mpRenderHintSetting(kind,settings[kind]??0,editable);
 for(const id of ["mp-puzzle-count","mp-puzzle-count-range"]){$(id).value=String(settings.puzzleCount??1);$(id).disabled=!editable;}
 const ready=mpCategories?.size>0;
 const {size,difficulty}=settings,mode=mpModeFor(settings);
 const available=mpCategories?.has(size+":"+difficulty);
 const sizeLabel=size+" × "+size,difficultyLabel=mpDifficultyLabel(difficulty);
 $("mp-size").value=String(size);
 $("mp-size").disabled=!editable||!ready;
 $("mp-size").setAttribute("aria-valuetext",size+" by "+size);
 $("mp-size-out").textContent=sizeLabel;
 $("mp-difficulty").max=String(mpLevels.length-1);
 $("mp-difficulty").value=String(mpLevels.findIndex(([id])=>id===difficulty));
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
 const needsPlayers=run&&s.players.filter(p=>p.online).length<2;
 $("mp-start").disabled=!editable||!available||needsPlayers;
 $("mp-start").textContent=needsPlayers?"Waiting for a second player":run?"Start Survival":"Start round";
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

function mpRenderDetails(){
 const s=mpState,round=s?.round,dialog=$("mp-ranking-dialog");
 $("mp-ranking-table").setAttribute("aria-expanded",String(dialog.open));
 if(!round?.details){if(dialog.open)dialog.close();return;}
 const head=$("mp-details-head"),body=$("mp-details-body");
 const headers=["Rank","Player",...Array.from({length:round.puzzleCount},(_,i)=>"Puzzle "+(i+1)),"Total checks","Total reveals","Status"];
 head.replaceChildren(...headers.map(label=>{const cell=document.createElement("th");cell.scope="col";cell.textContent=label;return cell;}));
 body.replaceChildren(...round.details.map(r=>{
  const row=document.createElement("tr");
  for(const value of [r.rank,r.name+(r.playerId===s.you?" (you)":"")])row.insertCell().textContent=value;
  for(const p of r.puzzles){
   const cell=row.insertCell();
   if(p.elapsedMs===null){cell.textContent="—";continue;}
   const time=document.createElement("div"),hints=document.createElement("small");
   time.textContent=formatTime(Math.floor(p.elapsedMs/10))+(p.completed?"":" (unfinished)");
   hints.textContent=p.checks+" checks · "+p.reveals+" reveals";cell.append(time,hints);
  }
  row.insertCell().textContent=r.checks;row.insertCell().textContent=r.reveals;
  row.insertCell().textContent=r.completed===round.puzzleCount?mpFinishLabel(r.rank):r.completed+"/"+round.puzzleCount+" · "+(r.correct??0)+" pts";
  return row;
 }));
}
function mpOpenDetails(){
 if(mpState?.phase!=="finished"||!mpState.round?.details)return;
 mpRenderDetails();$("mp-ranking-dialog").showModal();$("mp-ranking-table").setAttribute("aria-expanded","true");
}
function mpRenderRoom(){
 const s=mpState;if(!s)return;
 $("mp-join").hidden=true;$("mp-room").hidden=false;$("mp-room-code").textContent=mpRoom;
 const host=s.host===s.you,lobby=s.phase==="lobby";
 mpRenderSettings();
 $("mp-end").hidden=!host||s.phase!=="running";$("mp-end").disabled=!mpConnected;
 $("mp-next").hidden=!host||s.phase!=="finished";$("mp-next").disabled=!mpConnected;
 $("mp-grants").hidden=mpSurviving()||!host||s.phase!=="running";
 for(const kind of ["check","reveal"])$("mp-grant-"+kind).disabled=!mpConnected;
 $("mp-review").hidden=mpSurviving()||!host||s.phase!=="finished"||s.round?.results.length===s.round?.participants.length;
 $("mp-review").disabled=!mpConnected||!!s.round?.reviewEnabled;
 $("mp-review").textContent=s.round?.reviewEnabled?"Solution review enabled":"Allow solution review";
 $("mp-players").replaceChildren(...s.players.map(p=>mpPlayerRow(p,s)));
 const round=s.round;$("mp-ranking").hidden=!round;
 if(round){
  const ranked=round.ranking.map(r=>{
   const player=s.players.find(p=>p.id===r.playerId),finished=r.completed===round.puzzleCount;
   const name=(r.name||player?.name||"Player")+(r.playerId===s.you?" (you)":"");
   if(mpSurviving()){
    const status=s.phase==="finished"?mpFinishLabel(r.rank):r.outAt!=null?"Eliminated":player?.online?"Playing":"Disconnected";
    return [String(r.rank),name,"",status+" · "+r.completed+" solved"];
   }
   const time=finished?formatTime(Math.floor(r.elapsedMs/10)):"—";
   const status=finished?mpFinishLabel(r.rank):s.phase==="finished"?"Did not finish":player?.online?"Playing":"Disconnected";
   const progress=round.puzzleCount>1||r.correct!==undefined?" · "+r.completed+"/"+round.puzzleCount:"";
   const correct=r.correct!==undefined?" · "+r.correct+" pts":"";
   return [String(r.rank),name,time,status+progress+correct];
  });
  $("mp-count").textContent=mpSurviving()?round.ranking.filter(r=>r.outAt==null).length+" remaining":round.results.length+" / "+round.participants.length+" finished";
  $("mp-results").replaceChildren(...ranked.map(values=>{
   const row=document.createElement("tr");
   for(const value of values)row.insertCell().textContent=value;
   const status=row.lastElementChild;
   status.className="mp-player-status"+(/^(Finished|Winner)/.test(status.textContent)?" finished":"");
   return row;
  }));
 }
 const details=!!round?.details;
 $("mp-ranking-table").tabIndex=details?0:-1;
 $("mp-ranking-table").classList.toggle("expandable",details);
 $("mp-ranking-expand").hidden=!details;
 mpRenderDetails();
 mpStatus(!mpConnected?"Disconnected — reconnecting. Timer continues.":lobby?(host?"Configure the round and start when ready.":"Waiting for host."):s.phase==="countdown"?"Get ready…":mpResult()?mpFinishMessage(s):s.phase==="finished"?"Round finished.":"Round running.");
}
function mpOnState(s,reconnected){
 const old=mpState,wasPlayable=mpCanPlay();
 const sameRound=old?.round?.id===s.round?.id;
 if(!sameRound||old?.phase!==s.phase||reconnected){
  cancelMistakeFlash();
  if(!sameRound||reconnected)mpAttempt=null;
 }
 if(!sameRound||old?.phase!==s.phase){mpDraft=null;mpHintPending=false;clearCooldown();}
 if(s.host!==s.you)mpDraft=null;
 if(sameRound&&s.round?.puzzleIndex!==mpPuzzleIndex&&!mpResult(s))mpSave();
 // A delayed packet should not rewind the estimated server clock. This
 // estimate only controls presentation, never move acceptance or billing.
 const offset=s.serverNow-performance.now();
 mpOffset=sameRound&&old?.phase==="running"&&s.settings.mode==="survival"
  ?Math.max(mpOffset,offset):offset;
 mpState=s;
 mpLoadBank(s.bankVersion??null);
 $("mp-budget").hidden=!mpSurviving()||!s.round?.puzzle;
 if(mpSurviving() && s.round?.puzzle){
  mpRenderSurvival(old,reconnected);
  mpRenderRoom();
  mpTick();
  return;
 }
 if(s.phase==="lobby"||s.phase==="countdown"){
  mpRoundId=null;mpPending=false;mpRejected=false;mpAdvancePending=false;$("mp-game").hidden=true;
 }else if(s.round?.puzzle&&(s.round.id!==mpRoundId||(!mpResult(s)&&s.round.puzzleIndex!==mpPuzzleIndex))){
  mpApply(s);
 }
 if(s.round?.id===mpRoundId&&s.round.puzzleIndex===mpPuzzleIndex&&s.round?.puzzle)mpApplyHint(s.round.hints?.last);
 const gainedReview=!!s.round?.reviewSolution&&!solutionKnown&&s.round.id===mpRoundId;
 if(gainedReview){
  solution=Array.from({length:n},(_,r)=>s.round.reviewSolution.slice(r*n,(r+1)*n));
  solutionKnown=true;
 }
 const result=mpResult(s),completed=s.round?.puzzleFinished;
 if(completed&&mpPuzzleIndex===s.round.puzzleIndex){
  mpPending=false;stats.elapsedCs=Math.floor(completed.elapsedMs/10);stats.frozen=true;
  const newlyCompleted=!sameRound||!old?.round?.puzzleFinished||old.round.puzzleIndex!==s.round.puzzleIndex;
  if(newlyCompleted){mpSave();showStatistics(true);setStatus(result?mpFinishMessage(s):"✓ Puzzle solved! Open the next puzzle when ready.");}
  if(result){$("mp-finish-place").textContent=mpFinishMessage(s);$("mp-finish-place").hidden=false;}
 }else if(result){
  mpPending=false;
 }else if(s.phase==="finished"){
  mpPending=false;mpAdvancePending=false;closePicker();
  stats.elapsedCs=Math.max(0,Math.floor((s.round.endedAt-(s.round.puzzleStartedAt??s.round.startAt))/10));stats.frozen=true;
  if(old?.phase!=="finished")setStatus("Round ended.");
 }else if(mpCanPlay()&&!mpRejected&&isSolved())mpSubmit();
 if(!$("mp-game").hidden){
  if(wasPlayable!==mpCanPlay()||gainedReview)render();
  else{mpRenderHints();mpRenderReview();}
 }
 if(mpCanPlay())mpSyncBoard();
 // Keep placement visible when returning to any completed puzzle.
 if(result){$("mp-finish-place").textContent=mpFinishMessage(s);$("mp-finish-place").hidden=false;}
 mpRenderRoom();
}
const mpSupportedBanks=["v1","v2","v3"];
function mpOpen(create=false){
 const gen=++mpGen;clearTimeout(mpRetry);clearInterval(mpPing);
 const url=new URL("/api/rooms/"+mpRoom+"/ws",location.href);url.protocol=location.protocol==="https:"?"wss:":"ws:";
 const ws=new WebSocket(url);mpSocket=ws;mpCreate=create;mpConnected=false;mpStatus("Connecting…");
 ws.onopen=()=>{if(gen!==mpGen)return;mpSend({type:"hello",token:mpToken,name:mpName,create,survivalProtocol:1,bankAware:true,supportedBanks:mpSupportedBanks});mpPing=setInterval(()=>{if(ws.readyState===1)ws.send("ping");},30000);};
 ws.onmessage=e=>{
  if(gen!==mpGen||e.data==="pong")return;
  let m;try{m=JSON.parse(e.data);}catch{return;}
  if(m.type==="state"){
   const reconnected=!mpConnected&&mpState?.round?.id===m.round?.id;
   mpConnected=true;mpCreate=false;mpAttempts=0;mpPut(mpKey(),JSON.stringify({token:mpToken,name:mpName,generated:mpName===mpGeneratedName}));
   const u=new URL(location.href);u.searchParams.set("room",mpRoom);window.history.replaceState(null,"",u);
   mpOnState(m,reconnected);
  }else if(m.type==="left"){mpLeaveLocal();return;
  }else if(m.type==="hint"){
   if(m.roundId!==mpRoundId||!mpState?.round||!m.hints||(m.puzzleIndex!==undefined&&m.puzzleIndex!==mpPuzzleIndex))return;
   mpState.round.hints={reveal:m.hints.reveal,check:m.hints.check};
   mpApplyHint(m.hints.last);
   if(mpCanPlay()&&!mpRejected&&isSolved())mpSubmit();
  }else if(m.type==="error"||m.type==="submission"){
   mpAttempt=null;mpPending=false;mpHintPending=false;mpAdvancePending=false;mpRejected=m.type==="submission";mpStatus(m.error||"Request rejected");
   if(!$("mp-game").hidden&&!mistakeFlash){render();setStatus(m.error||"Submission rejected");}
  }
 };
 ws.onclose=e=>{
  if(gen!==mpGen)return;
  cancelMistakeFlash();mpAttempt=null;
  clearInterval(mpPing);mpConnected=false;mpPending=false;mpHintPending=false;mpAdvancePending=false;mpLastBoardSent=null;mpDraft=null;
  if(e.code===4004&&create){mpJoin(true);return;}
  if([1008,1009,4001,4003].includes(e.code)){clearCooldown();closePicker();mpState=null;mpRoundId=null;$("mp-game").hidden=true;$("mp-ranking").hidden=true;$("mp-join").hidden=false;$("mp-room").hidden=true;mpStatus(e.reason||"Unable to join room");return;}
  if(mpState){mpRenderRoom();if(!$("mp-game").hidden)render();}
  mpStatus("Disconnected — reconnecting…");const delay=Math.min(30000,2000*2**Math.min(mpAttempts++,4));
  mpRetry=setTimeout(()=>mpOpen(mpCreate),delay+Math.random()*1000);
 };
 ws.onerror=()=>{if(gen===mpGen)mpStatus("Connection failed; retrying…");};
}
function mpJoin(create){
 const code=create?Array.from(crypto.getRandomValues(new Uint8Array(6)),v=>v.toString(16).padStart(2,"0")).join(""):$("mp-code").value.trim().toLowerCase();
 if(!/^[a-f0-9]{12}$/.test(code)){mpStatus("Enter a valid room code.");return;}
 ++mpGen;mpSocket?.close();clearTimeout(mpRetry);clearInterval(mpPing);clearCooldown();closePicker();
 mpAttempts=0;mpRoom=code;mpState=null;mpDraft=null;mpRoundId=null;mpPending=false;mpHintPending=false;mpRejected=false;
 let stored;try{stored=JSON.parse(mpGet(mpKey())||"null");}catch{}
 const savedName=mpCleanName(stored?.name||"").trim();
 const enteredName=mpCleanName($("mp-name").value).trim();
 if(!savedName&&!enteredName)mpUseGeneratedName();
 if(savedName)mpGeneratedName=stored.generated?savedName:"";
 mpName=savedName||enteredName||mpGeneratedName;
 $("mp-name").value=mpName;
 mpToken=stored?.token||crypto.randomUUID();
 mpPut(mpKey(),JSON.stringify({token:mpToken,name:mpName,generated:mpName===mpGeneratedName}));
 $("mp-game").hidden=true;$("mp-ranking").hidden=true;mpOpen(create);
}
function mpLeaveLocal(){
 cancelMistakeFlash();mpAttempt=null;
 ++mpGen;mpSocket?.close();clearTimeout(mpRetry);clearInterval(mpPing);clearCooldown();closePicker();
 mpState=null;mpDraft=null;mpRoundId=null;mpConnected=false;mpPending=false;mpHintPending=false;mpAdvancePending=false;
 $("mp-game").hidden=true;$("mp-ranking").hidden=true;$("mp-room").hidden=true;$("mp-join").hidden=false;
 if($("mp-ranking-dialog").open)$("mp-ranking-dialog").close();
 const u=new URL(location.href);u.searchParams.delete("room");window.history.replaceState(null,"",u);mpStatus("Left room. Enter its code to reconnect.");
}
function mpStartup(){
 $("show-solution").hidden=true;$("domains").disabled=true;
 mpSetupNickname();
 mpSetupHintSettings();mpSetupPuzzleCount();
 for(const mode of ["standard","survival"]){
  $("mp-"+mode).onclick=()=>{
   $("mp-survival").setAttribute("aria-pressed",String(mode==="survival"));
   mpSettingsChanged(true);
  };
 }
 $("mp-next-puzzle").onclick=mpAdvance;
 $("mp-previous-puzzle").onclick=()=>mpSurviving()?mpSpectate(-1):mpBrowse(mpPuzzleIndex-1);
 $("mp-browse-next").onclick=()=>mpSurviving()?mpSpectate(1):mpBrowse(mpPuzzleIndex+1);
 for(const kind of ["reveal","check"])$("mp-"+kind).onclick=()=>mpRequestHint(kind);
 $("mp-create").onclick=()=>mpJoin(true);$("mp-connect").onclick=()=>mpJoin(false);
 $("mp-code").onkeydown=e=>{if(e.key==="Enter")mpJoin(false);};
 for(const id of ["mp-size","mp-difficulty","mp-bank","mp-move","mp-penalty"]){
  $(id).oninput=()=>mpSettingsChanged(false);
  $(id).onchange=()=>mpSettingsChanged(true);
 }
 $("mp-domain-assist").onchange=()=>mpSettingsChanged(true);
 $("mp-dead-ends").onclick=()=>{
  $("mp-dead-ends").setAttribute("aria-checked",String(!mpSwitchOn("mp-dead-ends")));
  mpSettingsChanged(true);
 };
 $("mp-start").onclick=()=>mpSend({type:"start",settings:mpSettings()});
 $("mp-end").onclick=()=>mpSend({type:"end"});$("mp-next").onclick=()=>mpSend({type:"next",bankAware:true,supportedBanks:mpSupportedBanks});
 $("mp-review").onclick=()=>mpSend({type:"reveal-solution",roundId:mpRoundId});
 for(const kind of ["check","reveal"])$("mp-grant-"+kind).onclick=()=>mpSend({type:"grant",roundId:mpRoundId,kind});
 $("mp-invite").onclick=async()=>{const u=new URL(location.href);u.searchParams.set("room",mpRoom);try{await navigator.clipboard.writeText(u.href);mpStatus("Invite copied.");}catch{mpStatus("Share this URL: "+u.href);}};
 $("mp-leave").onclick=()=>{
  mpSave();
  if(mpConnected&&mpSend({type:"leave"})){mpStatus("Leaving room…");}
  else{mpStatus("Reconnect before leaving the room.");}
 };
 $("mp-ranking-table").onclick=mpOpenDetails;
 $("mp-ranking-table").onkeydown=e=>{if((e.key==="Enter"||e.key===" ")&&mpState?.phase==="finished"){e.preventDefault();mpOpenDetails();}};
 $("mp-ranking-expand").onclick=mpOpenDetails;
 $("mp-ranking-close").onclick=()=>$("mp-ranking-dialog").close();
 $("mp-ranking-dialog").onclose=()=>$("mp-ranking-table").setAttribute("aria-expanded","false");
 const code=new URL(location.href).searchParams.get("room")?.toLowerCase();
 if(code&&/^[a-f0-9]{12}$/.test(code)){
  $("mp-code").value=code;let saved;try{saved=JSON.parse(mpGet("skyscraper.room."+code)||"null");}catch{}
  if(saved?.name){$("mp-name").value=saved.name;mpJoin(false);}
 }
 setInterval(()=>{
  if(mpState?.phase==="countdown"&&mpConnected){const left=Math.max(0,Math.ceil((mpState.round.revealAt-mpNow())/1000));mpStatus(left?"Starting in "+left+"…":"Starting…");}
  if(mpSurviving())return mpTick();
  $("mp-clock").textContent=mpState?.phase==="running"&&!mpResult()?"Time: "+formatTime(mpRoundElapsed()):"";
 },100);
 document.addEventListener("click",mpSave);document.addEventListener("keyup",mpSave);window.addEventListener("pagehide",mpSave);
}

let mpWatching=null,mpAttempt=null;
function mpSurviving(){return mpState?.settings.mode==="survival";}
function mpBankTime(ms){
 const seconds=Math.ceil(Math.max(0,ms)/1000);
 return Math.floor(seconds/60)+":"+String(seconds%60).padStart(2,"0");
}
function mpHeight(index,value){
 if(!mpCanPlay())return;
 closePicker();
 mpPending=mpSend({type:"height",roundId:mpRoundId,revision:mpState.round.revision,index,value});
 if(mpPending)mpAttempt={index,value};
}
function mpSpectate(direction){
 const targets=mpState?.round?.targets;
 if(!targets?.length)return;
 const i=targets.findIndex(p=>p.playerId===mpWatching);
 mpWatching=targets[(i+direction+targets.length)%targets.length].playerId;
 mpRenderSurvival(null);
 mpTick();
}
function mpRenderSurvival(old,reconnected=false){
 const s=mpState,round=s.round,previous=old?.round;
 if(mistakeFlash){
  // A playable snapshot supersedes even a suspended timer or animation
  // frame. Repeated snapshots of the same pause keep the original pulse.
  if(round.transitionUntil || (round.eliminated&&previous?.eliminated))return;
  cancelMistakeFlash();
 }
 const target=round.targets?.find(p=>p.playerId===mpWatching)??round.targets?.[0]??round;
 const player=round.ranking.find(r=>r.playerId===target.playerId);
 const self=round.ranking.find(r=>r.playerId===s.you);
 const prior=previous?.id===round.id&&previous.ranking.find(r=>r.playerId===s.you);
 const missed=prior&&(self.mistakes>prior.mistakes||!!previous.transitionUntil);
 const solved=prior&&self.completed>prior.completed;
 let finalMistake;
 if(mpAttempt&&previous?.revision!==round.revision){
  const {index,value}=mpAttempt;
  mpAttempt=null;
  if(missed&&s.phase==="finished")finalMistake={index,value};
  else if(missed){
   // Leave room for a blank frame. Never start a stale flash on the new
   // board if the server already released it before this message arrived.
   const remaining=(round.transitionUntil??0)-mpNow();
   const duration=round.eliminated?500:Math.min(500,remaining-34);
   if(duration>0){
    return flashMistake($("mp-budget"),index,value,()=>{
     mpRenderSurvival(old);
     mpTick();
    },duration);
   }
  }
 }
 // A server snapshot releases the next board. A reconnect never replays
 // the pulse or unlocks an old board while the reveal is outstanding.
 $("board").classList.toggle("mistake-blank",!!round.transitionUntil);
 const watching=target.playerId!==s.you;
 const change=mpRoundId!==round.id||mpWatching!==target.playerId||mpPuzzleIndex!==target.puzzleIndex||!old;
 mpWatching=target.playerId;
 if(previous?.revision!==round.revision||round.eliminated||s.phase==="finished")mpPending=false;
 if(change){
  mpApply(s,target.puzzleIndex,{puzzle:target.puzzle,board:target.myBoard});
  $("statistics").hidden=true;
  $("stats-toggle").setAttribute("aria-expanded","false");
 }else if(!grid.flat().every((v,i)=>v===target.myBoard[i])){
  grid=Array.from({length:n},(_,r)=>target.myBoard.slice(r*n,(r+1)*n));
  lastMove=watching?-1:grid.flat().findIndex((v,i)=>v!==previous?.myBoard?.[i]);
  manualCandidates.delete(lastMove);
  isInfeasible=evaluateState();
  render();
 }else if(reconnected)render();
 $("mp-budget").hidden=false;
 $("mp-watching").textContent=(watching?"Eliminated · Watching "+player.name:"Survival")+" · "+player.completed+" solved";
 if(s.phase==="finished"){
  closePicker();render();
  if(finalMistake)flashMistake($("mp-budget"),finalMistake.index,finalMistake.value);
  setStatus(mpFinishLabel(self.rank)+" · "+self.completed+" solved · "+self.mistakes+" mistakes");
 }else if(watching){
  setStatus("Use Previous and Next to watch another player.");
 }else if(round.transitionUntil){
  setStatus("Wrong height · Next puzzle…");
 }else if(reconnected){
  setStatus("Reconnected. Continue solving.");
 }else if(change){
  setStatus(missed?"Wrong height · −"+s.settings.penaltySeconds+"s · New puzzle":solved?"Puzzle solved! Keep going.":"Select an empty square.");
 }else if(previous?.revision!==round.revision)setStatus("Correct! Select another square.");
 mpRenderReview();
}
function mpTick(){
 $("mp-clock").textContent="";
 const round=mpState?.round;
 if(!round?.puzzle)return;
 const now=round.endedAt??mpNow();
 round.ranking.forEach((p,i)=>{
  const elapsed=p.transitionUntil?0:Math.max(0,now-p.moveAt);
  const bank=p.outAt!=null?0:Math.max(0,p.bankMs-Math.max(0,elapsed-p.moveMs));
  const cell=$("mp-results").rows[i]?.cells[2],time=mpBankTime(bank);
  if(cell&&cell.textContent!==time)cell.textContent=time;
  if(p.playerId!==mpWatching)return;
  const move=Math.max(0,p.moveMs-elapsed);
  $("mp-time").textContent=round.endedAt!=null?mpFinishLabel(p.rank)+" · "+p.mistakes+" mistakes":
   "Bank "+mpBankTime(bank)+" · Move "+(move/1000).toFixed(2)+"s";
  $("mp-budget").classList.toggle("urgent",bank<=15000);
 });
}
