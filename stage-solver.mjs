// Keep the loader and WASM as one atomic cache record, outside the build output.
import {mkdir, readFile, writeFile, rename, copyFile} from "node:fs/promises";
import {resolve, dirname, join} from "node:path";
import {fileURLToPath} from "node:url";
import {randomUUID} from "node:crypto";

const project = fileURLToPath(new URL(".", import.meta.url));
export const upstream = "https://tonycongqianwang.github.io/SkyscraperSolver/assets/solver/";
const previousDeployments = [
 "https://tonycongqianwang.github.io/SkyscraperGameWeb/solver/",
 "https://skyscrapergameweb.tonycwang.workers.dev/solver/"
];
const names = ["solver.js","solver.wasm"];
function validate(pair) {
 if (!pair[0].toString("utf8").includes("createSkyscraperSolver") ||
     pair[1].length < 8 || !pair[1].subarray(0,8).equals(Buffer.from([0,97,115,109,1,0,0,0])))
  throw Error("Invalid solver asset pair");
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
 fetcher=fetch, fallbacks=previousDeployments, skip=process.env.SKIP_SOLVER_CACHE==="1"
}={}) {
 await mkdir(output,{recursive:true});
 if(resolve(output)!==resolve(project))await copyFile(join(project,"puzzle-solver-worker.js"),join(output,"puzzle-solver-worker.js"));
 if(skip)return "skipped";
 let pair,source;
 try {pair=await download(upstream,fetcher);source="upstream";}
 catch(error){console.warn("Could not refresh solver:",error.message);}
 if(!pair){
  try{
   const saved=JSON.parse(await readFile(cacheFile,"utf8"));
   pair=validate(names.map(name=>Buffer.from(saved[name],"base64")));source="build cache";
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
