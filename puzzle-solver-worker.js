// Both copies come from the same published SkyscraperSolver asset directory.
const online = "https://tonycongqianwang.github.io/SkyscraperSolver/assets/solver/";
const cached = new URL("./solver/", self.location.href).href;
self.onmessage = async ({data}) => {
 let lastError;
 for (const root of [cached, online]) {
  try {
   importScripts(new URL("solver.js", root).href);
   const module = await createSkyscraperSolver({locateFile: filename => new URL(filename, root).href});
   const response = module.ccall("solve_web", "string", ["string", "string", "number"], [data.clues, data.grid, data.limit]);
   self.postMessage({response});return;
  } catch (error) { lastError=error; }
 }
 self.postMessage({error:String(lastError)});
};
