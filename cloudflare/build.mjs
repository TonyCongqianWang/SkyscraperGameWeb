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

for (const name of ["setCell", "openPicker", "checkOne"]) {
  patch(new RegExp("function " + name + "\\([^)]*\\)\\s*\\{", "g"),
    signature => signature + "if(!mpCanPlay())return;");
}
for (const id of ["undo", "pencil", "domains"]) {
  patch('$("' + id + '").onclick=()=>{', signature =>
    signature + (id === "domains" ? "return;" : "if(!mpCanPlay())return;"));
}
patch('const locked=!$("statistics").hidden;',
  'const locked=!$("statistics").hidden||!mpCanPlay();');
patch('id==="show-solution"&&!solutionKnown', 'id==="show-solution"||id==="domains"');
patch("updateAvailability();beginStartup();", () => client + "\nmpStartup();");

const landing = replaceOnce(original, body,
  body + '<nav style="padding:8px 0"><a href="./multiplayer.html">Play multiplayer →</a></nav>');
await rm(dist, {recursive: true, force: true});
await mkdir(dist, {recursive: true});
await Promise.all([
  writeFile(new URL("index.html", dist), landing),
  writeFile(new URL("multiplayer.html", dist), multiplayer)
]);
