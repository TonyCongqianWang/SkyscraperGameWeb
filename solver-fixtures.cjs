const assert=require("node:assert/strict");
const solution="1234234134124123";
const digits=s=>[...s].map(Number);
const zero=()=>Array(16).fill(0);
const clues=digits("4321122243211222");
// All 576 order-4 Latin squares can be enumerated independently. The
// full visibility clue set below matches exactly the cyclic Latin square.
// With zero clues and one given there are 144 solutions; opposing 4s in
// one column are impossible.
const fixtures=[
 {name:"unique",clues,givens:zero(),count:1,solution},
 {name:"with givens",clues,givens:digits("1000004000000003"),count:1,solution},
 {name:"multiple",clues:zero(),givens:digits("1000000000000000"),count:2},
 {name:"none",clues:digits("4000400000000000"),givens:zero(),count:0}
];
const visible=xs=>{let max=0,count=0;for(const x of xs)if(x>max){max=x;count++;}return count;};
function visibility(grid){
 const rows=Array.from({length:4},(_,r)=>grid.slice(r*4,r*4+4));
 const cols=Array.from({length:4},(_,c)=>rows.map(row=>row[c]));
 return [...cols,...cols.map(c=>c.slice().reverse()),...rows,...rows.map(r=>r.slice().reverse())].map(visible);
}
function checkResponse(response,fixture){
 assert.equal(typeof response,"string");
 const fields=response.split("|");
 assert.ok(fields.length===4||fields.length===6,"documented response: "+response);
 const [count,nodes,size,grid,...metrics]=fields;
 assert.equal(count,String(fixture.count));assert.equal(size,"4");
 assert.match(nodes,/^\d+$/);for(const metric of metrics)assert.match(metric,/^\d+$/);
 if(!fixture.count){assert.equal(grid,"");return;}
 assert.match(grid,/^[1-4]{16}$/);
 const values=digits(grid);
 for(let i=0;i<4;i++){
  assert.equal(new Set(values.slice(4*i,4*i+4)).size,4);
  assert.equal(new Set(Array.from({length:4},(_,r)=>values[4*r+i])).size,4);
 }
 fixture.givens.forEach((v,i)=>{if(v)assert.equal(values[i],v);});
 visibility(values).forEach((v,i)=>{if(fixture.clues[i])assert.equal(v,fixture.clues[i]);});
 if(fixture.solution)assert.equal(grid,fixture.solution);
}
module.exports={fixtures,checkResponse,visibility,solution};
