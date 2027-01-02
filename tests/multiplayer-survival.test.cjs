const test = require("node:test");
const assert = require("node:assert/strict");

const puzzle = {size:4, difficulty:"easy_1", givens:"0234234134124123",
  solution:"1234234134124123", clues:"4321122243211222"};

async function setup() {
  const {startSurvival, defaults, settle, playHeight} = await import("../cloudflare/survival.mjs");
  const participants = ["a","b","c"];
  const room = {
    settings:{...defaults, mode:"survival"}, phase:"running",
    players:participants.map(id=>({id,name:id})),
    round:{id:"run", startAt:0, participants, puzzles:[puzzle], results:[], progress:{}}
  };
  startSurvival(room, 0);
  const {progress} = room.round;
  const enter = (id, value, now, revision=progress[id].revision) =>
    playHeight(room, id, {roundId:"run", index:0, value, revision}, now, async()=>puzzle);
  return {room, enter, progress, settle};
}

test("Survival debits only overtime and changes the grace period for each puzzle behind", async()=>{
  const {room, enter, progress} = await setup();
  assert.equal(room.deadline,305000);
  await enter("a",1,6000);
  assert.equal(progress.a.bankMs,299000);
  assert.equal(progress.b.moveMs,2500);
  assert.equal(progress.b.bankMs,299000);
  assert.equal(room.deadline,305000);
  await enter("a",1,7000);
  assert.equal(progress.c.moveMs,1250);
  await enter("b",1,8000);
  assert.equal(progress.b.moveMs,2500);
  assert.equal(progress.b.bankMs,297000);
  await enter("b",1,9000);
  assert.equal(progress.b.moveMs,5000);
  assert.equal(progress.b.bankMs,297000);
});

test("Survival charges mistakes exactly once and only exposes other boards after elimination", async()=>{
  const {room, enter, progress, settle} = await setup();
  const {roomView} = await import("../cloudflare/validation.mjs");
  const view = id => roomView(room,id,new Set(),10000).round;
  assert.equal(view("a").targets,undefined);
  await enter("a",2,7000);
  assert.equal(progress.a.bankMs,238000);
  assert.equal(progress.a.index,1);
  assert.equal(await enter("a",2,7001,0),false);
  assert.equal(await enter("a",0,7002),false);
  assert.equal(progress.a.mistakes,1);
  for(let i=1;i<=4;i++){
    settle(room,room.deadline);
    assert.ok(await enter("a",3,7000+i*600));
  }
  assert.equal(await enter("a",1,10000),false);
  assert.deepEqual(view("a").targets.map(x=>x.playerId),["b","c"]);
  assert.ok(!JSON.stringify(view("a")).includes("solution"));
  assert.equal(view("c").targets,undefined);
});

test("idle clocks eliminate at their actual deadlines even if the alarm runs late",async()=>{
  const {room,enter,settle} = await setup();
  await enter("a",1,2000);
  await enter("b",2,3000);
  settle(room,room.deadline); // Reveal the replacement before testing idle expiry.
  settle(room,250000);
  assert.equal(room.phase,"running");
  assert.equal(room.deadline,302500);
  settle(room,303000);
  assert.equal(room.phase,"finished");
  const {roomView} = await import("../cloudflare/validation.mjs");
  const {ranking} = roomView(room,"b",new Set(),303000).round;
  assert.deepEqual(ranking.map(p=>p.playerId),["a","c","b"]);
  assert.equal(ranking[1].outAt,302500);
});

