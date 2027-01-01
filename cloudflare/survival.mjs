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
      p.bankMs = bankAt(p, now);
      p.moveAt = Math.max(p.moveAt, now-allowance);
      p.moveMs = allowance;
    }
  }
}

// Replay each deadline with the leader at that instant. Equal deadlines
// form one event, so participant order cannot decide who survives.
export function settle(room, now, end = false) {
  if (room.phase !== "running") return;
  const {round} = room;
  for (const p of Object.values(round.progress)) {
    if (p.transition && p.moveAt <= now) delete p.transition;
  }
  let ids = survivors(round);
  let at = now;
  while (ids.length > 1) {
    const next = Math.min(...ids.map(id => deadline(round.progress[id])));
    if (next > now) break;
    at = next;
    for (const id of ids) {
      const p = round.progress[id];
      if (deadline(p) === next) p.outAt = next;
    }
    ids = survivors(round);
    updateAllowances(room, ids, at);
  }
  if (ids.length > 1) {
    // A move, mistake or forfeit may also change the lead.
    updateAllowances(room, ids, now);
    if (!end) {
      // Wake to reveal the board even if nobody sends another move.
      room.deadline = Math.ceil(Math.min(...ids.map(id => {
        const p = round.progress[id];
        return p.transition ? p.moveAt : deadline(p);
      })));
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
      current.outAt != null || now < current.moveAt || now >= deadline(current) ||
      message.revision !== current.revision ||
      !Number.isInteger(index) || current.board[index] !== 0 ||
      !Number.isInteger(value) || value < 1 || value > current.puzzle.size) return false;

  // Stage the move until any required D1 draw succeeds. A retry must
  // still see the original revision, bank, board and score.
  const p = {...current, board:current.board.slice()};
  delete p.transition;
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

export function survivalView(room, id, publicPuzzle, now) {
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
    const current = round.progress[playerId];
    const waiting = current.transition && (round.endedAt ?? now) < current.moveAt;
    const p = waiting ? current.transition : current;
    return {playerId, puzzle:publicPuzzle(p.puzzle), myBoard:p.board,
      puzzleIndex:p.index, puzzleStartedAt:p.startedAt, revision:current.revision,
      ...(waiting && phase==="running" ? {transitionUntil:current.moveAt} : {})};
  }
  return {id:round.id, revealAt:round.revealAt, startAt:round.startAt, endedAt:round.endedAt,
    participants:round.participants, results:[], ranking, eliminated:progress?.outAt != null,
    ...(live && progress ? board(id) : {}),
    ...(phase==="running" && progress?.outAt != null ? {targets:survivors(round).map(board)} : {})};
}
