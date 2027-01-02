import {copyFile, readFile, mkdir, writeFile, rm} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import {stageSolver} from "../stage-solver.mjs";

const dir = new URL("./", import.meta.url);
const dist = new URL("dist/", dir);
const read = path => readFile(new URL(path, dir), "utf8");
const [original, css, lobby, client, nicknames] = await Promise.all([
  read("../index.html"), read("multiplayer.css"), read("lobby.html"), read("multiplayer.js"),
  read("nicknames.json").then(JSON.parse)
]);

// Allow formatting between tokens, but keep quoted attribute/string values intact.
function flexibleHook(marker) {
  const tokens = marker.match(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[\w-]+|[^\s]/g);
  return new RegExp(tokens.map(token => token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("\\s*"), "g");
}

function replaceOnce(html, marker, replacement) {
  const pattern = typeof marker === "string" ? flexibleHook(marker) : marker;
  const count = [...html.matchAll(pattern)].length;
  if (count !== 1) throw Error("Expected one game integration hook for " + marker);
  return html.replace(pattern, replacement);
}

let multiplayer = original;
const patch = (marker, replacement) => {
  multiplayer = replaceOnce(multiplayer, marker, replacement);
};
const body = '<body><div class="wrap">';
patch(body, body + '<nav class="mp-nav" aria-label="Game modes"><strong>Skyscrapers</strong><a href="./">Play offline singleplayer</a></nav>');
patch("</style>", () => css + "\n</style>");
patch('</dl></section><section id="help-popup"', '</dl><button id="mp-next-puzzle" class="primary" type="button" hidden>Next puzzle</button><p id="mp-finish-place" hidden></p></section><section id="help-popup"');
// Group the first three controls and keep a fixed-size history slot for review/navigation.
patch("<div class=\"pad\" id=\"pad\"></div><div class=\"actions\"><div class=\"history-actions\"><button id=\"undo\" disabled>Undo (<strong>u</strong>)</button><button id=\"redo\" disabled>Redo (<strong>r</strong>)</button></div><button id=\"pencil\" aria-pressed=\"false\">Use pencil (<strong>t</strong>)</button><button id=\"show-solution\">Show solution</button><button id=\"stats-toggle\" aria-controls=\"statistics\" aria-expanded=\"false\">Statistics</button><button id=\"domains\" aria-haspopup=\"dialog\" aria-controls=\"assist-dialog\" aria-expanded=\"false\" disabled>Assist: Light</button></div>",
  "<div class=\"pad\" id=\"pad\"></div><div class=\"actions\"><div class=\"mp-main-actions\"><div class=\"mp-history-slot\"><div id=\"mp-history\" class=\"history-actions\"><button id=\"undo\" disabled>Undo (<strong>u</strong>)</button><button id=\"redo\" disabled>Redo (<strong>r</strong>)</button></div><div id=\"mp-browse\" class=\"history-actions\" hidden><button id=\"mp-previous-puzzle\" type=\"button\">Previous</button><button id=\"mp-browse-next\" type=\"button\">Next</button></div><button id=\"show-solution\" hidden>Show solution</button></div><button id=\"pencil\" aria-pressed=\"false\">Use pencil (<strong>t</strong>)</button></div><div class=\"mp-extra-actions\"><div class=\"mp-hint-actions\"><button id=\"mp-reveal\" type=\"button\" disabled>Reveal (0)</button><button id=\"mp-check\" type=\"button\" disabled>Check (0)</button></div><button id=\"stats-toggle\" aria-controls=\"statistics\" aria-expanded=\"false\">Statistics</button></div><button id=\"domains\" aria-haspopup=\"dialog\" aria-controls=\"assist-dialog\" aria-expanded=\"false\" disabled>Assist: Light</button></div>");
patch('<main class="panel game-panel">', '<main class="panel game-panel" id="mp-game" hidden>');
patch('<aside class="controls mode-panels">', '<aside class="controls mode-panels" id="mp-original" hidden inert>');
patch("</aside></div><footer>", () => "</aside>" + lobby + "</div><footer>");

// Keep the multiplayer document on its own puzzle lifecycle. The generator and
// loading functions remain in the shared source, but are never entered here.
for (const name of ["startLocal", "start", "loadById", "load", "undoLoad"]) {
  patch(new RegExp("function\\s+" + name + "\\s*\\([^)]*\\)\\s*\\{", "g"), signature => signature + "return;");
}
patch(/function\s+elapsedCentiseconds\s*\(\s*\)\s*\{[^}]*\}/g,
  "function elapsedCentiseconds(){return mpElapsed();}");
