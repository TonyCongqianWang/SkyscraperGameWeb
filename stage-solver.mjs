// Keep the loader and WASM as one atomic cache record, outside the build output.
import {mkdir, readFile, writeFile, rename, copyFile, mkdtemp, rm} from "node:fs/promises";
import {resolve, dirname, join} from "node:path";
import {fileURLToPath} from "node:url";
import {randomUUID} from "node:crypto";
import {tmpdir} from "node:os";
import {execFile} from "node:child_process";
import {promisify} from "node:util";

const project = fileURLToPath(new URL(".", import.meta.url));
export const upstream = "https://tonycongqianwang.github.io/SkyscraperSolver/assets/solver/";
const previousDeployments = [
 "https://tonycongqianwang.github.io/SkyscraperGameWeb/solver/",
 "https://skyscrapergameweb.tonycwang.workers.dev/solver/"
];
const names = ["solver.js","solver.wasm"];
async function validate(pair) {
 if (!pair[0].toString("utf8").includes("createSkyscraperSolver") ||
     pair[1].length < 8 || !pair[1].subarray(0,8).equals(Buffer.from([0,97,115,109,1,0,0,0])))
  throw Error("Invalid solver asset pair");
 // Run the exact candidate bytes with enforced Node permissions. This is
 // defense in depth, not an OS sandbox for deliberately malicious code.
 // Fail closed on older Node versions (no unrestricted retry).
 if(Number(process.versions.node.split(".")[0])<26)throw Error("Solver validation requires Node.js 26+ with network permission enforcement.");
 const dir=await mkdtemp(join(tmpdir(),"skyscraper-solver-"));
 try{
  await Promise.all([
   writeFile(join(dir,"solver.cjs"),pair[0]),writeFile(join(dir,"solver.wasm"),pair[1]),
   copyFile(join(project,"solver-smoke.cjs"),join(dir,"solver-smoke.cjs")),
   copyFile(join(project,"solver-fixtures.cjs"),join(dir,"solver-fixtures.cjs")),
   copyFile(join(project,"solver-network-permission.cjs"),join(dir,"solver-network-permission.cjs"))
  ]);
  const {stdout}=await promisify(execFile)(process.execPath,[
   "--permission","--allow-fs-read="+dir,join(dir,"solver-smoke.cjs"),dir
  ],{cwd:dir,env:{},timeout:15000,killSignal:"SIGKILL",maxBuffer:1024*1024});
  if(!stdout.split(/\r?\n/).includes("SKYSCRAPER_SOLVER_VALIDATION_OK"))
   throw Error("Solver validation exited without explicit success confirmation.");
 }finally{await rm(dir,{recursive:true,force:true});}
 return pair;
}
async function download(root, fetcher) {
 const pair = await Promise.all(names.map(async name => {
  const response = await fetcher(new URL(name,root), {signal:AbortSignal.timeout(8000)});
  if(!response.ok)throw Error(name+": HTTP "+response.status);
  return Buffer.from(await response.arrayBuffer());
 }));
 return validate(pair);
}
export async function stageSolver(output, {
 cacheFile=resolve(project,".cache/skyscraper-solver.json"),
 fetcher=fetch, fallbacks=previousDeployments
}={}) {
 await mkdir(output,{recursive:true});
 if(resolve(output)!==resolve(project))await copyFile(join(project,"puzzle-solver-worker.js"),join(output,"puzzle-solver-worker.js"));
 let pair,source;
 try {
  // The documented default version directory keeps the loader and binary on
  // the same release; older deployments also expose the stable root aliases.
  let root=upstream;
  try{
   const response=await fetcher(new URL("versions.json",upstream),{signal:AbortSignal.timeout(8000)});
   if(response.ok){
    const manifest=await response.json(),version=manifest.versions.find(v=>v.id===manifest.default);
    if(["solver.js","release/solver.js","prerelease/solver.js"].includes(version?.path))root=new URL(".",new URL(version.path,upstream)).href;
   }
  }catch(error){console.warn("Solver version manifest unavailable; using stable asset URLs.");}
  pair=await download(root,fetcher);source="upstream";
 }
 catch(error){console.warn("Could not refresh solver:",error.message);}
 if(!pair){
  try{
   const saved=JSON.parse(await readFile(cacheFile,"utf8"));
   pair=await validate(names.map(name=>Buffer.from(saved[name],"base64")));source="build cache";
  }catch(error){console.warn("No usable local solver cache:",error.message);}
 }
 if(!pair){
  for(const root of fallbacks){
   try {pair=await download(root,fetcher);source=root;break;}
   catch(error){console.warn("Previous deployment unavailable:",error.message);}
  }
 }
 if(!pair)throw Error("No solver assets available. Refusing to deploy without an offline fallback; the previous deployment remains intact.");
 // Never replace a good cache with an incomplete download.
 await mkdir(dirname(cacheFile),{recursive:true});
 const temporary=cacheFile+"."+randomUUID()+".tmp";
 await writeFile(temporary,JSON.stringify(Object.fromEntries(names.map((name,i)=>[name,pair[i].toString("base64")]))));
 await rename(temporary,cacheFile);
 const target=join(output,"solver");
 await mkdir(target,{recursive:true});
 await Promise.all(names.map((name,i)=>writeFile(join(target,name),pair[i])));
 console.log("Staged WASM solver from "+source);
 return source;
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 if(!process.argv[2])throw Error("Usage: node stage-solver.mjs OUTPUT_DIRECTORY");
 await stageSolver(resolve(process.argv[2]));
}
