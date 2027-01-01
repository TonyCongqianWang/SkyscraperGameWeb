import {survivalView} from "./survival.mjs";
export function matchesSolution(grid, puzzle) {
  return Array.isArray(grid) && grid.length === puzzle.size ** 2 &&
    grid.every(v => Number.isInteger(v) && v >= 1 && v <= puzzle.size) &&
    grid.join("") === puzzle.solution;
}
export function publicPuzzle(puzzle) {
  return {size:puzzle.size,difficulty:puzzle.difficulty,
    clues:[...puzzle.clues].map(Number),givens:[...puzzle.givens].map(Number)};
}
export const validPuzzleCount = value => Number.isInteger(value) && value>=1 && value<=15;
export const roundPuzzles = round => round.puzzles ?? [round.puzzle];
export function playerProgress(round, playerId) {
  const result=round.results.find(r=>r.playerId===playerId);
  return round.progress?.[playerId] ?? {index:0,completed:result?[{finishedAt:result.finishedAt,elapsedMs:result.elapsedMs}]:[],startedAt:round.startAt,board:null};
}
export function playerPuzzle(round,playerId) {
  return roundPuzzles(round)[playerProgress(round,playerId).index];
}
export function validBoard(grid,puzzle) {
  return Array.isArray(grid)&&grid.length===puzzle.size**2&&grid.every((value,i)=>
    Number.isInteger(value)&&value>=0&&value<=puzzle.size&&(!Number(puzzle.givens[i])||value===Number(puzzle.givens[i])));
}
export function correctAssignments(grid,puzzle) {
  if(!validBoard(grid,puzzle))return 0;
  return grid.reduce((sum,value,i)=>sum+(!Number(puzzle.givens[i])&&value?(value===Number(puzzle.solution[i])?1:-1):0),0);
}
export function rankedProgress(room) {
  const round=room.round,count=roundPuzzles(round).length;
  const final=room.phase==="finished";
  const entries=round.participants.map(playerId=>{
    const progress=playerProgress(round,playerId),result=round.results.find(r=>r.playerId===playerId);
    return {playerId,name:room.players.find(p=>p.id===playerId)?.name??result?.name??"Player",completed:result?count:progress.completed.length,
      ...(final&&!result?{correct:progress.completed.length>progress.index?0:correctAssignments(progress.board,playerPuzzle(round,playerId))}:{}),
      ...(result?{elapsedMs:result.elapsedMs}:{})};
  });
  const compare=(a,b)=>b.completed-a.completed||(a.completed===count?(a.elapsedMs??0)-(b.elapsedMs??0):final?(b.correct??0)-(a.correct??0):0);
  entries.sort(compare);
  return entries.map((entry,i)=>({...entry,rank:i&&compare(entries[i-1],entry)===0?null:i+1}))
    .map((entry,i,all)=>({...entry,rank:entry.rank??all.slice(0,i).reverse().find(x=>x.rank!==null).rank}));
}
export function roundDetails(room) {
 const round=room.round,count=roundPuzzles(round).length;
 return rankedProgress(room).map(entry=>{
  const progress=playerProgress(round,entry.playerId),hints=playerHints(round,entry.playerId,room.settings);
  const started=progress.startedAt??round.startAt;
  const end=Math.min(round.endedAt??started,progress.leftAt??Infinity);
  const puzzles=Array.from({length:count},(_,index)=>{
   const completed=progress.completed[index],usage=progress.hintUses?.[index]??{};
   const elapsedMs=completed?.elapsedMs??(index===progress.index&&started!=null&&end>=started?Math.max(0,end-started):null);
   return {elapsedMs,completed:!!completed,checks:usage.check??0,reveals:usage.reveal??0};
  });
  return {...entry,puzzles,checks:Math.max(0,(room.settings.checks??0)+(round.grants?.check??0)-hints.check),
    reveals:Math.max(0,(room.settings.reveals??0)+(round.grants?.reveal??0)-hints.reveal)};
 });
}
export function roomView(room, playerId, online, now, includeReceipt = false) {
  const round = room.round;
  const results = round ? [...round.results].sort((a,b)=>a.finishedAt-b.finishedAt) : [];
  const progress=round?playerProgress(round,playerId):null;
  const puzzle=round?playerPuzzle(round,playerId):null;
  const active=room.phase==="running"||room.phase==="finished";
  const finished=results.some(r=>r.playerId===playerId);
  const count=round?roundPuzzles(round).length:0;
  return {
    type:"state", you:playerId, host:room.host, phase:room.phase, bankVersion:room.bankVersion,
    serverNow:now, settings:room.settings,
    players:room.players.filter(p=>!p.left).map(p=>({id:p.id,name:p.name,online:online.has(p.id)})),
    round:round && room.settings.mode==="survival" ? survivalView(room,playerId,publicPuzzle,now) : round ? {
      id:round.id, revealAt:round.revealAt, startAt:round.startAt, endedAt:round.endedAt,
      participants:round.participants, results,
      puzzleCount:count,puzzleIndex:progress.index,completed:progress.completed.length,
      puzzleStartedAt:progress.startedAt??round.startAt,
      ...(progress.completed[progress.index]?{puzzleFinished:progress.completed[progress.index]}:{}),
      ...(active&&progress.board?{myBoard:progress.board}:{}),
      ranking:rankedProgress(room),
      ...(room.phase==="finished"?{details:roundDetails(room)}:{}),
      ...(active&&finished?{completedPuzzles:roundPuzzles(round).map((p,i)=>({
        puzzle:publicPuzzle(p),board:[...p.solution].map(Number),...progress.completed[i]
      }))}:{}),
      hints:hintView(round, playerId, room.settings, includeReceipt),
      grants:round.grants ?? {reveal:0,check:0},
      reviewEnabled:!!round.solutionRevealed,
      ...(room.phase==="finished" && round.solutionRevealed &&
        round.participants.includes(playerId) && !results.some(r=>r.playerId===playerId) ?
        {reviewSolution:[...puzzle.solution].map(Number)} : {}),
      ...(active ? {puzzle:publicPuzzle(puzzle)} : {})
    } : null
  };
}

