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
  const {room, enter, progress} = await setup();
  const {roomView} = await import("../cloudflare/validation.mjs");
  const view = id => roomView(room,id,new Set(),10000).round;
  assert.equal(view("a").targets,undefined);
  await enter("a",2,7000);
  assert.equal(progress.a.bankMs,238000);
  assert.equal(progress.a.index,1);
  assert.equal(await enter("a",2,7001,0),false);
  assert.equal(await enter("a",0,7002),false);
  assert.equal(progress.a.mistakes,1);
  for(let i=1;i<=4;i++)await enter("a",3,7000+i);
  assert.equal(await enter("a",1,8000),false);
  assert.deepEqual(view("a").targets.map(x=>x.playerId),["b","c"]);
  assert.ok(!JSON.stringify(view("a")).includes("solution"));
  assert.equal(view("c").targets,undefined);
});

test("idle clocks eliminate at their actual deadlines even if the alarm runs late",async()=>{
  const {room,enter,settle} = await setup();
  await enter("a",1,2000);
  await enter("b",2,3000);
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
