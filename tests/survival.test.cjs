const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const vm=require("node:vm");
const html=fs.readFileSync(require("node:path").join(__dirname,"../index.html"),"utf8");
const source=html.slice(html.indexOf("const MOVE_MS="),html.indexOf("function showSurvivalClock"));
const SurvivalRun=vm.runInNewContext(source+"\nSurvivalRun");

test("only populated sizes in the inclusive difficulty range are eligible",()=>{
 const run=new SurvivalRun("easy_1",5,8);
 assert.deepEqual([...run.matchingSizes({
  4:{easy_1:10},5:{easy_1:2},6:{easy_2:1},7:{easy_1:0},8:{easy_1:3},9:{easy_1:5}
 })],[5,8]);
});

test("five seconds per entry, carry bank through solves and exclude load time",()=>{
 const run=new SurvivalRun();
 run.begin(2,0);
 run.advance(1000,true);
 assert.equal(run.bank,60000);
 assert.equal(run.remaining(6000).bank,60000);
 assert.equal(run.advance(9000,true),"Puzzle solved");
 assert.equal(run.solved,1);
 assert.equal(run.tiebreak,0);
 assert.equal(run.remaining(90000).bank,57000);
 run.begin(2,90000);
 assert.equal(run.remaining(151999).bank,1);
 assert.equal(run.advance(152000,true),"Time expired");
 assert.equal(run.bank,60000);
 assert.equal(run.lives,2);
 assert.equal(run.tiebreak,0);
 run.advance(152001,false);
 assert.equal(run.lives,2);
});

test("three losses accumulate fractions independently of completed puzzles",()=>{
 const run=new SurvivalRun();
 for(const empty of [2,4,6]){
  run.begin(empty,0);
  for(let i=1;i<=empty/2;i++)run.advance(i*6000,true);
  if(empty===4)assert.equal(run.advance(80000),"Time expired");
  else assert.equal(run.advance(20000,false),"Wrong height");
  assert.equal(run.bank,60000);
 }
 assert.equal(run.tiebreak,1.5);
 assert.equal(run.solved,0);
 assert.equal(run.lives,0);
 assert.equal(run.playing,false);
});