test("late alarms replay leader changes and stop at the decisive deadline",async()=>{
  const {room,progress,settle} = await setup();
  // The leader expires at 6000. The others regain 5s per move then,
  // so deadlines 6500 and 7500 move to 8500 and 10000. B already spent 500ms.
  Object.assign(progress.a,{solved:1,bankMs:1000});
  Object.assign(progress.b,{moveAt:3000,moveMs:2500,bankMs:1000});
  Object.assign(progress.c,{moveAt:4000,moveMs:2500,bankMs:1000});
  const delayed=structuredClone(room);
  settle(room,6000);
  settle(delayed,8000);
  assert.deepEqual(delayed,room);
  assert.equal(room.deadline,8500);
  assert.equal(progress.b.bankMs,500);
  settle(room,8500);
  settle(delayed,50000);
  assert.deepEqual(delayed,room);
  assert.equal(room.round.endedAt,8500);
  assert.equal(progress.b.outAt,8500);
  assert.equal(progress.c.outAt,undefined);
  assert.equal(room.phase,"finished");
});

test("players expiring together share a rank regardless of participant order",async()=>{
  const {room,progress,settle} = await setup();
  const {roomView}=await import("../cloudflare/validation.mjs");
  progress.b.bankMs=progress.c.bankMs=1000;
  for(const order of [["a","b","c"],["c","a","b"]]){
    const copy=structuredClone(room);
    copy.round.participants=order;
    settle(copy,400000);
    const {ranking,endedAt}=roomView(copy,"a",new Set(),400000).round;
    assert.equal(endedAt,6000);
    assert.deepEqual(ranking.map(p=>[p.rank,p.outAt]),[[1,undefined],[2,6000],[2,6000]]);
    assert.equal(ranking[0].playerId,"a");
  }
  progress.a.bankMs=1000;
  settle(room,6000);
  assert.deepEqual(roomView(room,"a",new Set(),6000).round.ranking.map(p=>p.rank),[1,1,1]);
});

for (const value of [1,2]) test("failed D1 draw is atomic on "+(value===1?"solve":"mistake"),async()=>{
  const {room,progress,enter}=await setup();
  const {playHeight}=await import("../cloudflare/survival.mjs");
  const original=structuredClone(room);
  const move={roundId:"run",revision:0,index:0,value};
  await assert.rejects(playHeight(room,"a",move,7000,async()=>{throw Error("D1 unavailable")}),/D1 unavailable/);
  assert.deepEqual(room,original);
  assert.equal(await enter("a",value,8000,0),true);
  assert.equal(await enter("a",value,8001,0),false);
  assert.equal(progress.a.bankMs,value===1?297000:237000);
  assert.equal(progress.a.revision,1);
  assert.equal(progress.a.index,1);
  assert.equal(progress.a.solved,value===1?1:0);
  assert.equal(progress.a.mistakes,value===1?0:1);
});

test("mistake transition excludes the draw and feedback, even below 500ms per move",async()=>{
  const {room,progress,settle,enter}=await setup();
  const {playHeight,transitionMs}=await import("../cloudflare/survival.mjs");
  const {roomView}=await import("../cloudflare/validation.mjs");
  progress.b.solved=4;
  settle(room,0);
  assert.equal(progress.a.moveMs,312.5);
  const next={...puzzle,givens:"0034234134124123"};
  const move={roundId:"run",revision:0,index:0,value:2};
  const ready=1200;
  assert.ok(await playHeight(room,"a",move,1000,async()=>next,()=>ready));
  const until=ready+transitionMs;
  assert.ok(transitionMs>500);
  assert.equal(progress.a.moveAt,until);
  assert.equal(room.deadline,until);
  const bank=300000-(1000-312.5)-60000;
  assert.equal(progress.a.bankMs,bank);
  assert.equal(await enter("a",1,until-1),false);
  assert.equal(await enter("a",2,until-1,0),false);
  const view=roomView(room,"a",new Set(),until-1).round;
  assert.equal(view.transitionUntil,until);
  assert.deepEqual(view.puzzle.givens,Array.from(puzzle.givens,Number));
  assert.equal(view.puzzle.solution,undefined);
  // A leader solve during the pause halves the next allowance. Another
  // player's bank still pays for time beyond their own allowance.
  await enter("b",1,1300);
  assert.equal(progress.a.moveMs,156.25);
  assert.equal(progress.a.moveAt,until);
  await enter("c",1,1400);
  assert.equal(progress.c.bankMs,300000-(1300-312.5)-100);
  settle(room,until);
  assert.equal(progress.a.bankMs,bank);
  assert.equal(progress.a.mistakes,1);
  assert.equal(roomView(room,"a",new Set(),until).round.transitionUntil,undefined);
  assert.ok(await enter("a",1,until+156));
  assert.equal(progress.a.bankMs,bank);
});

