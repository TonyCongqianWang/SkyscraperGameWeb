import {defaults, validMode, startSurvival, settle, playHeight} from "./survival.mjs";
import {DurableObject} from "cloudflare:workers";
import {handleApi, defaultBankVersion, puzzleBank, json} from "./api.mjs";
import {unpackPuzzle} from "./puzzle-codec.mjs";
import {matchesSolution, roomView, validHintLimit, consumeHint, hintView, grantHint, validPuzzleCount, roundPuzzles, playerProgress, playerPuzzle, validBoard} from "./validation.mjs";

const DAY = 86_400_000;
const ROUND_LIMIT = 7_200_000;
const JOIN_TIMEOUT = 15_000;
const MAX_PLAYERS = 24;
const survivalRefresh = "Refresh this page to play Survival";
const assistModes = ["off", "light", "full"];
const defaultSettings = {size: 5, difficulty: "medium", domainAssist: "off", autoDomains: false, deadEndDetection: true, reveals: 0, checks: 0, puzzleCount: 1};
const validSettings = (s, levels) => s && validMode(s) && Number.isInteger(s.size) && s.size >= 4 && s.size <= 9 &&
  levels.includes(s.difficulty) &&
  (s.domainAssist === undefined ? typeof s.autoDomains === "boolean" : assistModes.includes(s.domainAssist)) &&
  (s.deadEndDetection === undefined || typeof s.deadEndDetection === "boolean") &&
  (s.reveals === undefined || validHintLimit(s.reveals)) &&
  (s.checks === undefined || validHintLimit(s.checks)) &&
  (s.puzzleCount === undefined || validPuzzleCount(s.puzzleCount));
const validToken = t => typeof t === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(t);
function nameFor(value) {
  if (typeof value !== "string" || /[^A-Za-z _-]/.test(value)) return "";
  const name = value.trim();
  return name.length <= 24 ? name : "";
}

class RoomError extends Error {
  constructor(message, closeCode = 4003) {
    super(message);
    this.closeCode = closeCode;
  }
}

// Older clients only knew v1, or v1 and v2 when bankAware was true.
function supportsBank(message, version) {
  if (Array.isArray(message.supportedBanks)) return message.supportedBanks.includes(version);
  return version === "v1" || (version === "v2" && message.bankAware === true);
}

function send(ws, message) {
  try {
    ws.send(JSON.stringify(message));
  } catch {
    // The socket may have disconnected during a storage operation.
  }
}

