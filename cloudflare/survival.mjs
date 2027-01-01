export const defaults = {bankSeconds:300, moveSeconds:5, penaltySeconds:60};

export function validMode(settings) {
  if (settings.mode === undefined || settings.mode === "standard") return true;
  return settings.mode === "survival" && Object.keys(defaults).every(key => {
    const value = settings[key] ?? defaults[key];
    return Number.isInteger(value) && value >= 1 && value <= (key === "moveSeconds" ? 60 : 3600);
  });
}

function survivors(round) {
  return round.participants.filter(id => round.progress[id].outAt == null);
}

export function startSurvival(room, now) {
  const {round, settings} = room;
  for (const id of round.participants) {
    round.progress[id] = {
      puzzle:round.puzzles[0], index:0, solved:0, mistakes:0, revision:0,
      board:Array.from(round.puzzles[0].givens, Number),
      startedAt:now, moveAt:now, moveMs:settings.moveSeconds*1000,
      bankMs:settings.bankSeconds*1000
    };
    if (room.players.find(player=>player.id===id)?.left) round.progress[id].outAt = now;
  }
  settle(room, now);
}

const bankAt = (p, now) => Math.max(0, p.bankMs - Math.max(0, now-p.moveAt-p.moveMs));
const deadline = p => p.moveAt+p.moveMs+p.bankMs;

// Recompute after each elimination or solve. A shorter grace period can
// expire immediately, but never deduct time already spent under the old rule.
export function settle(room, now, end = false) {
  const {round, settings} = room;
  for (const id of survivors(round)) {
    const p = round.progress[id];
    if (deadline(p) <= now) p.outAt = deadline(p);
  }
  const ids = survivors(round);
  const lead = Math.max(0, ...ids.map(id => round.progress[id].solved));
  for (const id of ids) {
    const p = round.progress[id];
    const allowance = settings.moveSeconds*1000 / 2**(lead-p.solved);
    if (p.moveMs !== allowance) {
      p.bankMs = bankAt(p, now);
      p.moveAt = Math.max(p.moveAt, now-allowance);
      p.moveMs = allowance;
    }
  }
  if (end || ids.length <= 1) {
    room.phase = "finished";
    round.endedAt = now;
    room.deadline = now + 86_400_000;
  } else {
    room.deadline = Math.ceil(Math.min(...ids.map(id => deadline(round.progress[id]))));
  }
}

export async function playHeight(room, id, message, now, draw) {
  const {round, settings} = room;
  const p = round.progress[id];
  const {index, value} = message;
  if (message.roundId !== round.id || !p || p.outAt != null ||
      message.revision !== p.revision || !Number.isInteger(index) || p.board[index] !== 0 ||
      !Number.isInteger(value) || value < 1 || value > p.puzzle.size) return false;

  p.bankMs = bankAt(p, now);
  p.moveAt = now;
  p.revision++;
  const correct = value === Number(p.puzzle.solution[index]);
  if (correct) {
    p.board[index] = value;
    if (p.board.includes(0)) {
      settle(room, now);
      return true;
    }
    p.solved++;
  } else {
    p.mistakes++;
    p.bankMs = Math.max(0, p.bankMs-settings.penaltySeconds*1000);
    if (!p.bankMs) p.outAt = now;
  }
  if (p.outAt == null) {
    p.puzzle = await draw(p.puzzle);
    p.board = Array.from(p.puzzle.givens, Number);
    p.index++;
    p.startedAt = now;
  }
  settle(room, now);
  return true;
}

export function survivalView(room, id, publicPuzzle) {
  const {round, phase} = room;
  const live = phase !== "countdown";
  const progress = round.progress[id];
  const ranking = round.participants.map(playerId => {
    const p = round.progress[playerId];
    return {playerId, name:room.players.find(x=>x.id===playerId).name,
      completed:p?.solved ?? 0, mistakes:p?.mistakes ?? 0, outAt:p?.outAt,
      moveMs:p?.moveMs, moveAt:p?.moveAt, bankMs:p?.bankMs};
  });
  const compare = (a,b) => a.outAt === b.outAt ? b.completed-a.completed : (b.outAt??Infinity)-(a.outAt??Infinity);
  ranking.sort(compare);
  ranking.forEach((entry,i) => {
    entry.rank = i && !compare(ranking[i-1], entry) ? ranking[i-1].rank : i+1;
  });
  function board(playerId) {
    const p = round.progress[playerId];
    return {playerId, puzzle:publicPuzzle(p.puzzle), myBoard:p.board,
      puzzleIndex:p.index, puzzleStartedAt:p.startedAt, revision:p.revision};
  }
  return {id:round.id, revealAt:round.revealAt, startAt:round.startAt, endedAt:round.endedAt,
    participants:round.participants, results:[], ranking, eliminated:progress?.outAt != null,
    ...(live && progress ? board(id) : {}),
    ...(phase==="running" && progress?.outAt != null ? {targets:survivors(round).map(board)} : {})};
}
