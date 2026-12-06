
let mpSocket,mpState,mpRoom="",mpToken="",mpName="",mpRoundId=null,mpPending=false,mpConnected=false,mpOffset=0,mpGen=0,mpAttempts=0,mpRetry,mpPing,mpCreate=false,mpRejected=false;
const mpGet=k=>{try{return sessionStorage.getItem(k);}catch{return null;}};
const mpPut=(k,v)=>{try{sessionStorage.setItem(k,v);}catch{}};
const mpNow=()=>performance.now()+mpOffset;
const mpKey=()=> "skyscraper.room."+mpRoom;
const mpStatus=t=>{$("mp-status").textContent=t;};
function mpSend(m){if(mpSocket?.readyState!==1)return false;mpSocket.send(JSON.stringify(m));return true;}
function mpResult(s=mpState){return s?.round?.results.find(x=>x.playerId===s.you);}
function mpCanPlay(){return mpState?.phase==="running"&&mpState.round.id===mpRoundId&&mpState.round.participants.includes(mpState.you)&&!mpResult()&&!mpPending;}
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
 mpPut(mpKey()+".board",JSON.stringify({id:mpRoundId,grid,manual:[...manualCandidates].map(([i,v])=>[i,[...v]]),invalid:[...invalidCandidates].map(([i,v])=>[i,[...v]]),history:history.map(h=>({grid:h.grid,invalid:[...h.invalidCandidates].map(([i,v])=>[i,[...v]])})),moves,lastMove,selected,undos:stats.undos,deadEnds:stats.deadEnds,pencilMode}));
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
 }catch{}
}
function mpApply(s){
 const p=s.round.puzzle;
 ++requestId;confirmLoad();pendingPuzzleId=null;solution=[];solutionKnown=false;
 n=p.size;clues=p.clues.slice();initial=Array.from({length:n},(_,r)=>p.givens.slice(r*n,(r+1)*n));
 grid=initial.map(row=>row.slice());history=[];moves=[];manualCandidates=new Map();invalidCandidates=new Map();
 checked=new Set();selected=-1;lastMove=-1;autoDomains=s.settings.autoDomains;pencilMode=false;
 isInfeasible=evaluateState();stats=freshStatistics();stats.domainAssist=autoDomains;
 mpRoundId=s.round.id;mpPending=false;mpRejected=false;
 $("statistics").hidden=true;$("stats-toggle").setAttribute("aria-expanded","false");
 $("source-note").textContent=n+" × "+n+" · "+p.difficulty.replaceAll("_"," ")+" · "+(autoDomains?"Auto":"Manual")+" domains locked";
 closePicker();toggleHelp(false);mpRestore();$("mp-game").hidden=false;render();
 setStatus("Round started. Solve your own board!");
}
function mpSettings(){const [size,difficulty]=$("mp-category").value.split(":");return {size:Number(size),difficulty,autoDomains:$("mp-auto").checked};}
function mpSettingsChanged(){if(mpState&&mpState.host===mpState.you&&mpState.phase==="lobby")mpSend({type:"settings",settings:mpSettings()});}
function mpRenderRoom(){
 const s=mpState;if(!s)return;
 $("mp-join").hidden=true;$("mp-room").hidden=false;$("mp-room-code").textContent=mpRoom;
 const host=s.host===s.you,lobby=s.phase==="lobby";
 $("mp-category").disabled=!host||!lobby||!mpConnected;$("mp-auto").disabled=!host||!lobby||!mpConnected;
 const category=s.settings.size+":"+s.settings.difficulty;
 if([...$("mp-category").options].some(o=>o.value===category))$("mp-category").value=category;
 $("mp-auto").checked=s.settings.autoDomains;
 $("mp-start").hidden=!host||!lobby;$("mp-start").disabled=!mpConnected||!$("mp-category").value;
 $("mp-end").hidden=!host||s.phase!=="running";$("mp-end").disabled=!mpConnected;
 $("mp-next").hidden=!host||s.phase!=="finished";$("mp-next").disabled=!mpConnected;
 $("mp-players").replaceChildren(...s.players.map(p=>{
  const li=document.createElement("li");li.textContent=p.name+(p.id===s.you?" (you)":"")+(p.id===s.host?" · Host":"")+(p.online?"":" · Offline");return li;
 }));
 const round=s.round;$("mp-ranking").hidden=!round;
 if(round){
  const ranked=round.results.map((r,i)=>[String(i+1),r.name+(r.playerId===s.you?" (you)":""),formatTime(Math.floor(r.elapsedMs/10)),"Finished"]);
  const finished=new Set(round.results.map(r=>r.playerId));
  for(const id of round.participants)if(!finished.has(id)){
   const p=s.players.find(x=>x.id===id);ranked.push(["—",(p?.name||"Player")+(id===s.you?" (you)":""),"—",s.phase==="finished"?"Did not finish":p?.online?"Playing":"Disconnected"]);
  }
  $("mp-count").textContent=round.results.length+" / "+round.participants.length+" finished";
  $("mp-results").replaceChildren(...ranked.map(values=>{const tr=document.createElement("tr");for(const value of values){const td=document.createElement("td");td.textContent=value;tr.append(td);}return tr;}));
 }
 mpStatus(!mpConnected?"Disconnected — reconnecting. Timer continues.":lobby?(host?"Configure the round and start when ready.":"Waiting for host."):s.phase==="countdown"?"Get ready…":s.phase==="finished"?"Round finished.":mpResult()?"Your solution was accepted.":"Round running.");
}
function mpOnState(s){
 const old=mpState;
 const wasPlayable=mpCanPlay();
 mpState=s;mpOffset=s.serverNow-performance.now();
 if(s.phase==="lobby"||s.phase==="countdown"){
  mpRoundId=null;mpPending=false;mpRejected=false;$("mp-game").hidden=true;
 }else if(s.round?.puzzle&&s.round.id!==mpRoundId)mpApply(s);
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
 if(!$("mp-game").hidden&&wasPlayable!==mpCanPlay())render();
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
   mpConnected=true;mpCreate=false;mpAttempts=0;mpPut(mpKey(),JSON.stringify({token:mpToken,name:mpName}));
   const u=new URL(location.href);u.searchParams.set("room",mpRoom);window.history.replaceState(null,"",u);
   mpOnState(m);
  }else if(m.type==="error"||m.type==="submission"){
   mpPending=false;mpRejected=m.type==="submission";mpStatus(m.error||"Request rejected");
   if(!$("mp-game").hidden){render();setStatus(m.error||"Submission rejected");}
  }
 };
 ws.onclose=e=>{
  if(gen!==mpGen)return;
  clearInterval(mpPing);mpConnected=false;mpPending=false;
  if(e.code===4004&&create){mpJoin(true);return;}
  if([1008,1009,4001,4003].includes(e.code)){mpState=null;mpRoundId=null;$("mp-game").hidden=true;$("mp-ranking").hidden=true;$("mp-join").hidden=false;$("mp-room").hidden=true;mpStatus(e.reason||"Unable to join room");return;}
  if(mpState){mpRenderRoom();if(!$("mp-game").hidden)render();}
  mpStatus("Disconnected — reconnecting…");const delay=Math.min(30000,2000*2**Math.min(mpAttempts++,4));
  mpRetry=setTimeout(()=>mpOpen(mpCreate),delay+Math.random()*1000);
 };
 ws.onerror=()=>{if(gen===mpGen)mpStatus("Connection failed; retrying…");};
}
function mpJoin(create){
 const name=$("mp-name").value.trim();
 const code=create?Array.from(crypto.getRandomValues(new Uint8Array(6)),v=>v.toString(16).padStart(2,"0")).join(""):$("mp-code").value.trim().toLowerCase();
 if(!name||!/^[a-f0-9]{12}$/.test(code)){mpStatus("Enter a nickname and a valid room code.");return;}
 ++mpGen;mpSocket?.close();clearTimeout(mpRetry);clearInterval(mpPing);
 mpAttempts=0;mpRoom=code;mpName=name;mpState=null;mpRoundId=null;mpPending=false;mpRejected=false;
 let stored;try{stored=JSON.parse(mpGet(mpKey())||"null");}catch{}
 mpToken=stored?.token||crypto.randomUUID();$("mp-game").hidden=true;$("mp-ranking").hidden=true;mpOpen(create);
}
function mpStartup(){
 $("show-solution").hidden=true;$("domains").disabled=true;
 $("mp-create").onclick=()=>mpJoin(true);$("mp-connect").onclick=()=>mpJoin(false);
 $("mp-category").onchange=mpSettingsChanged;$("mp-auto").onchange=mpSettingsChanged;
 $("mp-start").onclick=()=>mpSend({type:"start",settings:mpSettings()});
 $("mp-end").onclick=()=>mpSend({type:"end"});$("mp-next").onclick=()=>mpSend({type:"next"});
 $("mp-invite").onclick=async()=>{const u=new URL(location.href);u.searchParams.set("room",mpRoom);try{await navigator.clipboard.writeText(u.href);mpStatus("Invite copied.");}catch{mpStatus("Share this URL: "+u.href);}};
 $("mp-leave").onclick=()=>{
  mpSave();
  if(mpState?.phase==="lobby"&&mpState.host!==mpState.you)mpSend({type:"leave"});
  ++mpGen;mpSocket?.close();clearTimeout(mpRetry);clearInterval(mpPing);
  mpState=null;mpRoundId=null;mpConnected=false;mpPending=false;
  $("mp-game").hidden=true;$("mp-ranking").hidden=true;$("mp-room").hidden=true;$("mp-join").hidden=false;
  const u=new URL(location.href);u.searchParams.delete("room");window.history.replaceState(null,"",u);mpStatus("Left room. Enter its code to reconnect.");
 };
 const code=new URL(location.href).searchParams.get("room")?.toLowerCase();
 if(code&&/^[a-f0-9]{12}$/.test(code)){
  $("mp-code").value=code;let saved;try{saved=JSON.parse(mpGet("skyscraper.room."+code)||"null");}catch{}
  if(saved?.name){$("mp-name").value=saved.name;mpJoin(false);}
 }
 fetch("/api/puzzles",{cache:"no-store"}).then(r=>{if(!r.ok)throw Error();return r.json();}).then(data=>{
  $("mp-category").replaceChildren(...data.categories.map(c=>{const o=document.createElement("option");o.value=c.size+":"+c.difficulty;o.textContent=c.size+" × "+c.size+" · "+c.difficulty.replaceAll("_"," ");return o;}));
  if(mpState)mpRenderRoom();
  if(!$("mp-category").value)mpStatus("No puzzles loaded. Ask the administrator to import the puzzle bank.");
 }).catch(()=>mpStatus("Cannot load puzzle categories. Check Cloudflare configuration."));
 setInterval(()=>{
  if(mpState?.phase==="countdown"&&mpConnected){const left=Math.max(0,Math.ceil((mpState.round.revealAt-mpNow())/1000));mpStatus(left?"Starting in "+left+"…":"Starting…");}
  $("mp-clock").textContent=mpState?.phase==="running"&&!mpResult()?"Time: "+formatTime(mpElapsed()):"";
 },100);
 document.addEventListener("click",mpSave);document.addEventListener("keyup",mpSave);window.addEventListener("pagehide",mpSave);
}
