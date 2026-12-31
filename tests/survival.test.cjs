const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const vm=require("node:vm");
const html=fs.readFileSync(require("node:path").join(__dirname,"../index.html"),"utf8");
const source=html.slice(html.indexOf("class SurvivalRun"),html.indexOf("function showSurvivalClock"));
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

const SurvivalSampler=vm.runInNewContext(source+"\nSurvivalSampler");
for(const count of [1,2,99,100,101,237,10003]){
 test("batch boundaries, exhaustion and resampling for "+count+" records",()=>{
  let draws=0,seed=13;
  const sampler=new SurvivalSampler(new SurvivalRun("easy_1",4,9),{4:{easy_1:count}},()=>{
   draws++;
   seed=(Math.imul(seed,1664525)+1013904223)>>>0;
   return seed/2**32;
  });
  assert.equal(draws,0);
  let previous;
  for(let cycle=0;cycle<3;cycle++){
   const seen=new Set();
   for(let i=0;i<count;i++){
    const {index}=sampler.peek();
    assert.equal(sampler.peek().index,index);
    assert.equal(draws,cycle*count+Math.min(count,100*(1+Math.floor(i/100))));
    assert.ok(index>=0&&index<count);
    if(count>1)assert.notEqual(index,previous);
    seen.add(index);
    previous=index;
    sampler.consume();
   }
   assert.equal(seen.size,count);
   assert.equal(sampler.swaps.size,0);
  }
 });
}
test("every eligible record has one ticket including across unequal size shards",()=>{
 const run=new SurvivalRun("hard_2",5,8);
 const sizes={4:{hard_2:50},5:{hard_2:1},6:{easy_1:100},7:{hard_2:0},8:{hard_2:3},9:{hard_2:4}};
 for(let i=0;i<4;i++){
  const sampler=new SurvivalSampler(run,sizes,()=>(i+0.5)/4);
  assert.equal(sampler.total,4);
  assert.deepEqual({...sampler.peek()},i?{size:8,index:i-1}:{size:5,index:0});
 }
 assert.throws(()=>new SurvivalSampler(run,{}).peek(),/No matching/);
 const large=new SurvivalSampler(run,{5:{hard_2:10**8}});
 large.peek();
 assert.equal(large.queue.length,100);
 assert.ok(large.swaps.size<=100);
});

test("custom move and reserve durations survive solves and reset on a loss",()=>{
 const run=new SurvivalRun("easy_1",4,9,{lives:2,moveSeconds:3,bankSeconds:8});
 run.begin(1,0);
 assert.equal(run.advance(5000,true),"Puzzle solved");
 assert.equal(run.bank,6000);
 run.begin(3,10000);
 assert.equal(run.remaining(18999).bank,1);
 assert.equal(run.advance(19000),"Time expired");
 assert.equal(run.lives,1);
 assert.equal(run.bank,8000);
});

test("either timer can be zero without losing a life at the start",()=>{
 for(const moveSeconds of [0,5]){
  const run=new SurvivalRun("easy_1",4,9,{lives:1,moveSeconds,bankSeconds:5-moveSeconds});
  run.begin(2,0);
  assert.equal(run.advance(2000,true),undefined);
  const deadline=moveSeconds?7000:5000;
  assert.equal(run.advance(deadline-1),undefined);
  assert.equal(run.advance(deadline),"Time expired");
  assert.equal(run.lives,0);
 }
});