patch("if(solved)freezeStatistics();", "if(solved)mpSubmit();");
patch('if(isSolved()){setStatus("✓ Solved! All rows, columns and clues match.");freezeStatistics();}', 'if(isSolved()){setStatus("✓ Solved! All rows, columns and clues match.");mpSubmit();}');
patch('<dt>Solution peeked</dt><dd id="stat-solution">No</dd><dt>Domain assist</dt><dd id="stat-domains">Light</dd>',
  '<dt>Reveals used</dt><dd id="stat-reveals">0</dd><dt>Checks used</dt><dd id="stat-checks">0</dd>');
patch('$("stat-solution").textContent=stats.solutionPeeked?"Yes":"No";',
  '$("stat-reveals").textContent=mpHintUses("reveal");');
patch('$("stat-domains").textContent=assistLabel(stats.domainAssist);',
  '$("stat-checks").textContent=mpHintUses("check");');

// Both documents use the same assist, input, history, and feedback engine.
patch('<div id="survival-bar" hidden>', '<div id="mp-budget" hidden><strong id="mp-watching"></strong><span id="mp-time"></span></div><div id="survival-bar" hidden>');
patch('if(survival)return enterSurvivalHeight(r,c,value);','if(mpSurviving())return mpHeight(r*n+c,value);');
patch('function removeSelectedCell(){','function removeSelectedCell(){if(mpSurviving())return;');
patch('function historyInputLocked(){','function historyInputLocked(){if(mpSurviving())return true;');
patch('!survival&&assistMode==="off"&&!pencilMode','!mpSurviving()&&assistMode==="off"&&!pencilMode');
patch('if(survival)return "Correct heights are locked.";','if(mpSurviving())return "Correct heights are locked.";');
patch("function gameCanPlay(){return !assistSettingsOpen()&&(!survival||survival.playing);}", "function gameCanPlay(){return mpCanPlay();}");
patch("function canShowSolution(){return solutionKnown&&!survival;}", "function canShowSolution(){return mpCanReviewSolution();}");
patch('function refreshInput(){', 'function refreshInput(){mpRenderHints();');
patch('function render(preserveFocus = true) {',
  'function render(preserveFocus = true) {mpRenderHints();');
patch('$("show-solution").disabled=settingsOpen||!$("statistics").hidden||!canShowSolution()||!!mpCooldown;\n}', '$("show-solution").disabled=!$("statistics").hidden||!canShowSolution()||!!mpCooldown;mpRenderReview();mpSyncBoard();\n}');
patch('function showStatistics(show){', 'function showStatistics(show){if(!show&&mpShouldAdvance()){mpAdvance();return;}');
patch('$("domains").onclick=()=>{', '$("domains").onclick=()=>{return;');
const nicknameData = JSON.stringify(nicknames).replaceAll("<", "\\u003c");
patch("setupSurvival();updateAvailability();beginStartup();", () => `const mpNicknames=${nicknameData};\n${client}\nmpStartup();`);

const landing = replaceOnce(original, body,
  body + '<nav style="padding:8px 0"><a href="./multiplayer.html">Play multiplayer →</a></nav>');
await rm(dist, {recursive: true, force: true});
await mkdir(dist, {recursive: true});
await Promise.all([
  copyFile(new URL("../favicon.svg", dir), new URL("favicon.svg", dist)),
  writeFile(new URL("index.html", dist), landing),
  writeFile(new URL("multiplayer.html", dist), multiplayer)
]);

if(process.argv.includes("--test-solver-fixture")){
 // Explicitly opt-in only for regression tests; never write fixture bytes to
 // the persistent deployment cache.
 const {fetcher}=await import("../tests/fixtures/solver-assets.cjs").then(m=>m.default);
 const {mkdtemp}=await import("node:fs/promises"),{tmpdir}=await import("node:os"),{join}=await import("node:path");
 const cache=await mkdtemp(join(tmpdir(),"skyscraper-build-test-"));
 try{await stageSolver(fileURLToPath(dist),{fetcher,cacheFile:join(cache,"pair.json"),fallbacks:[]});}
 finally{await rm(cache,{recursive:true,force:true});}
}else await stageSolver(fileURLToPath(dist));
