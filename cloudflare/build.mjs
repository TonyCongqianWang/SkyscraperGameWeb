import {readFile, mkdir, writeFile, rm} from "node:fs/promises";

const dir = new URL("./", import.meta.url);
const dist = new URL("dist/", dir);
const read = path => readFile(new URL(path, dir), "utf8");
const [original, css, lobby, client] = await Promise.all([
  read("../index.html"), read("multiplayer.css"), read("lobby.html"), read("multiplayer.js")
]);

function replaceOnce(html, marker, replacement) {
  const count = typeof marker === "string" ? html.split(marker).length - 1 : [...html.matchAll(marker)].length;
  if (count !== 1) throw Error("Expected one game integration hook for " + marker);
  return html.replace(marker, replacement);
}

let multiplayer = original;
const patch = (marker, replacement) => {
  multiplayer = replaceOnce(multiplayer, marker, replacement);
};
const body = '<body><div class="wrap">';
patch(body, body + '<nav class="mp-nav" aria-label="Game modes"><strong>Skyscrapers</strong><a href="./">Singleplayer</a></nav>');
patch("</style>", () => css + "\n</style>");
patch('<button id="stats-toggle"', '<div class="mp-hint-actions"><button id="mp-reveal" type="button" disabled>Reveal (0)</button><button id="mp-check" type="button" disabled>Check (0)</button></div><button id="stats-toggle"');
patch('e.setAttribute("aria-label","Row "+(r+1)+" column "+(c+1)+" value "+(grid[r][c]||"empty")+noteText);',
  'const wrong=mpIsWrong(i);if(wrong)e.classList.add("mp-wrong");e.setAttribute("aria-label","Row "+(r+1)+" column "+(c+1)+" value "+(grid[r][c]||"empty")+noteText+(wrong?" incorrect assignment":""));');
patch('if(invalid&&move&&move.type!=="solution")', 'if(invalid&&move&&move.type!=="solution"&&move.type!=="reveal")');
patch('<main class="panel game-panel">', '<main class="panel game-panel" id="mp-game" hidden>');
patch('<aside class="panel controls">', '<aside class="panel controls" id="mp-original" hidden inert>');
patch("</aside></div><footer>", () => "</aside>" + lobby + "</div><footer>");

// Keep the multiplayer document on its own puzzle lifecycle. The generator and
// loading functions remain in the shared source, but are never entered here.
for (const name of ["showSolution", "startLocal", "start", "loadById", "load", "undoLoad"]) {
  patch(new RegExp("function " + name + "\\([^)]*\\)\\s*\\{", "g"), signature => signature + "return;");
}
patch(/function elapsedCentiseconds\(\)\s*\{[^}]*\}/g,
  "function elapsedCentiseconds(){return mpElapsed();}");
patch("if(solved)freezeStatistics();", "if(solved)mpSubmit();");
patch('<dt>Solution peeked</dt><dd id="stat-solution">No</dd><dt>Domain assist</dt><dd id="stat-domains">No</dd>',
  '<dt>Reveals used</dt><dd id="stat-reveals">0</dd><dt>Checks used</dt><dd id="stat-checks">0</dd>');
patch('$("stat-solution").textContent=stats.solutionPeeked?"Yes":"No";',
  '$("stat-reveals").textContent=mpHintUses("reveal");');
patch('$("stat-domains").textContent=stats.domainAssist?"Yes":"No";',
  '$("stat-checks").textContent=mpHintUses("check");');

// Full and Light use the shared singleplayer engine. Only unassisted
// multiplayer replaces its deductions with direct rule checks.
patch('function evaluateState(){', 'function evaluateState(){if(mpAssistMode==="off")return mpEvaluateUnassisted();');
patch('function diagnosticMessage(){', 'function diagnosticMessage(){if(mpAssistMode==="off")return mpUnassistedMessage();');
patch('if(grid[r][c])return setStatus("This cell is already filled. Only the most recent move can be removed using Undo.");',
  'if(!mpCellEditable(r,c))return setStatus(mpFilledMessage(r,c));');
