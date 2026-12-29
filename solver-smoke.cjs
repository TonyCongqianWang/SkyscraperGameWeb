// Executed in a bounded, permission-restricted child process by stage-solver.mjs.
const fs=require("node:fs");
const path=require("node:path");
const assert=require("node:assert/strict");
const {fixtures,checkResponse}=require("./solver-fixtures.cjs");
const confirmSuccess=process.stdout.write.bind(process.stdout);
(async()=>{
 // Never execute the candidate if the runtime lacks enforced restrictions.
 assert.ok(process.permission,"Node permission model must be enabled");
 assert.equal(process.permission.has("fs.write"),false);
 assert.equal(process.permission.has("child"),false);
 assert.equal(process.permission.has("net"),false);
 assert.equal(process.permission.has("worker"),false);
 assert.equal(Object.keys(process.env).length,0,"validation environment must be empty");
 // Verify actual enforcement before evaluating downloaded JavaScript.
 assert.throws(()=>require("node:net").createConnection({host:"127.0.0.1",port:9}),{code:"ERR_ACCESS_DENIED"});
 const dir=process.argv[2],factory=require(path.join(dir,"solver.cjs"));
 const module=await factory({wasmBinary:fs.readFileSync(path.join(dir,"solver.wasm")),locateFile:name=>path.join(dir,name)});
 for(const fixture of fixtures){
  const response=module.ccall("solve_web","string",["string","string","number"],[fixture.clues.join(" "),fixture.givens.join(" "),2]);
  checkResponse(response,fixture);
 }
 confirmSuccess("SKYSCRAPER_SOLVER_VALIDATION_OK\n");
})().catch(error=>{console.error(error);process.exitCode=1;});
