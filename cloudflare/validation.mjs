export function matchesSolution(grid, puzzle) {
  return Array.isArray(grid) && grid.length === puzzle.size ** 2 &&
    grid.every(v => Number.isInteger(v) && v >= 1 && v <= puzzle.size) &&
    grid.join("") === puzzle.solution;
}
export function publicPuzzle(puzzle) {
  return {size:puzzle.size,difficulty:puzzle.difficulty,
    clues:[...puzzle.clues].map(Number),givens:[...puzzle.givens].map(Number)};
}
export function roomView(room, playerId, online, now) {
  const round = room.round;
  const results = round ? [...round.results].sort((a,b)=>a.finishedAt-b.finishedAt) : [];
  return {
    type:"state", you:playerId, host:room.host, phase:room.phase,
    serverNow:now, settings:room.settings,
    players:room.players.map(p=>({id:p.id,name:p.name,online:online.has(p.id)})),
    round:round ? {
      id:round.id, revealAt:round.revealAt, startAt:round.startAt, endedAt:round.endedAt,
      participants:round.participants, results,
      ...(room.phase === "running" || room.phase === "finished" ?
        {puzzle:publicPuzzle(round.puzzle)} : {})
    } : null
  };
}
