// TEST ONLY: deterministic minimal WASM + loader for build/cache tests.
// This is not the SkyscraperSolver; real integration is a separate CI job.
const wasm=Buffer.from([0,97,115,109,1,0,0,0]);
const loader=Buffer.from(`async function createSkyscraperSolver(options){
 await WebAssembly.instantiate(options.wasmBinary||await (await fetch(options.locateFile("solver.wasm"))).arrayBuffer());
 return {ccall(name,ret,types,args){
  if(name!=="solve_web"||args[2]!==2)throw Error("unexpected call");
  const clues=args[0].replaceAll(" ","");
  if(clues==="4321122243211222")return "1|1|4|1234234134124123";
  if(clues==="4000400000000000")return "0|1|4|";
  return "2|2|4|1234234134124123";
 }};
}
if(typeof module!=="undefined")module.exports=createSkyscraperSolver;`);
async function fetcher(url){
 if(url.pathname.endsWith("versions.json"))return new Response("",{status:404});
 return new Response(url.pathname.endsWith(".js")?loader:wasm);
}
module.exports={wasm,loader,fetcher};