patch('if(value&&(!Number.isInteger(value)||value<1||value>n||!isValid(r,c,value)))return setStatus("That number is already used in this row or column.");', `
  if(!Number.isInteger(value)||value<1||value>n)return;
  if(mpAssistMode!=="off"&&!isValid(r,c,value)){
    if(mpAssistMode==="light"){mpRejectHeight(value);return false;}
    return setStatus("That height is unavailable here.");
  }`);
patch('const e=document.createElement("button"),r=Math.floor(selected/n),c=selected%n;',
  'const e=document.createElement("button");');
patch('e.disabled=selected<0||!!grid[r]?.[c]||((autoDomains||!pencilMode)&&!isValid(r,c,v));',
  'mpUpdateNumberButton(e,v);');
patch('e.onclick=()=>setCell(v);pad.append(e);', 'e.onclick=()=>mpEnterHeight(v);pad.append(e);');
patch('btn.disabled=(autoDomains||!pencilMode)&&!isValid(r,c,v);btn.onclick=()=>{closePicker();setCell(v)};',
  'mpUpdateNumberButton(btn,v);btn.onclick=()=>mpEnterHeight(v);');
patch('if(grid[r][c])return setStatus(initial[r][c]?"Given cells cannot be changed.":"Already filled. Only Undo can remove your last move.");',
  'if(!mpCellEditable(r,c))return setStatus(mpFilledMessage(r,c));');
patch('e.onclick=()=>{confirmLoad();selected=i;render();if(grid[r][c])setStatus(initial[r][c]?"Given cells cannot be changed.":"Already filled. Only Undo can remove your last move.");};',
  'e.onclick=()=>{if(mpCooldown)return;confirmLoad();selected=i;render();if(grid[r][c]&&!isInfeasible)setStatus(mpFilledMessage(r,c));};');
patch('if(!$("picker").hidden)closePicker();setCell(Number(e.key));','if(!e.repeat||mpAssistMode!=="light")mpEnterHeight(Number(e.key));');
const undoRequired = "if(isInfeasible)return mpUndoRequired();";
patch('if(isInfeasible)return setStatus("Contradiction: "+diagnosticMessage()+". Undo the last move to continue; its assignment will be marked invalid.");', undoRequired);
patch('"Invalid assignment undone and excluded from its cell\'s domain."', '(mpAssistMode==="off"?"Invalid move undone.":"Invalid move undone. That height is now ruled out for this cell.")');
patch('if(isInfeasible)return setStatus("This state is infeasible ("+diagnosticMessage()+"). Undo the last move to continue.");', '');
for (const name of ["setCell", "openPicker", "checkOne"]) {
  patch(new RegExp("function " + name + "\\([^)]*\\)\\s*\\{", "g"),
    signature => signature + "if(!mpCanPlay())return;" +
      "if(mpCooldown)return false;" + (name === "checkOne" ? "" : undoRequired));
}
for (const id of ["undo", "pencil", "domains"]) {
  patch('$("' + id + '").onclick=()=>{', signature =>
    signature + (id === "domains" ? "return;" : "if(!mpCanPlay()||mpCooldown)return;"));
}
patch('const locked=!$("statistics").hidden;',
  'const locked=!$("statistics").hidden||!mpCanPlay();');
patch('id==="show-solution"&&!solutionKnown', 'id==="show-solution"||id==="domains"');
patch('id==="pencil"&&autoDomains);', 'id==="pencil"&&mpPencilLocked())||(id==="undo"&&!!mpCooldown);');
patch('$("pencil").setAttribute("aria-pressed",String(pencilMode));',
  '$("pencil").hidden=autoDomains;$("pencil").setAttribute("aria-pressed",String(pencilMode));mpRenderHints();');
patch("updateAvailability();beginStartup();", () => client + "\nmpStartup();");

const landing = replaceOnce(original, body,
  body + '<nav style="padding:8px 0"><a href="./multiplayer.html">Play multiplayer →</a></nav>');
await rm(dist, {recursive: true, force: true});
await mkdir(dist, {recursive: true});
await Promise.all([
  writeFile(new URL("index.html", dist), landing),
  writeFile(new URL("multiplayer.html", dist), multiplayer)
]);
