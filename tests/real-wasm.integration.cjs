// Real upstream WASM test, intentionally separate from network-free regressions.
const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const path=require("node:path");
const http=require("node:http");
const {chromium,devices}=require("playwright-core");
const {fixtures,checkResponse}=require("../solver-fixtures.cjs");
const roots=["public-singleplayer","cloudflare/dist"];
for(const root of roots)test("real staged WASM with upstream blocked: "+root,async t=>{
 const directory=path.resolve(__dirname,"..",root);
 const server=http.createServer(async(req,res)=>{
  try{
   const url=new URL(req.url,"http://localhost"),file=path.resolve(directory,"."+ (url.pathname==="/" ? "/index.html":url.pathname));
   if(!file.startsWith(directory+path.sep))throw Error("bad path");
   const body=await fs.readFile(file);
   res.writeHead(200,{"Content-Type":{".html":"text/html",".js":"application/javascript",".wasm":"application/wasm"}[path.extname(file)]||"application/octet-stream"});
   res.end(body);
  }catch{res.writeHead(404);res.end();}
 });
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));t.after(()=>server.close());
 const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",args:["--no-sandbox"]});t.after(()=>browser.close());
 const context=await browser.newContext(root==="cloudflare/dist"?devices["iPhone 13"]:{viewport:{width:1440,height:900}});
 await context.route("https://**",route=>route.abort());
 const page=await context.newPage();
 await page.goto("http://127.0.0.1:"+server.address().port+"/");
 await page.locator("#board .cell").first().waitFor();
 // Actual worker, actual Emscripten loader and actual WASM. Verify response
 // independently before testing the game's interpretation of the same fixtures.
 for(const fixture of fixtures){
  const response=await page.evaluate(fixture=>new Promise((resolve,reject)=>{
   const worker=new Worker("./puzzle-solver-worker.js");
   const timer=setTimeout(()=>{worker.terminate();reject(Error("worker timed out"));},15000);
   worker.onmessage=({data})=>{clearTimeout(timer);worker.terminate();data.error?reject(Error(data.error)):resolve(data.response);};
   worker.onerror=event=>{clearTimeout(timer);worker.terminate();reject(Error(event.message));};
   worker.postMessage({clues:fixture.clues.join(" "),grid:fixture.givens.join(" "),limit:2});
  }),fixture);
  checkResponse(response,fixture);
  const input='"'+fixture.clues.join(" ")+'" "'+fixture.givens.join(" ")+'"';
  await page.locator("#puzzle").fill(input);await page.locator("#load").click();
  const expected=["none","unique","multiple"][fixture.count];
  await page.waitForFunction(expected=>validationState===expected,expected,{timeout:35000});
  assert.equal(await page.locator("#show-solution").isEnabled(),fixture.count===1);
  if(fixture.count===1){
   const before=await page.evaluate(()=>JSON.stringify(grid));
   await page.locator("#show-solution").click();
   assert.equal(await page.evaluate(()=>grid.flat().join("")),fixture.solution);
   await page.locator("#show-solution").click();
   assert.equal(await page.evaluate(()=>JSON.stringify(grid)),before);
  }
 }
});
