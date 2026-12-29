// Executed in a bounded child process by stage-solver.mjs.
const fs=require("node:fs");
const path=require("node:path");
const assert=require("node:assert/strict");
const {fixtures,checkResponse}=require("./solver-fixtures.cjs");
(async()=>{
 const dir=process.argv[2],factory=require(path.join(dir,"solver.cjs"));
 const module=await factory({wasmBinary:fs.readFileSync(path.join(dir,"solver.wasm")),locateFile:name=>path.join(dir,name)});
 for(const fixture of fixtures){
  const response=module.ccall("solve_web","string",["string","string","number"],[fixture.clues.join(" "),fixture.givens.join(" "),2]);
  checkResponse(response,fixture);
 }
})().catch(error=>{console.error(error);process.exitCode=1;});
