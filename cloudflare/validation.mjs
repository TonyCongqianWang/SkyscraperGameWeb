export function matchesSolution(grid, puzzle) {
  return Array.isArray(grid) && grid.length === puzzle.size ** 2 &&
    grid.every(v => Number.isInteger(v) && v >= 1 && v <= puzzle.size) &&
    grid.join("") === puzzle.solution;
}
export function publicPuzzle(puzzle) {
  return {size:puzzle.size,difficulty:puzzle.difficulty,
    clues:[...puzzle.clues].map(Number),givens:[...puzzle.givens].map(Number)};
}
export function roomView(room, playerId, online, now, includeReceipt = false) {
  const round = room.round;
  const results = round ? [...round.results].sort((a,b)=>a.finishedAt-b.finishedAt) : [];
  return {
    type:"state", you:playerId, host:room.host, phase:room.phase,
    serverNow:now, settings:room.settings,
    players:room.players.map(p=>({id:p.id,name:p.name,online:online.has(p.id)})),
    round:round ? {
      id:round.id, revealAt:round.revealAt, startAt:round.startAt, endedAt:round.endedAt,
      participants:round.participants, results,
      hints:hintView(round, playerId, room.settings, includeReceipt),
      grants:round.grants ?? {reveal:0,check:0},
      reviewEnabled:!!round.solutionRevealed,
      ...(room.phase==="finished" && round.solutionRevealed &&
        round.participants.includes(playerId) && !results.some(r=>r.playerId===playerId) ?
        {reviewSolution:[...round.puzzle.solution].map(Number)} : {}),
      ...(room.phase === "running" || room.phase === "finished" ?
        {puzzle:publicPuzzle(round.puzzle)} : {})
    } : null
  };
}

export const validHintLimit = value => Number.isInteger(value) && value >= 0 && value <= 999;
export function playerHints(round, playerId, settings) {
  return round.hints?.[playerId] ?? {
    reveal: settings.reveals ?? 0, check: settings.checks ?? 0, last: null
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
  const puzzle = round.puzzle;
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