test("a late server reveal gives the full short allowance once and leaves other clocks alone",async()=>{
  const {room,progress,enter,settle}=await setup();
  const {roomView}=await import("../cloudflare/validation.mjs");
  const view=now=>roomView(room,"a",new Set(),now).round;
  progress.c.solved=4;
  settle(room,0);
  await enter("a",2,5000);
  const until=progress.a.moveAt, late=until+1000, bank=progress.a.bankMs;
  const other=structuredClone(progress.c);
  assert.equal(view(late).transitionUntil,until); // A read alone cannot reveal.
  assert.equal(view(late).puzzleIndex,0);
  assert.equal(await enter("a",1,late),false);
  settle(room,late);
  assert.equal(progress.a.moveAt,late);
  assert.equal(progress.a.startedAt,late);
  assert.equal(progress.a.moveMs,312.5);
  assert.equal(progress.a.bankMs,bank);
  assert.equal(progress.a.mistakes,1);
  assert.deepEqual(progress.c,other);
  assert.equal(view(late).puzzleIndex,1);
  assert.equal(view(late).transitionUntil,undefined);
  settle(room,late+200);
  assert.equal(progress.a.moveAt,late);
  assert.ok(await enter("a",1,late+313));
  assert.equal(progress.a.bankMs,bank-0.5);
});

for (const expiry of [5100,5550,5650]) test("decisive expiry at "+expiry+" vs reveal at 5550",async()=>{
  const {room,progress,settle}=await setup();
  const {playHeight}=await import("../cloudflare/survival.mjs");
  const {roomView}=await import("../cloudflare/validation.mjs");
  progress.c.outAt=4900;
  progress.b.bankMs=expiry-5000;
  const replacement={...puzzle,givens:"0034234134124123"};
  await playHeight(room,"a",{roundId:"run",index:0,value:2,revision:0},5000,async()=>replacement);
  const delayed=structuredClone(room);
  while(room.phase==="running")settle(room,room.deadline);
  settle(delayed,6000);
  for(const copy of [room,delayed]){
    assert.equal(copy.phase,"finished");
    assert.equal(copy.round.endedAt,expiry);
    const view=roomView(copy,"a",new Set(),9000).round;
    assert.equal(view.puzzleIndex,expiry>5550?1:0);
    assert.deepEqual(view.puzzle.givens,Array.from(expiry>5550?replacement.givens:puzzle.givens,Number));
    assert.deepEqual(view.myBoard,view.puzzle.givens);
    assert.equal(view.transitionUntil,undefined);
    assert.equal(view.puzzle.solution,undefined);
    assert.deepEqual(view.ranking.map(r=>[r.playerId,r.rank,r.completed,r.mistakes,r.outAt]),
      [["a",1,0,1,undefined],["b",2,0,0,expiry],["c",3,0,0,4900]]);
    settle(copy,10000);
  }
  assert.deepEqual(roomView(delayed,"a",new Set(),10000),roomView(room,"a",new Set(),10000));
});

test("non-decisive tied expiry changes the allowance before revealing the board",async()=>{
  const {room,progress,settle,enter}=await setup();
  progress.b.solved=1;
  progress.b.bankMs=550;
  settle(room,0);
  await enter("a",2,5000);
  assert.equal(progress.a.moveMs,2500);
  const bank=progress.a.bankMs;
  settle(room,5550);
  assert.equal(progress.b.outAt,5550);
  assert.equal(progress.a.transition,undefined);
  assert.equal(progress.a.bankMs,bank);
  assert.equal(progress.a.moveMs,5000);
  assert.equal(room.phase,"running");
});
