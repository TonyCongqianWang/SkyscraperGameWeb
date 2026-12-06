import {DurableObject} from "cloudflare:workers";
import {handleApi, LEVELS, json} from "./api.mjs";
import {matchesSolution, roomView} from "./validation.mjs";

const DAY=86400000, ROUND_LIMIT=2*60*60*1000, MAX_PLAYERS=24;
const defaultSettings={size:5,difficulty:"medium",autoDomains:false};
const validSettings=s=>s && Number.isInteger(s.size) && s.size>=4 && s.size<=9 &&
  LEVELS.includes(s.difficulty) && typeof s.autoDomains==="boolean";
const safeSend=(ws,message)=>{try {ws.send(JSON.stringify(message));} catch {}};
const validToken=t=>typeof t==="string" && /^[a-f0-9-]{36}$/.test(t);
const nameFor=n=>typeof n==="string" ? n.trim().slice(0,24) : "";

export default {
  async fetch(request,env) {
    if (new URL(request.url).pathname.startsWith("/api/")) {
      try { return await handleApi(request,env); }
      catch (error) { console.error("API failure",error); return json({error:"Service unavailable"},503); }
    }
    return env.ASSETS.fetch(request);
  }
};

export class GameRoom extends DurableObject {
  constructor(ctx,env) {
    super(ctx,env);
    this.ctx=ctx; this.env=env; this.room=null; this.tail=Promise.resolve();
    ctx.blockConcurrencyWhile(async()=>{this.room=await ctx.storage.get("room") || null;});
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping","pong"));
  }
  // Serialize mutations across D1 awaits, alarms and multiple simultaneous submissions.
  serial(fn) {
    const next=this.tail.then(fn);
    this.tail=next.catch(()=>{});
    return next;
  }
  async save() { await this.ctx.storage.put("room",this.room); }
  online(exclude) {
    return new Set(this.ctx.getWebSockets().filter(s=>s!==exclude && s.readyState===1)
      .map(s=>s.deserializeAttachment()?.playerId).filter(Boolean));
  }
  broadcast(exclude) {
    if (!this.room) return;
    const online=this.online(exclude), now=Date.now();
    for (const ws of this.ctx.getWebSockets()) {
      if (ws===exclude) continue;
      const playerId=ws.deserializeAttachment()?.playerId;
      if (playerId) safeSend(ws,roomView(this.room,playerId,online,now));
    }
  }
  async fetch(request) {
    if (request.headers.get("Upgrade")?.toLowerCase()!=="websocket") return json({error:"Upgrade required"},426);
    return this.serial(async()=>{
      if (this.ctx.getWebSockets().length>=MAX_PLAYERS*2) return json({error:"Room connection limit"},429);
      const pair=new WebSocketPair(), client=pair[0], server=pair[1];
      // Hibernatable sockets; no server-side interval or per-move traffic.
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({});
      if (!this.room && await this.ctx.storage.getAlarm()===null) await this.ctx.storage.setAlarm(Date.now()+600000);
      return new Response(null,{status:101,webSocket:client});
    });
  }
  async webSocketMessage(ws,raw) {
    const receivedAt=Date.now();
    return this.serial(async()=>{
      try {
        if (typeof raw!=="string" || raw.length>4096) {ws.close(1009,"Invalid message");return;}
        let m; try {m=JSON.parse(raw);} catch {throw Error("Invalid message");}
        if (!m || typeof m!=="object") throw Error("Invalid message");
        const attached=ws.deserializeAttachment() || {};
        if (!attached.playerId) {
          if (m.type!=="hello") throw Error("Join the room first");
          await this.hello(ws,m); return;
        }
        const player=this.room?.players.find(p=>p.id===attached.playerId);
        if (!player) {ws.close(4003,"Room expired");return;}
        const r=this.room;
        const isHost=player.id===r.host;
        if (m.type==="settings" || m.type==="start") {
          if (!isHost || r.phase!=="lobby") throw Error("Only the host can configure a waiting room");
          if (!validSettings(m.settings)) throw Error("Invalid round settings");
          const settings={size:m.settings.size,difficulty:m.settings.difficulty,autoDomains:m.settings.autoDomains};
          if (m.type==="settings") {r.settings=settings;await this.save();this.broadcast();return;}
          const filter=[settings.size,settings.difficulty];
          const count=await this.env.DB.prepare("SELECT COUNT(*) AS n FROM puzzles WHERE size=? AND difficulty=?").bind(...filter).first("n");
          if (!count) throw Error("No puzzles for this size and difficulty");
          // Uniform choice within the small indexed category, not ORDER BY RANDOM().
          const offset=Math.floor(Math.random()*count);
          const puzzle=await this.env.DB.prepare("SELECT size,difficulty,clues,givens,solution FROM puzzles WHERE size=? AND difficulty=? ORDER BY id LIMIT 1 OFFSET ?").bind(...filter,offset).first();
          if (!puzzle) throw Error("Puzzle bank changed; try again");
          const online=this.online();
          r.settings=settings; r.phase="countdown";
          r.round={id:crypto.randomUUID(),revealAt:Date.now()+3000,startAt:null,
            participants:r.players.filter(p=>online.has(p.id)).map(p=>p.id),puzzle,results:[]};
          await this.save();
          await this.ctx.storage.setAlarm(r.round.revealAt);
          this.broadcast(); return;
        }
        if (m.type==="submit") {
          const round=r.round;
          if (!round || m.roundId!==round.id || !round.participants.includes(player.id)) throw Error("Not a participant in this round");
          // Duplicate acknowledgments are idempotent, including after the last finish.
          if (round.results.some(x=>x.playerId===player.id)) {this.broadcast();return;}
          if (r.phase!=="running" || receivedAt<round.startAt || receivedAt>round.startAt+ROUND_LIMIT) throw Error("Round is not running");
          if (!matchesSolution(m.grid,round.puzzle)) {safeSend(ws,{type:"submission",accepted:false,error:"Incorrect solution"});return;}
          round.results.push({playerId:player.id,name:player.name,finishedAt:receivedAt,
            elapsedMs:receivedAt-round.startAt});
          if (round.results.length===round.participants.length) r.phase="finished";
          await this.save();
          if (r.phase==="finished") await this.ctx.storage.setAlarm(Date.now()+DAY);
          this.broadcast();return;
        }
        if (m.type==="end" && isHost && r.phase==="running") {
          r.phase="finished";await this.save();await this.ctx.storage.setAlarm(Date.now()+DAY);this.broadcast();return;
        }
        if (m.type==="next" && isHost && r.phase==="finished") {
          r.phase="lobby";r.round=null;
          const online=this.online();r.players=r.players.filter(p=>p.id===r.host||online.has(p.id));
          await this.save();await this.ctx.storage.setAlarm(Date.now()+DAY);this.broadcast();return;
        }
        if (m.type==="leave" && r.phase==="lobby" && !isHost) {
          r.players=r.players.filter(p=>p.id!==player.id);await this.save();ws.close(1000,"Left room");this.broadcast(ws);return;
        }
        throw Error("Action unavailable in this room state");
      } catch(error) {
        // Restore durable state in case a write failed. Do not send internal exception details.
        this.room=await this.ctx.storage.get("room") || null;
        const allowed=["Invalid message","Join the room first","Only the host can configure a waiting room","Invalid round settings","No puzzles for this size and difficulty","Puzzle bank changed; try again","Not a participant in this round","Round is not running","Action unavailable in this room state","Room not found","Room already exists","Room is full","Join after the round","Invalid nickname or token"];
        safeSend(ws,{type:"error",error:allowed.includes(error.message)?error.message:"Room operation failed; retry"});
        if (!ws.deserializeAttachment()?.playerId) ws.close(4003,"Unable to join");
      }
    });
  }
  async hello(ws,m) {
    if (!validToken(m.token)||!nameFor(m.name)) throw Error("Invalid nickname or token");
    if (!this.room) {
      if (m.create!==true) throw Error("Room not found");
      const host={id:crypto.randomUUID(),name:nameFor(m.name),token:m.token};
      this.room={host:host.id,phase:"lobby",settings:{...defaultSettings},players:[host],round:null};
      await this.save();await this.ctx.storage.setAlarm(Date.now()+DAY);
    }
    const r=this.room;
    let player=r.players.find(p=>p.token===m.token);
    if (!player) {
      if (m.create===true) throw Error("Room already exists");
      if (r.phase!=="lobby") throw Error("Join after the round");
      if (r.players.length>=MAX_PLAYERS) throw Error("Room is full");
      player={id:crypto.randomUUID(),name:nameFor(m.name),token:m.token};
      r.players.push(player);await this.save();
    }
    for (const other of this.ctx.getWebSockets()) {
      if (other!==ws && other.deserializeAttachment()?.playerId===player.id) other.close(4001,"Replaced connection");
    }
    ws.serializeAttachment({playerId:player.id});
    this.broadcast();
  }
  async webSocketClose(ws) {try {ws.close(1000,"Closed");} catch {} return this.serial(async()=>{this.broadcast(ws);});}
  async webSocketError(ws) {try {ws.close(1011,"Connection error");} catch {} return this.webSocketClose(ws);}
  async alarm() {
    return this.serial(async()=>{
      const r=this.room, now=Date.now();
      if (r?.phase==="countdown") {
        if (now<r.round.revealAt) {await this.ctx.storage.setAlarm(r.round.revealAt);return;}
        r.round.startAt=now;r.phase="running";
        await this.save();await this.ctx.storage.setAlarm(now+ROUND_LIMIT);this.broadcast();return;
      }
      if (r?.phase==="running") {
        r.phase="finished";await this.save();await this.ctx.storage.setAlarm(now+DAY);this.broadcast();return;
      }
      // Idle lobby/finished room expiry; no ongoing compute or unbounded retained room state.
      for (const ws of this.ctx.getWebSockets()) {try {ws.close(4003,"Room expired");} catch {}}
      await this.ctx.storage.deleteAll();this.room=null;
    });
  }
}