export const validHintLimit = value => Number.isInteger(value) && value >= 0 && value <= 999;
export function playerHints(round, playerId, settings) {
  return round.hints?.[playerId] ?? {
    reveal: (settings.reveals ?? 0)+(round.grants?.reveal??0), check: (settings.checks ?? 0)+(round.grants?.check??0), last: null
  };
}

// Ordinary room snapshots contain only the requesting player's remaining quotas.
export function grantHint(round, settings, kind) {
  if (!["reveal","check"].includes(kind)) return false;
  const states=round.participants.map(id=>[id,playerHints(round,id,settings)]);
  if (states.some(([,state])=>!validHintLimit(state[kind]) || state[kind]>=999)) return false;
  round.grants ??= {reveal:0,check:0};
  round.grants[kind]++;
  round.hints ??= {};
  for (const [id,state] of states) round.hints[id]={...state,[kind]:state[kind]+1};
  return true;
}
export function hintView(round, playerId, settings, includeReceipt = false) {
  const {reveal, check, last} = playerHints(round, playerId, settings);
  return {reveal, check, ...(includeReceipt && last ? {last} : {})};
}

// Pure transition: a check returns only correctness, never the canonical height.
export function consumeHint(round, playerId, settings, message) {
  const {kind, index, value} = message;
  const puzzle = playerPuzzle(round,playerId);
  if (!["reveal", "check"].includes(kind) || !Number.isInteger(index) ||
      index < 0 || index >= puzzle.size ** 2 || Number(puzzle.givens[index])) return null;
  if (kind === "check" && (!Number.isInteger(value) || value < 1 || value > puzzle.size)) return null;
  const current = playerHints(round, playerId, settings);
  if (!validHintLimit(current[kind]) || current[kind] === 0) return null;
  const answer = Number(puzzle.solution[index]);
  if (!Number.isInteger(answer) || answer < 1 || answer > puzzle.size) return null;
  const last = {seq: (current.last?.seq ?? 0) + 1, kind, index,
    ...(kind === "reveal" ? {value: answer} : {value, correct: value === answer})};
  return {...current, [kind]: current[kind] - 1, last};
}