export default {
  async fetch(request, env) {
    if (!new URL(request.url).pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    try {
      return await handleApi(request, env);
    } catch (error) {
      console.error("API failure", error);
      return json({error: "Service unavailable"}, 503);
    }
  }
};

export class GameRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.room = null;
    this.tail = Promise.resolve();
    this.messageLimits = new WeakMap();
    this.progressLimits = new WeakMap();
    ctx.blockConcurrencyWhile(async () => {
      this.room = await ctx.storage.get("room") || null;
      if (this.room) this.room.bankVersion ??= env.LEGACY_ROOM_BANK_VERSION ?? "v1";
    });
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  // Serialize mutations across D1 awaits, alarms and simultaneous submissions.
  serial(fn) {
    const next = this.tail.then(fn);
    this.tail = next.catch(() => {});
    return next;
  }

  sockets(exclude) {
    return this.ctx.getWebSockets().filter(ws => ws !== exclude && ws.readyState === 1);
  }

  async schedule(storage, deadline) {
    for (const ws of this.sockets()) {
      const session = ws.deserializeAttachment();
      if (session?.joinBy) deadline = Math.min(deadline, session.joinBy);
    }
    if (Number.isFinite(deadline)) await storage.setAlarm(deadline);
    else await storage.deleteAlarm();
  }

  async save(room) {
    await this.ctx.storage.transaction(async storage => {
      if (room) await storage.put("room", room);
      else await storage.delete("room");
      await this.schedule(storage, room?.deadline ?? Infinity);
    });
    this.room = room;
  }

  online(exclude) {
    return new Set(this.sockets(exclude).map(ws => ws.deserializeAttachment()?.playerId).filter(Boolean));
  }

  broadcast(exclude) {
    const online = this.online(exclude);
    const now = Date.now();
    for (const ws of this.sockets(exclude)) {
      const {playerId, v3, survival} = ws.deserializeAttachment() ?? {};
      if (!playerId) continue;
      if (this.room.bankVersion === "v3" && !v3) {
        ws.close(4003, "Refresh this page to play with the current puzzle bank");
        continue;
      }
      if (this.room.settings.mode === "survival" && !survival) {
        ws.close(4003, survivalRefresh);
        continue;
      }
      send(ws, roomView(this.room, playerId, online, now));
    }
  }

  async fetch(request) {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return json({error: "Upgrade required"}, 426);
    }
    return this.serial(async () => {
      if (this.sockets().length >= MAX_PLAYERS * 2) return json({error: "Room connection limit"}, 429);
      const joinBy = Date.now() + JOIN_TIMEOUT;
      const alarm = await this.ctx.storage.getAlarm();
      if (alarm === null || alarm > joinBy) await this.ctx.storage.setAlarm(joinBy);
      const {0: client, 1: server} = new WebSocketPair();
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({joinBy});
      return new Response(null, {status: 101, webSocket: client});
    });
  }

  async webSocketMessage(ws, raw) {
    const receivedAt = Date.now();
    return this.serial(async () => {
      if (ws.readyState !== 1 && !ws.deserializeAttachment()?.playerId) return;
      if (typeof raw !== "string" || raw.length > 4096) {
        ws.close(1009, "Invalid message");
        return;
      }
      let message;
      try { message=JSON.parse(raw); } catch {}
      const progressMessage=message?.type==="progress" || message?.type==="height";
      const limits=progressMessage?this.progressLimits:this.messageLimits;
      let limit = limits.get(ws);
      if (!limit || receivedAt - limit.since >= 10_000) {
        limit = {since: receivedAt, count: 0};
        limits.set(ws, limit);
      }
      if (++limit.count > (progressMessage?150:30)) {
        ws.close(1008, "Message limit exceeded");
        return;
      }

      try {
        if (!message || typeof message.type !== "string") throw new RoomError("Invalid message");
        const session = ws.deserializeAttachment();
        if (session?.playerId) {
          await this.action(ws, message, session.playerId, receivedAt);
        } else if (session?.joinBy >= Date.now() && message.type === "hello") {
          await this.hello(ws, message);
        } else {
          throw new RoomError("Join the room first");
        }
      } catch (error) {
        if (!(error instanceof RoomError)) console.error("Room operation failed", error);
        const reason = error instanceof RoomError ? error.message : "Room operation failed; retry";
        send(ws, {type: "error", error: reason});
        if (!ws.deserializeAttachment()?.playerId) ws.close(error.closeCode || 1011, reason);
      }
    });
  }

  async hello(ws, message) {
    if (!validToken(message.token)) throw new RoomError("Invalid nickname or token");

    // A reconnect may beat a delayed alarm. Publish due events once for
    // everyone, without waiting for any particular socket to acknowledge.
    if (this.room?.settings.mode === "survival" && this.room.phase === "running" &&
        this.room.deadline <= Date.now()) {
      const due = structuredClone(this.room);
      settle(due, Date.now());
      await this.save(due);
      this.broadcast();
    }
    const room = this.room ? structuredClone(this.room) : null;
    let player = room?.players.find(p => p.token === message.token);
    const bankVersion = room?.bankVersion ?? defaultBankVersion(this.env);
    const legacyV2 = bankVersion === "v2" && !message.supportedBanks &&
      (player || this.env.LEGACY_ROOM_BANK_VERSION === "v2");
    if (!legacyV2 && !supportsBank(message, bankVersion)) {
      throw new RoomError("Refresh this page to play with the current puzzle bank");
    }
    const survival = message.survivalProtocol === 1;
    if (room?.settings.mode === "survival" && !survival) throw new RoomError(survivalRefresh);
    if (room?.round && room.settings.mode === "survival" &&
        !room.round.participants.includes(player?.id)) {
      throw new RoomError("Join Survival before the round starts");
    }
    if (!player) {
      const name = nameFor(message.name);
      if (!name) throw new RoomError("Use letters, spaces, hyphens, or underscores in your nickname");
      player = {id: crypto.randomUUID(), name, token: message.token};
      if (!room) {
        if (message.create !== true) throw new RoomError("Room not found");
        await this.save({
          host: player.id, phase: "lobby", deadline: Date.now() + DAY,
          bankVersion, settings: {...defaultSettings, difficulty:bankVersion==="v3"?"medium_1":"medium"}, players: [player], round: null
        });
      } else {
        if (message.create === true) throw new RoomError("Room already exists", 4004);
        if (room.phase === "finished") throw new RoomError("Join after the round");
        if (room.players.filter(p=>!p.left).length >= MAX_PLAYERS || (room.round?.participants.length??0)>=MAX_PLAYERS) throw new RoomError("Room is full");
        room.players.push(player);
        if(room.round){
         room.round.participants.push(player.id);
         (room.round.progress??={})[player.id]={index:0,completed:[],startedAt:room.round.startAt,board:null};
        }
        if(!room.host)room.host=player.id;
        await this.save(room);
      }
    }

    if(player.left || (room&&room.round&&["countdown","running"].includes(room.phase)&&!room.round.participants.includes(player.id))){
      if(room.players.filter(p=>!p.left).length>=MAX_PLAYERS&&player.left)throw new RoomError("Room is full");
      if(room.round&&["countdown","running"].includes(room.phase)&&!room.round.participants.includes(player.id)){
       if(room.round.participants.length>=MAX_PLAYERS)throw new RoomError("Room is full");
       room.round.participants.push(player.id);
      }
      delete player.left;
      if(room.round?.progress?.[player.id])delete room.round.progress[player.id].leftAt;
      if(!room.host)room.host=player.id;
      await this.save(room);
    }

    for (const other of this.sockets(ws)) {
      if (other.deserializeAttachment()?.playerId === player.id) {
        other.serializeAttachment(null);
        other.close(4001, "Replaced connection");
      }
    }
    ws.serializeAttachment({playerId: player.id, survival, v3: supportsBank(message, "v3")});
    // A joining/reconnecting player can recover its last committed receipt.
    // Other sockets receive the ordinary state, without hint results.
    send(ws, roomView(this.room, player.id, this.online(), Date.now(), true));
    this.broadcast(ws);
  }

  async action(ws, message, playerId, receivedAt) {
    const room = structuredClone(this.room);
    const player = room?.players.find(p => p.id === playerId);
    if (!player || player.left) {
      ws.close(4003, "Room expired");
      return;
    }
    const host = playerId === room.host;
    const round = room.round;
    if (round && room.settings.mode === "survival") {
      if (!ws.deserializeAttachment().survival) throw new RoomError(survivalRefresh);
      const awaitingReveal = !!round.progress[playerId]?.transition;
      if (room.phase === "running" && receivedAt >= room.deadline) {
        settle(room, receivedAt);
        await this.save(structuredClone(room));
        this.broadcast();
      }
      if (message.type === "height" && room.phase === "running") {
        // A guessed move queued before publication cannot play the new board.
        if (awaitingReveal) throw new RoomError("Move unavailable");
        const accepted = await playHeight(room, playerId, message, receivedAt, async previous => {
          const [next] = await this.draw(room, 1, previous.slot);
          return next;
        }, Date.now);
        if (!accepted) throw new RoomError("Move unavailable");
        await this.save(room);
        this.broadcast();
        return;
      }
      if (!["end","next","leave"].includes(message.type)) throw new RoomError("Action unavailable in Survival");
    }
    const progress=round?playerProgress(round,playerId):null;
    const count=round?roundPuzzles(round).length:0;
    const currentPuzzle=round?playerPuzzle(round,playerId):null;
    const correctIndex=!!round&&(message.puzzleIndex===progress.index||(count===1&&message.puzzleIndex===undefined));
    const canPlay=!!round&&room.settings.mode!=="survival"&&message.roundId===round.id&&correctIndex&&round.participants.includes(playerId)&&
      room.phase==="running"&&receivedAt>=round.startAt&&receivedAt<room.deadline&&
      !round.results.some(result=>result.playerId===playerId)&&progress.completed.length===progress.index;
    switch (message.type) {
      case "settings":
      case "start": {
        if (!host || room.phase !== "lobby") throw new RoomError("Only the host can configure a waiting room");
        if (!validSettings(message.settings, puzzleBank(this.env, room.bankVersion).levels)) {
          throw new RoomError("Invalid round settings");
        }
        const {size, difficulty, autoDomains, deadEndDetection} = message.settings;
        const domainAssist = message.settings.domainAssist ?? (autoDomains ? "full" : "off");
        room.settings = {
          size, difficulty, domainAssist, autoDomains: domainAssist === "full",
          deadEndDetection: domainAssist !== "off" || deadEndDetection !== false,
          reveals: message.settings.reveals ?? 0, checks: message.settings.checks ?? 0,
          puzzleCount: message.settings.puzzleCount ?? 1
        };
        if (message.settings.mode === "survival") {
          if (!ws.deserializeAttachment().survival) throw new RoomError(survivalRefresh);
          Object.assign(room.settings, {mode:"survival", puzzleCount:1, reveals:0, checks:0, deadEndDetection:false});
          for (const key of Object.keys(defaults)) room.settings[key] = message.settings[key] ?? defaults[key];
        }
        if (message.type === "start") await this.startRound(room, ws);
        break;
      }
      case "progress": {
        // Board snapshots are private and do not disclose the correctness score during play.
        if(!canPlay||!validBoard(message.grid,currentPuzzle))return;
        if(progress.board?.every((value,i)=>value===message.grid[i]))return;
        progress.board=message.grid.slice();
        (round.progress??={})[playerId]=progress;
        await this.save(room);
        return;
      }
      case "advance": {
        if(!round||message.roundId!==round.id||!correctIndex||!round.participants.includes(playerId)||
          room.phase!=="running"||receivedAt>=room.deadline||progress.completed.length!==progress.index+1||
          progress.index+1>=count)throw new RoomError("Next puzzle unavailable");
        progress.index++;progress.startedAt=receivedAt;progress.board=null;
        (round.progress??={})[playerId]=progress;
        if(round.hints?.[playerId])round.hints[playerId].last=null;
        break;
      }
      case "hint": {
        if (!canPlay) {
          throw new RoomError("Hints are unavailable");
        }
        const next = consumeHint(round, playerId, room.settings, message);
        if (!next) throw new RoomError("Invalid hint or no uses remaining");
        (round.hints ??= {})[playerId] = next;
        const usage=(progress.hintUses??={})[progress.index]??={};
        usage[message.kind]=(usage[message.kind]??0)+1;
        (round.progress??={})[playerId]=progress;
        await this.save(room);
        // Only the requesting player receives the result and updated allowance.
        send(ws, {type: "hint", roundId: round.id, ...(count>1?{puzzleIndex:progress.index}:{}), hints: hintView(round, playerId, room.settings, true)});
        return;
      }
      case "submit": {
        if (!round || message.roundId !== round.id || !round.participants.includes(playerId)) {
          throw new RoomError("Not a participant in this round");
        }
        if (round.results.some(result => result.playerId === playerId)) {
          send(ws, roomView(this.room, playerId, this.online(), Date.now()));
          return;
        }
        if (!canPlay) {
          // A repeated submission of the just-completed puzzle is idempotent.
          if(correctIndex&&progress.completed.length>progress.index){send(ws,roomView(this.room,playerId,this.online(),Date.now()));return;}
          throw new RoomError("Round is not running or puzzle is not active");
        }
        if (!matchesSolution(message.grid, currentPuzzle)) {
          send(ws, {type: "submission", accepted: false, error: "Incorrect solution"});
          return;
        }
        progress.board=message.grid.slice();
        progress.completed.push({finishedAt:receivedAt,elapsedMs:receivedAt-(progress.startedAt??round.startAt)});
        (round.progress??={})[playerId]=progress;
        if(progress.completed.length===count){
          round.results.push({playerId,name:player.name,finishedAt:receivedAt,elapsedMs:receivedAt-round.startAt});
          if(this.allActiveFinished(room))this.finish(room);
        }
        break;
      }
      case "grant": {
        if (!host || !round || message.roundId!==round.id || room.phase!=="running" ||
            receivedAt>=room.deadline || !grantHint(round,room.settings,message.kind))
          throw new RoomError("Hint grant unavailable");
        break;
      }
      case "reveal-solution": {
        if (!host || !round || message.roundId!==round.id || room.phase!=="finished" ||
            round.results.length===round.participants.length)
          throw new RoomError("Solution reveal unavailable");
        round.solutionRevealed=true;
        break;
      }
      case "end":
        if (!host || room.phase !== "running") throw new RoomError("Action unavailable in this room state");
        this.finish(room);
        break;
      case "next": {
        if (!host || room.phase !== "finished") throw new RoomError("Action unavailable in this room state");
        const {version, levels} = puzzleBank(this.env);
        if (room.bankVersion !== version && !supportsBank(message, version)) {
          throw new RoomError("Refresh this page to start a new round with the current puzzle bank");
        }
        room.bankVersion = version;
        if (!levels.includes(room.settings.difficulty)) room.settings.difficulty = version === "v3" ? (room.settings.size === 4 ? "easy_1" : "medium_1") : defaultSettings.difficulty;
        const online = this.online();
        room.phase = "lobby";
        room.round = null;
        room.deadline = Date.now() + DAY;
        room.players = room.players.filter(p => !p.left && (p.id === room.host || online.has(p.id)));
        break;
      }
      case "leave": {
        if(room.round){
         player.left=true;
         if(room.phase==="running"||room.phase==="countdown"){
          progress.leftAt=receivedAt;
          (round.progress??={})[playerId]=progress;
         }
        }else room.players=room.players.filter(p=>p.id!==playerId);
        if(host){
         const others=room.players.filter(p=>!p.left&&p.id!==playerId);
         const online=this.online(ws);
         const connected=others.filter(p=>online.has(p.id));
         const candidates=connected.length?connected:others;
         room.host=candidates.length?candidates[Math.floor(Math.random()*candidates.length)].id:null;
        }
        if (room.settings.mode === "survival" && room.phase === "running") {
          progress.outAt ??= receivedAt;
          settle(room, receivedAt);
        } else if (room.phase==="running" && this.allActiveFinished(room)) this.finish(room);
        await this.save(room);
        ws.serializeAttachment(null);
        send(ws,{type:"left"});
        ws.close(1000,"Left room");
        this.broadcast();
        return;
      }
      default:
        throw new RoomError("Action unavailable in this room state");
    }
    await this.save(room);
    this.broadcast();
  }

  async draw(room, puzzleCount, exclude) {
    const {size, difficulty} = room.settings;
    const {table, version, db} = puzzleBank(this.env, room.bankVersion);
    // Compact bank slots are dense and start at one. The primary key can find the last slot directly.
    const countExpression = version !== "v1" ? "max(slot)" : "count(*)";
    const count = room.round?.categorySize ?? await db.prepare(
      `SELECT ${countExpression} AS n FROM ${table} WHERE size=? AND difficulty=?`
    ).bind(size, difficulty).first("n");

    if (room.round) room.round.categorySize = count;
    if (!count) throw new RoomError("No puzzles for this size and difficulty");
    if(count<Math.max(puzzleCount, room.settings.mode==="survival"?2:1))throw new RoomError("Not enough distinct puzzles for this round");
    const offsets=new Set();
    while (offsets.size < puzzleCount) {
      const offset = Math.floor(Math.random()*count);
      if (offset+1 !== exclude) offsets.add(offset);
    }
    let puzzles;
    if (version !== "v1") {
      const slots = [...offsets].map(offset => offset + 1);
      const placeholders = slots.map(() => "?").join(",");
      const {results} = await db.prepare(
        `SELECT slot,size,difficulty,payload FROM ${table} WHERE size=? AND difficulty=? AND slot IN (${placeholders})`
      ).bind(size, difficulty, ...slots).all();
      const bySlot = new Map(results.map(row => [row.slot, {...unpackPuzzle(row),slot:row.slot}]));
      puzzles = slots.map(slot => bySlot.get(slot));
    } else {
      puzzles = await Promise.all([...offsets].map(offset => db.prepare(
        `SELECT size,difficulty,clues,givens,solution FROM ${table} WHERE size=? AND difficulty=? ORDER BY id LIMIT 1 OFFSET ?`
      ).bind(size, difficulty, offset).first().then(row => row && {...row, slot:offset+1})));
    }

    if(puzzles.some(p=>!p))throw new RoomError("Puzzle bank changed; try again");

    return puzzles;
  }

  async startRound(room, ws) {
    const puzzles = await this.draw(room, room.settings.puzzleCount ?? 1);
    const online = this.online();
    if (room.settings.mode === "survival") {
      for (const socket of this.sockets()) {
        const session = socket.deserializeAttachment();
        if (session?.playerId && !session.survival)
          throw new RoomError("All players must refresh their pages before starting Survival");
      }
    }
    if (room.settings.mode === "survival" && online.size < 2)
      throw new RoomError("Survival needs at least two connected players");
    if (ws.readyState !== 1) throw new RoomError("Host disconnected");
    room.phase = "countdown";
    room.deadline = Date.now() + 3000;
    room.round = {
      id: crypto.randomUUID(), revealAt: room.deadline, startAt: null, puzzles, results: [], hints: {}, progress:{},
      participants: room.players.filter(p => !p.left && online.has(p.id)).map(p => p.id)
    };
  }

  allActiveFinished(room){
    const active=room.round.participants.filter(id=>!room.players.find(p=>p.id===id)?.left);
    return active.length>0&&active.every(id=>room.round.results.some(r=>r.playerId===id));
  }

  finish(room) {
    if (room.settings.mode === "survival") return settle(room, Date.now(), true);
    room.phase = "finished";
    room.round.endedAt = Date.now();
    // Someone who solved a puzzle but never opened the next one has no
    // assignments yet on their first unfinished puzzle.
    for(const id of room.round.participants){
      const progress=playerProgress(room.round,id);
      if(progress.completed.length>progress.index&&progress.completed.length<roundPuzzles(room.round).length){
        progress.index++;progress.board=null;progress.startedAt=room.round.endedAt;
        (room.round.progress??={})[id]=progress;
        if(room.round.hints?.[id])room.round.hints[id].last=null;
      }
    }
    room.deadline = room.round.endedAt + DAY;
  }

  async webSocketClose(ws) {
    try {
      ws.close(1000, "Closed");
    } catch {}
    return this.serial(async () => {
      if (this.room && ws.deserializeAttachment()?.playerId) this.broadcast(ws);
    });
  }

  async webSocketError(ws) {
    try {
      ws.close(1011, "Connection error");
    } catch {}
    return this.webSocketClose(ws);
  }

  async alarm() {
    return this.serial(async () => {
      const now = Date.now();
      for (const ws of this.sockets()) {
        const session = ws.deserializeAttachment();
        if (session?.joinBy && session.joinBy <= now) ws.close(4003, "Join timed out");
      }

      const room = structuredClone(this.room);
      if (!room || now < room.deadline) {
        await this.schedule(this.ctx.storage, room?.deadline ?? Infinity);
        return;
      }
      if (room.phase === "countdown") {
        room.phase = "running";
        room.round.startAt = now;
        room.deadline = now + ROUND_LIMIT;
        if (room.settings.mode === "survival") {
          startSurvival(room, now);
        }
      } else if (room.phase === "running" && room.settings.mode === "survival") {
        settle(room, now);
      } else if (room.phase === "running") {
        this.finish(room);
      } else {
        await this.save(null);
        for (const ws of this.sockets()) ws.close(4003, "Room expired");
        return;
      }
      await this.save(room);
      this.broadcast();
    });
  }
}
