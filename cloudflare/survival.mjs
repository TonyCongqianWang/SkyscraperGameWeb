// 500 ms of feedback plus a blank frame. Only the server sets the reveal time.
export const transitionMs = 550;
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
function updateAllowances({round, settings}, ids, now) {
  const lead = Math.max(0, ...ids.map(id => round.progress[id].solved));
  for (const id of ids) {
    const p = round.progress[id];
    const allowance = settings.moveSeconds*1000 / 2**(lead-p.solved);
    if (p.moveMs !== allowance) {
      if (!p.transition) {
        p.bankMs = bankAt(p, now);
        p.moveAt = Math.max(p.moveAt, now-allowance);
      }
      p.moveMs = allowance;
    }
  }
}

const nextEvent = p => p.transition ? p.moveAt : deadline(p);

// Resolve equal-time eliminations together, before reveals. If that decides
// the round, the old board stays visible even when the alarm ran late.
export function settle(room, now, end = false) {
  if (room.phase !== "running") return;
  const {round} = room;
  const reveals = new Set();
  let ids = survivors(round);
  let at = now;
  while (ids.length > 1) {
    const next = Math.min(...ids.map(id => reveals.has(id) ? Infinity : nextEvent(round.progress[id])));
    if (next > now) break;
    at = next;
    for (const id of ids) {
      const p = round.progress[id];
      if (!p.transition && deadline(p) === next) p.outAt = next;
    }
    ids = survivors(round);
    updateAllowances(room, ids, at);
    if (ids.length <= 1) break;
    for (const id of ids) {
      const p = round.progress[id];
      if (p.transition && p.moveAt === next) reveals.add(id);
    }
  }
  // Publish only after replay. Keep the historical event time for final
  // boards. For ongoing play grant the full move at this server wake, once.
  for (const id of reveals) {
    const p = round.progress[id];
    delete p.transition;
    if (ids.length > 1 && !end) p.moveAt = p.startedAt = now;
  }
  if (ids.length > 1) {
    // A move, mistake or forfeit may also change the lead.
    updateAllowances(room, ids, now);
    if (!end) {
      room.deadline = Math.ceil(Math.min(...ids.map(id => nextEvent(round.progress[id]))));
      return;
    }
    at = now;
  }
  room.phase = "finished";
  round.endedAt = at;
  room.deadline = Math.ceil(at + 86_400_000);
}

export async function playHeight(room, id, message, now, draw, readyAt = () => now) {
  const {round, settings} = room;
  const current = round.progress[id];
  const {index, value} = message;
  if (room.phase !== "running" || message.roundId !== round.id || !current ||
      current.outAt != null || current.transition || now < current.moveAt || now >= deadline(current) ||
      message.revision !== current.revision ||
      !Number.isInteger(index) || current.board[index] !== 0 ||
      !Number.isInteger(value) || value < 1 || value > current.puzzle.size) return false;

  // Stage the move until any required D1 draw succeeds. A retry must
  // still see the original revision, bank, board and score.
  const p = {...current, board:current.board.slice()};
  p.bankMs = bankAt(p, now);
  p.moveAt = now;
  p.revision++;
  const correct = value === Number(p.puzzle.solution[index]);
  if (correct) {
    p.board[index] = value;
    if (!p.board.includes(0)) p.solved++;
  } else {
    p.mistakes++;
    p.bankMs = Math.max(0, p.bankMs-settings.penaltySeconds*1000);
    if (!p.bankMs) p.outAt = now;
  }
  if (p.outAt == null && (!correct || p.solved > current.solved)) {
    p.puzzle = await draw(p.puzzle);
    p.board = Array.from(p.puzzle.givens, Number);
    p.index++;
    if (!correct) {
      // Keep the old public board on screen until the fixed reveal. A
      // reconnect or spectator must not get an early look at the next one.
      const {puzzle,board,index,startedAt} = current;
      p.transition = {puzzle,board,index,startedAt};
      p.moveAt = Math.max(now,readyAt()) + transitionMs;
    }
    p.startedAt = p.moveAt;
  }
  round.progress[id] = p;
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
      moveMs:p?.moveMs, moveAt:p?.moveAt, bankMs:p?.bankMs,
      ...(p?.transition && phase==="running" ? {transitionUntil:p.moveAt} : {})};
  });
  const compare = (a,b) => a.outAt === b.outAt ? b.completed-a.completed : (b.outAt??Infinity)-(a.outAt??Infinity);
  ranking.sort(compare);
  ranking.forEach((entry,i) => {
    entry.rank = i && !compare(ranking[i-1], entry) ? ranking[i-1].rank : i+1;
  });
  function board(playerId) {
    const current = round.progress[playerId];
    // A read (including a reconnect) can never reveal a pending puzzle.
    const p = current.transition ?? current;
    return {playerId, puzzle:publicPuzzle(p.puzzle), myBoard:p.board,
      puzzleIndex:p.index, puzzleStartedAt:p.startedAt, revision:current.revision,
      ...(current.transition && phase==="running" ? {transitionUntil:current.moveAt} : {})};
  }
  return {id:round.id, revealAt:round.revealAt, startAt:round.startAt, endedAt:round.endedAt,
    participants:round.participants, results:[], ranking, eliminated:progress?.outAt != null,
    ...(live && progress ? board(id) : {}),
    ...(phase==="running" && progress?.outAt != null ? {targets:survivors(round).map(board)} : {})};
}
