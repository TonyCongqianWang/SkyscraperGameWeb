// Exercise the real persistent cache with an unreachable upstream, a clean
// output directory, and no deployment fallbacks; compare the exact bytes.
import {stageSolver} from "../stage-solver.mjs";
import {mkdtemp,readFile,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import assert from "node:assert/strict";
const output=await mkdtemp(join(tmpdir(),"real-solver-recovery-"));
try{
 assert.equal(await stageSolver(output,{fetcher:async()=>{throw Error("simulated upstream outage");},fallbacks:[]}),"build cache");
 for(const name of ["solver.js","solver.wasm"])assert.deepEqual(await readFile(join(output,"solver",name)),await readFile(join("public-singleplayer","solver",name)));
}finally{await rm(output,{recursive:true,force:true});}
