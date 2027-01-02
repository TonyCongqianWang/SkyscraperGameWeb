const assert = require("node:assert/strict");
const {spawn, execFileSync} = require("node:child_process");
const {randomBytes, randomUUID} = require("node:crypto");
const {once} = require("node:events");
const {mkdtemp, rm} = require("node:fs/promises");
const {tmpdir} = require("node:os");
const {join, resolve} = require("node:path");
const {setTimeout: delay} = require("node:timers/promises");
const {test} = require("node:test");
const {chromium, devices} = require("playwright-core");
const WebSocket = require("ws");

const root = resolve(__dirname, "..");
const wrangler = join(root, "node_modules/wrangler/bin/wrangler.js");
const canonical = "1234234134124123";
const puzzle = {size: 4, difficulty: "easy", clues: "4321122243211222", givens: "0034234100124103"};
const solution = [...canonical].map(Number);
const settings = {size: 4, difficulty: "easy", autoDomains: true, deadEndDetection: false};
const code = () => randomBytes(6).toString("hex");

async function waitFor(read, description, timeout = 8000) {
  const end = Date.now() + timeout;
  do {
    const value = await read();
    if (value) return value;
    await delay(25);
  } while (Date.now() < end);
  throw Error("Timed out waiting for " + description);
}

function localWrangler(state, ...args) {
  execFileSync(process.execPath, [wrangler, ...args, "--local", "--persist-to", state], {
    cwd: root, env: {...process.env, CI: "true", WRANGLER_LOG_PATH: state + "/logs"}, stdio: "pipe"
  });
}

async function startWorker(state, ...args) {
  const worker = spawn(process.execPath, [wrangler, "dev", "--port", "0", "--inspector-port", "0",
    "--local", "--persist-to", state, ...args], {
    cwd: root, env: {...process.env, CI: "true", WRANGLER_LOG_PATH: state + "/logs"}, detached: true
  });
  const exited = once(worker, "exit");
  let output = "";
  worker.stdout.on("data", data => { output += data; });
  worker.stderr.on("data", data => { output += data; });
  const stop = async () => {
    if (worker.exitCode !== null || worker.signalCode) return;
    process.kill(-worker.pid, "SIGTERM");
    await exited;
  };
  try {
    const url = await waitFor(() => {
      if (worker.exitCode !== null) throw Error(output);
      return output.match(/Ready on (http:\/\/localhost:\d+|http:\/\/127\.0\.0\.1:\d+)/)?.[1];
    }, "Wrangler startup", 15000);
    return {url, stop, logs: () => output};
  } catch (error) {
    await stop();
    throw Error(output, {cause: error});
  }
}

const supportedBanks = ["v1","v2","v3"];
async function client(base, room, name, create, token = randomUUID(), origin = base, legacy = false, survivalProtocol = legacy ? 0 : 1) {
  const socket = new WebSocket(base.replace(/^http/, "ws") + "/api/rooms/" + room + "/ws", {origin});
  const messages = [];
  socket.on("message", data => {
    const raw = data.toString();
    messages.push(raw === "pong" ? raw : JSON.parse(raw));
  });
  await once(socket, "open");
  socket.on("error", () => {});
  const send = message => socket.send(JSON.stringify(message));
  send({type: "hello", token, name, create, bankAware: true, survivalProtocol, supportedBanks:legacy?undefined:supportedBanks});
  return {
    token, socket, send, close: () => socket.terminate(), mark: () => messages.length,
    messages,
    read: (predicate, after = 0) => waitFor(() => messages.slice(after).find(predicate), name + " message"),
  };
}

const phase = value => m => m.type === "state" && m.phase === value;
const resultCount = count => m => m.type === "state" && m.round?.results.length === count;
const failed = text => m => m.type === "error" && m.error.includes(text);

function verifyPublic(messages, ...tokens) {
  const raw = JSON.stringify(messages);
  assert.doesNotMatch(raw, /"solution"|"token"/);
  assert.ok(!raw.includes(canonical));
  for (const token of tokens) assert.ok(!raw.includes(token));
}

test("Wrangler runtime and separate desktop/mobile browser contexts", {timeout: 110000}, async t => {
  const state = await mkdtemp(join(tmpdir(), "skyscraper-test-"));
  let worker;
  const clients = [];
  const login = async (...args) => {
    const connection = await client(worker.url, ...args);
    clients.push(connection);
    return connection;
  };
  t.after(async () => {
    clients.forEach(c => c.close());
    await worker?.stop();
    await rm(state, {recursive: true, force: true});
  });

  execFileSync(process.execPath, ["cloudflare/build.mjs","--test-solver-fixture"], {cwd: root});
  localWrangler(state, "d1", "migrations", "apply", "DB");
  localWrangler(state, "d1", "execute", "DB", "--command",
    `INSERT INTO puzzles VALUES
       ('fixture',4,'easy','${puzzle.clues}','${puzzle.givens}','${canonical}'),
       ('early',4,'hard','${puzzle.clues}','0000000000000000','${canonical}'),
       ('multi-a',4,'medium','${puzzle.clues}','${puzzle.givens}','${canonical}'),
       ('multi-b',4,'medium','${puzzle.clues}','0000000000000000','${canonical}')`);
  worker = await startWorker(state, "--var", "PUZZLE_BANK_VERSION:v1");

  await t.test("room protocol, concurrent finishes, and recovery after runtime restart", async () => {
    const room = code();
    const host = await login(room, "Host", true);
    const hostLobby = await host.read(phase("lobby"));
    assert.equal(hostLobby.settings.reveals, 0);
    assert.equal(hostLobby.settings.checks, 0);
    const guest = await login(room, "Guest", false);
    const guestLobby = await guest.read(phase("lobby"));
    assert.equal(guestLobby.host, hostLobby.you);
    assert.deepEqual(guestLobby.players.map(p => p.name), ["Host", "Guest"]);

    const invalidName = await login(code(), "Bad_Name2!", true);
    assert.ok(await invalidName.read(failed("Use letters")));
    const other = await login(code(), "  Other_Name-Here  ", true);
    assert.deepEqual((await other.read(phase("lobby"))).players.map(p => p.name), ["Other_Name-Here"]);
    const collision = await login(room, "Collision", true);
    assert.ok(await collision.read(failed("already exists")));
    await assert.rejects(client(worker.url, room, "Foreign", false, randomUUID(), "https://example.com"), /403/);
    const oversized = await login(room, "Oversized", false, guest.token);
    await oversized.read(phase("lobby"));
    const oversizedClosed = once(oversized.socket, "close");
    oversized.socket.send("x".repeat(4097));
    assert.equal((await oversizedClosed)[0], 1009);
    const rejoined = await login(room, "Guest", false, guest.token);
    assert.equal((await rejoined.read(phase("lobby"))).you, guestLobby.you);

    rejoined.send({type: "settings", settings});
    assert.ok(await rejoined.read(failed("Only the host")));
    let mark = rejoined.mark();
    rejoined.send({type: "start", settings});
    assert.ok(await rejoined.read(failed("Only the host"), mark));

    mark = host.mark();
    host.send({type: "settings", settings: {...settings, reveals: 1000}});
    assert.ok(await host.read(failed("Invalid round settings"), mark));
    host.send({type: "start", settings: {...settings, reveals: 1, checks: 2}});
    const countdown = await rejoined.read(phase("countdown"));
    assert.equal(countdown.settings.domainAssist, "full");
    assert.equal(countdown.settings.deadEndDetection, true);
    assert.equal(countdown.round.puzzle, undefined);
    assert.equal(countdown.round.startAt, null);
    assert.equal(countdown.round.participants.length, 2);
    const late = await login(room, "Late", false);
    const lateCountdown=await late.read(phase("countdown"));
    assert.equal(lateCountdown.round.participants.length,3);
    late.send({type:"leave"});await late.read(m=>m.type==="left");

    mark = host.mark();
    host.send({type: "settings", settings: {...settings, autoDomains: false}});
    host.send({type: "submit", roundId: countdown.round.id, grid: solution});
    host.send({type: "hint", roundId: countdown.round.id, kind: "reveal", index: 0});
    assert.ok(await host.read(failed("Only the host"), mark));
    assert.ok(await host.read(failed("Round is not running"), mark));
    assert.ok(await host.read(failed("Hints are unavailable"), mark));

    const [active, guestActive] = await Promise.all([host.read(phase("running")), rejoined.read(phase("running"))]);
    const roundId = active.round.id;
    assert.ok(active.round.startAt >= countdown.round.revealAt);
    assert.equal(active.round.startAt, guestActive.round.startAt);
    assert.equal(guestActive.settings.domainAssist, "full");
    assert.deepEqual(active.round.puzzle, guestActive.round.puzzle);
    assert.deepEqual(active.round.puzzle, {...puzzle, clues: [...puzzle.clues].map(Number), givens: [...puzzle.givens].map(Number)});

    assert.deepEqual(active.round.hints, {reveal: 1, check: 2});
    const guestMark = rejoined.mark();
    mark = host.mark();
    host.send({type: "hint", roundId, kind: "check", index: 0, value: 2});
    const checked = await host.read(m => m.type === "hint" && m.hints?.last?.seq === 1, mark);
    assert.deepEqual(Object.keys(checked).sort(), ["hints", "roundId", "type"]);
    assert.deepEqual(checked.hints, {reveal: 1, check: 1,
      last: {seq: 1, kind: "check", index: 0, value: 2, correct: false}});
    host.send({type: "hint", roundId, kind: "reveal", index: 2}); // given
    assert.ok(await host.read(failed("Invalid hint"), mark));
    host.send({type: "hint", roundId, kind: "reveal", index: 1});
    const revealed = await host.read(m => m.type === "hint" && m.hints?.last?.seq === 2, mark);
    assert.deepEqual(revealed.hints, {reveal: 0, check: 1,
      last: {seq: 2, kind: "reveal", index: 1, value: 2}});
    mark = host.mark();
    host.send({type: "hint", roundId, kind: "reveal", index: 0});
    assert.ok(await host.read(failed("no uses remaining"), mark));
    assert.ok(rejoined.messages.slice(guestMark).every(m => m.type !== "hint" && !m.round?.hints?.last));
    host.send({type: "submit", roundId, grid: solution.toReversed()});
    assert.ok(await host.read(m => m.type === "submission" && m.accepted === false));
    host.send({type: "submit", roundId, grid: solution, elapsedMs: -5000});
    const [first, guestFirst] = await Promise.all([host.read(resultCount(1)), rejoined.read(resultCount(1))]);
    assert.deepEqual(first.round.results, guestFirst.round.results);
    assert.deepEqual(guestFirst.round.hints, {reveal: 1, check: 2});
    assert.deepEqual(first.round.hints, {reveal: 0, check: 1});
    assert.equal(first.round.results[0].elapsedMs, first.round.results[0].finishedAt - active.round.startAt);
    assert.ok(first.round.results[0].elapsedMs >= 0);
    mark = host.mark();
    host.send({type: "submit", roundId, grid: []});
    rejoined.send({type: "submit", roundId, grid: solution});
    host.send({type: "submit", roundId, grid: solution});
    const [finished, guestFinished] = await Promise.all([host.read(phase("finished")), rejoined.read(phase("finished"))]);
    assert.deepEqual(finished.round.results, guestFinished.round.results);
    assert.deepEqual(finished.round.results[0], first.round.results[0]);
    assert.equal(finished.round.results[1].playerId, guestLobby.you);
    assert.ok(await host.read(m => resultCount(2)(m), mark));
    assert.ok(other.messages.filter(m => typeof m !== "string").every(m => m.phase === "lobby"));

    verifyPublic([...host.messages, ...rejoined.messages], host.token, guest.token);
    for (const c of clients) c.close();
    await worker.stop();
    worker = await startWorker(state, "--var", "PUZZLE_BANK_VERSION:v1");
    const restored = await login(room, "Host", false, host.token);
    const restoredGuest = await login(room, "Guest", false, guest.token);
    const restoredRound = (await restored.read(phase("finished"))).round;
    assert.deepEqual(restoredRound.hints, revealed.hints);
    assert.deepEqual({...restoredRound, hints: {reveal: 0, check: 1}}, finished.round);
    restored.socket.send("ping");
    assert.ok(await restored.read(m => m === "pong"));
    mark = restored.mark();
    restored.send({type: "next"});
    assert.ok(await restored.read(phase("lobby"), mark));
    restored.send({type: "start", settings: {...settings, domainAssist: "light"}});
    const second = await restored.read(m => phase("running")(m) && m.round.id !== roundId);
    assert.equal(second.settings.domainAssist, "light");
    assert.equal(second.settings.autoDomains, false);
    assert.equal(second.settings.deadEndDetection, true);
    assert.equal(second.round.participants.length, 2);
    assert.equal(second.round.results.length, 0);
    assert.deepEqual(second.round.hints, {reveal: 0, check: 0});
    restoredGuest.send({type: "submit", roundId, grid: solution});
    assert.ok(await restoredGuest.read(failed("Not a participant")));
  });

  await t.test("late joining, host transfer, multi-puzzle progression and detailed results", async () => {
    const room=code(),host=await login(room,"Leader",true);
    const lobby=await host.read(phase("lobby"));
    const guest=await login(room,"Solver",false);
    const joined=await guest.read(phase("lobby"));
    host.send({type:"start",settings:{...settings,difficulty:"medium",puzzleCount:2,checks:1,reveals:1}});
    const running=await host.read(phase("running")),roundId=running.round.id;
    const late=await login(room,"Late",false);
    const lateRunning=await late.read(phase("running"));
    assert.equal(lateRunning.round.puzzleIndex,0);
    assert.deepEqual(lateRunning.round.puzzle,running.round.puzzle);
    assert.equal(lateRunning.round.startAt,running.round.startAt);
    assert.equal(lateRunning.round.participants.length,3);
    const empty=lateRunning.round.puzzle.givens.slice();
    const editable=empty.findIndex(v=>!v);
    empty[editable]=solution[editable]===1?2:1;
    late.send({type:"progress",roundId,puzzleIndex:0,grid:empty});
    late.send({type:"hint",roundId,puzzleIndex:0,kind:"check",index:editable,value:empty[editable]});
    await late.read(m=>m.type==="hint");
    late.close();
    const restored=await login(room,"Late",false,late.token);
    const restoredState=await restored.read(phase("running"));
    assert.equal(restoredState.you,lateRunning.you);
    assert.deepEqual(restoredState.round.myBoard,empty);
    assert.equal(restoredState.round.hints.check,0);
    assert.equal(restoredState.round.hints.last.correct,false);
    host.send({type:"leave"});await host.read(m=>m.type==="left");
    const transferred=await guest.read(m=>phase("running")(m)&&m.host!==lobby.you);
    assert.ok([joined.you,lateRunning.you].includes(transferred.host));
    const newHost=transferred.host===joined.you?guest:restored;
    const mark=guest.mark();
    guest.send({type:"submit",roundId,puzzleIndex:0,grid:solution});
    const first=await guest.read(m=>m.type==="state"&&m.round?.puzzleFinished&&m.round.completed===1,mark);
    assert.equal(first.round.results.length,0);
    assert.equal(first.round.completedPuzzles,undefined);
    guest.send({type:"advance",roundId,puzzleIndex:0});
    const next=await guest.read(m=>phase("running")(m)&&m.round.puzzleIndex===1,mark);
    assert.notDeepEqual(next.round.puzzle.givens,first.round.puzzle.givens);
    guest.send({type:"submit",roundId,puzzleIndex:1,grid:solution});
    const solved=await guest.read(m=>resultCount(1)(m)&&m.round.completedPuzzles?.length===2,mark);
    assert.equal(solved.round.ranking.find(r=>r.playerId===joined.you).rank,1);
    assert.equal(solved.round.completedPuzzles.length,2);
    assert.equal(solved.round.details,undefined);
    newHost.send({type:"end"});
    const finished=await guest.read(phase("finished"),mark);
    const loser=finished.round.details.find(r=>r.playerId===lateRunning.you);
    assert.equal(loser.correct,-1);
    assert.equal(loser.checks,1);
    assert.equal(loser.puzzles[0].checks,1);
    assert.equal(loser.puzzles[1].elapsedMs,null);
    assert.equal(finished.round.details.find(r=>r.playerId===joined.you).puzzles.length,2);
  });

  await t.test("singleplayer keyboard navigation and focus across real renders", async b => {
    const browser = await chromium.launch({executablePath: process.env.CHROME_BIN || "/usr/bin/google-chrome",
      args: ["--no-sandbox"]});
    b.after(() => browser.close());
    const page = await browser.newPage();
    await page.route("https://tonycongqianwang.github.io/**", route => route.abort());
    await page.goto(worker.url + "/");
    await page.locator("#board .cell").first().waitFor();
    const fixture = '"' + [4,...Array(15).fill(0)].join(" ") + '"';
    const fresh = async () => {
      await page.evaluate(fixture => {
        confirmLoad();
        document.getElementById("puzzle").value = fixture;
        load();
      }, fixture);
      assert.equal(await page.evaluate(() => selected), -1);
      assert.equal(await page.locator("#board .cell:focus").count(), 0);
      assert.equal(await page.locator('#board .cell[tabindex="0"]').count(), 1);
      assert.equal(await page.locator('#board .cell').first().getAttribute("tabindex"), "0");
    };
    const expectCell = async index => {
      assert.equal(await page.evaluate(() => selected), index);
      assert.equal(await page.locator("#board .cell").nth(index).evaluate(
        el => document.activeElement === el), true);
      assert.equal(await page.locator('#board .cell[tabindex="0"]').count(), 1);
      assert.equal(await page.locator('#board .cell').nth(index).getAttribute("tabindex"), "0");
    };
    await fresh();
    await page.keyboard.press("2");
    assert.equal(await page.evaluate(() => selected), -1);
    assert.ok(await page.evaluate(() => grid.flat().every(v => v === 0)));
    assert.match(await page.locator("#status").innerText(), /select a cell.*mouse or arrow keys/i);
    assert.equal(await page.locator('#board .clue:not([tabindex="-1"])').count(), 0);
    // A clue is game interaction, even before the first selection.
    await page.locator("#board .clue:enabled").first().click();
    await expectCell(0);
    assert.match(await page.locator("#status").innerText(), /not complete yet/);
    await page.keyboard.press("1");
    assert.equal(await page.evaluate(() => grid[0][0]), 1);
    await expectCell(0);
    await fresh();
    // Focus the first tabbable element before the board, then Tab into it.
    await page.evaluate(() => {
      const first = document.createElement("button");
      first.id = "before-board";
      document.getElementById("board").before(first);
      first.focus();
    });
    await page.keyboard.press("Tab");
    await expectCell(0);
    await page.keyboard.press("Shift+Tab");
    assert.equal(await page.locator("#before-board:focus").count(), 1);
    await page.keyboard.press("Tab");
    await expectCell(0);
    await page.keyboard.press("ArrowRight");
    await expectCell(1);
    await page.keyboard.press("Tab");
    assert.equal(await page.locator("#pad button:focus").count(), 1);
    assert.equal(await page.evaluate(() => selected), 1);
    await page.keyboard.press("Shift+Tab");
    await expectCell(1);
    await page.evaluate(() => document.getElementById("before-board").remove());
    for (const [key, index] of [["ArrowUp",0],["ArrowDown",4],["ArrowLeft",0],["ArrowRight",1]]) {
      await fresh();
      await page.keyboard.press(key);
      await expectCell(index);
    }
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await expectCell(0);
    await page.evaluate(() => selectAssist("off"));
    await page.keyboard.press("1");
    await expectCell(0);
    await page.keyboard.press("2");
    await expectCell(0);
    await page.keyboard.press("Delete");
    await expectCell(0);
    await page.keyboard.press("t");
    await expectCell(0);
    await page.keyboard.press("3");
    await expectCell(0);
    await page.keyboard.press("3");
    await expectCell(0);
    await page.keyboard.press("t");
    await expectCell(0);
    await page.keyboard.press("1");
    await page.keyboard.press("-");
    await expectCell(0);
    await page.keyboard.press("+");
    await expectCell(0);
    await page.keyboard.press("Control+z");
    await expectCell(0);
    await page.keyboard.press("Control+Shift+z");
    await expectCell(0);
    assert.equal(await page.evaluate(() => grid[0][0]), 1);

    // Check overlapping physical keys in the browser as well as deterministic
    // duration and repeat cases in the unit tests.
    await page.keyboard.down("u");
    await page.keyboard.down("-");
    await page.keyboard.up("-");
    assert.equal(await page.evaluate(() => grid[0][0]), 1);
    await page.keyboard.up("u");
    assert.equal(await page.evaluate(() => grid[0][0]), 0);
    await expectCell(0);
    await page.keyboard.press("NumpadAdd");
    assert.equal(await page.evaluate(() => grid[0][0]), 1);
    await expectCell(0);
    await page.keyboard.press("NumpadSubtract");
    assert.equal(await page.evaluate(() => grid[0][0]), 0);
    await expectCell(0);

    // A clamped arrow must close the picker and return focus to the cell.
    await page.locator("#board .cell").first().dblclick();
    assert.equal(await page.locator("#picker").isVisible(), true);
    await page.keyboard.press("ArrowUp");
    assert.equal(await page.locator("#picker").isVisible(), false);
    await expectCell(0);
    await page.locator("#board .cell").first().dblclick();
    await page.keyboard.press("ArrowRight");
    assert.equal(await page.locator("#picker").isVisible(), false);
    await expectCell(1);
    await page.locator("#board .cell").nth(1).dblclick();
    await page.keyboard.press("Escape");
    await expectCell(1);
    await page.locator("#board .cell").nth(1).dblclick();
    await page.locator("#picker-pad button").getByText("2", {exact: true}).click();
    assert.equal(await page.evaluate(() => grid[0][1]), 2);
    assert.equal(await page.locator("#picker").isVisible(), false);
    await expectCell(1);

    // The statistics overlay blocks game shortcuts.
    await page.locator("#stats-toggle").click();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("-");
    assert.equal(await page.evaluate(() => selected), 1);
    assert.equal(await page.evaluate(() => grid[0][1]), 2);
    await page.locator("#stats-close").click();

    // Numeric entry and movement must not steal focus or mutate the board
    // from another UI control; global history and pencil shortcuts still work.
    await page.locator("#stats-toggle").focus();
    for (const key of ["1","Delete","Backspace","ArrowRight"]) await page.keyboard.press(key);
    assert.equal(await page.locator("#stats-toggle:focus").count(), 1);
    assert.equal(await page.evaluate(() => selected), 1);
    assert.equal(await page.evaluate(() => grid[0][1]), 2);
    await page.keyboard.press("u");
    assert.equal(await page.evaluate(() => grid[0][1]), 0);
    await page.keyboard.press("r");
    assert.equal(await page.evaluate(() => grid[0][1]), 2);
    await page.keyboard.press("t");
    assert.equal(await page.locator("#pencil").getAttribute("aria-pressed"), "true");
    await page.keyboard.press("t");

    await page.locator("#board .cell").nth(1).focus();
    for (const key of ["Control+1","Alt+2","Meta+3","Control+Backspace","Alt+Delete","Meta+Backspace"]) {
      // Dispatch the same keyboard event without browser/OS navigation.
      await page.evaluate(key => {
        const [modifier, value] = key.split("+");
        document.activeElement.dispatchEvent(new KeyboardEvent("keydown", {
          key: value, bubbles: true, cancelable: true,
          ctrlKey: modifier === "Control", altKey: modifier === "Alt", metaKey: modifier === "Meta"
        }));
      }, key);
    }
    await expectCell(1);
    assert.equal(await page.evaluate(() => grid[0][1]), 2);

    // Clues are pointer-only, retain feedback, and return to the selected cell.
    await page.locator("#board .clue:enabled").first().click();
    assert.match(await page.locator("#status").innerText(), /not complete yet/);
    await expectCell(1);
    await page.keyboard.press("ArrowRight");
    await expectCell(2);
    await page.keyboard.press("3");
    assert.equal(await page.evaluate(() => grid[0][2]), 3);
    await page.keyboard.press("Delete");
    await page.keyboard.press("ArrowLeft");
    await expectCell(1);

    // Native form controls and Tab navigation must not lose focus on render.
    await page.locator("#puzzle").focus();
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("+");
    await page.evaluate(() => render());
    assert.equal(await page.locator("#puzzle:focus").count(), 1);
    assert.equal(await page.evaluate(() => selected), 1);
    await page.locator("#board .cell").nth(2).focus();
    await expectCell(2);
    await page.evaluate(() => render());
    await expectCell(2);
    await page.keyboard.press("Tab");
    assert.equal(await page.locator("#pad button:focus").count(), 1);
    await page.keyboard.press("Shift+Tab");
    await expectCell(2);
    await page.evaluate(() => resetBoard());
    assert.equal(await page.evaluate(() => selected), -1);
    assert.equal(await page.locator("#board .cell:focus").count(), 0);
    await page.locator("#board .cell").first().focus();
    await expectCell(0);
    await fresh();

    // In Light, a correct pad assignment disables the focused button;
    // an invalid height instead disables the pad during its cooldown.
    await page.evaluate(() => selectAssist("light"));
    await page.locator("#board .cell").first().focus();
    await page.locator("#pad button").first().focus();
    await page.keyboard.press("Enter");
    assert.equal(await page.evaluate(() => grid[0][0]), 1);
    await expectCell(0);
    await page.keyboard.press("ArrowRight");
    await expectCell(1);
    // Keep both history stacks populated so blocked Undo/Redo are meaningful.
    await page.keyboard.press("2");
    await page.keyboard.press("u");
    assert.equal(await page.evaluate(() => history.length), 1);
    assert.equal(await page.evaluate(() => redoHistory.length), 1);
    const clockStart = new Date();
    await page.clock.install({time: clockStart});
    await page.clock.pauseAt(new Date(clockStart.getTime() + 2000));
    await page.locator("#pad button").first().focus();
    await page.keyboard.press("Enter");
    assert.ok(await page.evaluate(() => !!mpCooldown));
    await expectCell(1);
    const deadline = await page.evaluate(() => mpCooldown.until);
    const assignmentState = () => page.evaluate(() => ({
      grid: grid.flat(), history: history.length, redo: redoHistory.length
    }));
    const before = await assignmentState();
    const stillCooling = async () => {
      assert.equal(await page.evaluate(() => mpCooldown?.until), deadline);
      assert.deepEqual(await assignmentState(), before);
    };

    // Mouse, arrows, Tab, and clue checking do not change the cooldown.
    await page.locator("#board .cell").nth(4).click();
    await expectCell(4);
    await page.keyboard.press("ArrowRight");
    await expectCell(5);
    await page.keyboard.press("Tab");
    assert.equal(await page.locator("#board .cell:focus").count(), 0);
    await page.keyboard.press("Shift+Tab");
    await expectCell(5);
    await page.locator("#board .clue:enabled").first().click();
    await expectCell(5);
    assert.match(await page.locator("#status").innerText(), /not complete yet/);
    await stillCooling();

    // All Pen assignment paths and both history stacks remain blocked.
    await page.keyboard.press("2");
    assert.equal(await page.locator("#pad button:enabled").count(), 0);
    await page.locator("#board .cell").first().click();
    await expectCell(0);
    for (const key of ["Delete","Backspace","u","-","r","+","Control+z","Control+Shift+z"]) {
      await page.keyboard.press(key);
    }
    assert.equal(await page.locator("#undo").isEnabled(), false);
    assert.equal(await page.locator("#redo").isEnabled(), false);
    await stillCooling();

    // The picker can open while cooling down, but cannot enter Pen values.
    await page.locator("#board .cell").nth(1).dblclick();
    assert.equal(await page.locator("#picker").isVisible(), true);
    assert.equal(await page.locator("#picker-pad button:enabled").count(), 0);
    assert.equal(await page.locator("#picker-close:focus").count(), 1);
    await page.keyboard.press("ArrowDown");
    await expectCell(5);
    assert.equal(await page.locator("#picker").isVisible(), false);

    // Pencil operations are not assignments; the original timer persists.
    assert.equal(await page.locator("#pencil").isEnabled(), true);
    await page.keyboard.press("t");
    await expectCell(5);
    await page.keyboard.press("3");
    assert.match(await page.locator("#board .cell").nth(5).getAttribute("aria-label"), /pencil marks 3/);
    await page.keyboard.press("3");
    assert.doesNotMatch(await page.locator("#board .cell").nth(5).getAttribute("aria-label"), /pencil marks/);
    await page.locator("#board .cell").nth(5).dblclick();
    await page.locator("#picker-pad button").getByText("4", {exact: true}).click();
    assert.match(await page.locator("#board .cell").nth(5).getAttribute("aria-label"), /pencil marks 4/);
    await expectCell(5);
    await page.keyboard.press("t");
    assert.equal(await page.locator("#pad button:enabled").count(), 0);
    await stillCooling();

    // Verify that the exact original deadline, not a later action, unlocks Pen.
    await page.clock.runFor(999);
    await stillCooling();
    await page.clock.runFor(1);
    assert.equal(await page.evaluate(() => mpCooldown), null);
    await expectCell(5);
    await page.keyboard.press("2");
    assert.equal(await page.evaluate(() => grid[1][1]), 2);
    await expectCell(5);
    await page.clock.resume();
    await fresh();
  });

  await t.test("main board puzzle editor and solution check states", async b => {
    const browser = await chromium.launch({executablePath: process.env.CHROME_BIN || "/usr/bin/google-chrome",args:["--no-sandbox"]});
    b.after(()=>browser.close());
    const page=await browser.newPage();
    await page.route("https://tonycongqianwang.github.io/**",route=>route.abort());
    await page.route("**/puzzle-solver-worker.js",route=>route.fulfill({
      contentType:"application/javascript",
      body:`self.onmessage=({data})=>{
        const clue=Number(data.clues.split(" ")[0]);
        const size=data.clues.split(" ").length/4;
        self.postMessage({response:clue===4?"1|10|4|1234234134124123":clue===3?"0|10|"+size+"|":"2|10|"+size+"|"});
      }`
    }));
    await page.goto(worker.url+"/");
    await page.locator("#board .cell").first().waitFor();
    const previous=await page.evaluate(()=>puzzleText());
    await page.locator("#edit-puzzle").click();
    assert.match(await page.locator("#editor-warning").textContent(),/discards your current solving progress/);
    const originalViewport=page.viewportSize();
    for(const viewport of [originalViewport,{width:320,height:640}]){
      await page.setViewportSize(viewport);
      const cancel=await page.locator("#editor-cancel").boundingBox();
      const confirm=await page.locator("#editor-confirm").boundingBox();
      assert.ok(cancel&&confirm);
      assert.ok(Math.abs(cancel.y-confirm.y)<1,"dialog buttons share a top edge");
      assert.ok(Math.abs(cancel.height-confirm.height)<1,"dialog buttons share a height");
      assert.ok(Math.abs(cancel.width-confirm.width)<1,"dialog buttons share a width");
      assert.ok(cancel.x+cancel.width<confirm.x,"dialog buttons are side by side without overlap");
    }
    await page.setViewportSize(originalViewport);
    await page.locator("#editor-cancel").click();
    assert.equal(await page.evaluate(()=>puzzleText()),previous);
    await page.locator("#edit-puzzle").click();
    await page.locator("#editor-size").selectOption("4");
    await page.locator("#editor-confirm").click();
    assert.equal(await page.locator("#puzzle-editor").isVisible(),false);
    assert.equal(await page.locator("#board .cell").count(),16);
    assert.equal(await page.locator("#board .clue").count(),16);
    assert.equal(await page.locator("#undo").isVisible(),false);
    assert.deepEqual(await page.locator("#pad button").allTextContents(),["1","2","3","4"]);
    const background=id=>page.locator(id).evaluate(el=>getComputedStyle(el).backgroundImage);
    assert.equal(await background("#editor-apply"),await background("#survival-open"));
    for(const viewport of [{width:320,height:640},originalViewport]){
      await page.setViewportSize(viewport);
      const [size,cell,all,cancel,save]=await page.locator("#editor-actions select,#editor-actions button")
        .evaluateAll(controls=>controls.map(el=>el.getBoundingClientRect().toJSON()));
      assert.equal(size.y,cell.y);
      assert.equal(cell.y,all.y);
      assert.ok(size.right<cell.left&&cell.right<all.left&&all.right<=viewport.width);
      assert.ok(cancel.y>all.bottom&&cancel.right<save.left);
      assert.equal(cancel.y,save.y);
      assert.equal(cancel.width,save.width);
    }
    const top=page.locator('#board [data-kind="clue"][data-index="0"]');
    const given=page.locator('#board [data-kind="given"][data-index="0"]');
    await top.click();
    await page.locator("#pad button").filter({hasText:/^4$/}).click();
    assert.equal(await top.textContent(),"4");
    await page.keyboard.press("ArrowDown");
    assert.equal(await given.evaluate(el=>document.activeElement===el),true);
    await page.keyboard.press("1");
    assert.equal(await given.textContent(),"1");
    await page.keyboard.press("0");
    assert.equal(await given.textContent(),"1");
    await page.locator("#editor-clear-cell").click();
    assert.equal(await given.textContent(),"");
    assert.equal(await top.textContent(),"4");
    await page.keyboard.press("1");
    await page.keyboard.press("Backspace");
    assert.equal(await given.textContent(),"");
    await page.locator("#draft-size").selectOption("5");
    assert.equal(await page.locator("#board .cell").count(),25);
    await top.click();await page.keyboard.press("2");
    await page.locator("#draft-size").selectOption("4");
    assert.equal(await top.textContent(),"4");
    await page.locator("#draft-size").selectOption("5");
    assert.equal(await top.textContent(),"2");
    await page.locator("#editor-clear").click();
    assert.equal(await top.textContent(),"");
    await page.locator("#draft-size").selectOption("4");
    assert.equal(await top.textContent(),"4");
    assert.equal(await page.evaluate(()=>puzzleText()),previous,"live puzzle not modified during edit");
    await page.locator("#editor-apply").click();
    await page.waitForFunction(()=>document.querySelector("#source-note").textContent.includes("Unique solution."));
    assert.equal(await page.locator("#show-solution").isEnabled(),true);
    await page.locator("#show-solution").click();
    assert.equal(await page.locator("#show-solution").textContent(),"Hide solution");
    await page.locator("#show-solution").click();
    assert.equal(await page.evaluate(()=>grid.flat().every(v=>v===0)),true);
    for(const [clue,message] of [["3","No solution."],["","Multiple solutions"]]){
      await page.locator("#edit-puzzle").click();
      await page.locator("#editor-size").selectOption("current");
      await page.locator("#editor-confirm").click();
      assert.equal(await top.textContent(),clue==="3"?"4":"3");
      await top.click();
      if(clue)await page.keyboard.press(clue);
      else await page.locator("#editor-clear-cell").click();
      assert.equal(await top.textContent(),clue);
      await page.locator("#editor-apply").click();
      await page.waitForFunction(message=>document.querySelector("#source-note").textContent.includes(message),message);
      assert.equal(await page.locator("#show-solution").isEnabled(),false);
    }
    const before=await page.evaluate(()=>puzzleText());
    await page.locator("#edit-puzzle").click();
    await page.locator("#editor-confirm").click();
    await top.click();await page.keyboard.press("2");await page.keyboard.press("Escape");
    assert.equal(await page.evaluate(()=>puzzleText()),before);
    await page.locator("#edit-puzzle").click();
    await page.locator("#editor-confirm").click();
    await given.click();await page.keyboard.press("1");await page.keyboard.press("ArrowRight");await page.keyboard.press("1");
    await page.locator("#editor-apply").click();
    assert.match(await page.locator("#source-note").textContent(),/No solution/);
    const conflict=await page.evaluate(()=>puzzleText());
    await page.evaluate(()=>confirmLoad());
    await page.locator("#puzzle").fill(conflict);await page.locator("#load").click();
    assert.equal(await page.evaluate(()=>puzzleText()),conflict);
    assert.match(await page.locator("#source-note").textContent(),/No solution/);
    await page.locator("#puzzle").fill(conflict+" garbage");await page.locator("#load").click();
    assert.equal(await page.evaluate(()=>puzzleText()),conflict);
  });

  await t.test("editor isolates background cooldown and solver completion without pausing gameplay time", async b => {
    const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||"/usr/bin/google-chrome",args:["--no-sandbox"]});
    b.after(()=>browser.close());
    const page=await browser.newPage();
    await page.route("https://tonycongqianwang.github.io/**",route=>route.abort());
    // Complete the current mock worker only when explicitly released, independently
    // of the page's controlled clock; the actual WASM pipeline has separate tests.
    await page.route("**/puzzle-solver-worker.js",route=>route.fulfill({
      contentType:"application/javascript",
      body:`self.onmessage=({data})=>{if(data.release)self.postMessage({response:"1|10|4|1234234134124123"});};`
    }));
    await page.goto(worker.url+"/");
    await page.locator("#board .cell").first().waitFor();
    const clockStart=new Date();
    await page.clock.install({time:clockStart});
    await page.clock.pauseAt(new Date(clockStart.getTime()+2000));
    const definition='"'+[...puzzle.clues].join(" ")+'" "'+Array(16).fill(0).join(" ")+'"';
    await page.evaluate(definition=>{
      confirmLoad();$("puzzle").value=definition;load();
      selectBoardCell(0);setCell(1);
      selectBoardCell(1);setCell(1); // real rejected duplicate, starts the Light cooldown
    },definition);
    const live=await page.evaluate(()=>({
      puzzle:puzzleText(),grid:JSON.stringify(grid),history:history.length,
      selected,startedAt:stats.startedAt,elapsed:elapsedCentiseconds(),deadline:mpCooldown?.until
    }));
    assert.ok(live.deadline);assert.equal(live.history,1);
    assert.equal(await page.evaluate(()=>validationState),"checking");
    await page.clock.runFor(200);
    await page.locator("#edit-puzzle").click();
    assert.equal(await page.evaluate(()=>stats.startedAt),live.startedAt,"confirmation does not pause or reset time");
    await page.locator("#editor-confirm").click();
    await page.locator("#draft-size").selectOption("5");
    await page.locator("#pad button").filter({hasText:/^5$/}).focus();
    const editorUI=()=>page.evaluate(()=>({
      pad:$("pad").innerHTML,board:$("board").innerHTML,
      source:$("source-note").textContent,status:$("status").textContent,
      focused:document.activeElement?.textContent,
      focusedPad:document.activeElement?.matches("#pad button")
    }));
    const draft=await editorUI();
    assert.equal(draft.focused,"5");assert.equal(draft.focusedPad,true);
    assert.equal(await page.locator("#pad button:enabled").count(),5);
    assert.equal(await page.evaluate(()=>mpCooldown.until),live.deadline);
    // Finish the original puzzle's solver while the draft is visible.
    await page.evaluate(()=>new Promise(resolve=>{
      const w=puzzleCheckWorker,original=w.onmessage;
      w.onmessage=event=>{original(event);resolve();};
      w.postMessage({release:true});
    }));
    assert.equal(await page.evaluate(()=>validationState),"unique");
    assert.deepEqual(await editorUI(),draft,"solver completion leaves the editor and focus alone");
    await page.clock.runFor(799);
    assert.equal(await page.evaluate(()=>mpCooldown.until),live.deadline);
    await page.clock.runFor(1);
    assert.equal(await page.evaluate(()=>mpCooldown),null,"cooldown expires at its original deadline");
    assert.deepEqual(await editorUI(),draft,"cooldown expiry leaves the editor and focus alone");
    assert.equal(await page.locator("#pad button:enabled").count(),5);
    await page.clock.runFor(2500);
    await page.locator("#draft-size").selectOption("4");
    await page.locator("#editor-cancel-draft").click();
    const restored=await page.evaluate(()=>({
      puzzle:puzzleText(),grid:JSON.stringify(grid),history:history.length,selected,
      startedAt:stats.startedAt,elapsed:elapsedCentiseconds()
    }));
    assert.deepEqual(restored,{puzzle:live.puzzle,grid:live.grid,history:live.history,
      selected:live.selected,startedAt:live.startedAt,elapsed:live.elapsed+350});
    assert.match(await page.locator("#source-note").textContent(),/Unique solution/);
    assert.equal(await page.locator("#show-solution").isEnabled(),true);
    assert.equal(await page.locator("#pad button:enabled").count(),4);
    // Cancel before another cooldown expires: the deadline must still be the same.
    await page.evaluate(()=>setCell(1));
    const second=await page.evaluate(()=>mpCooldown.until);
    await page.locator("#edit-puzzle").click();await page.locator("#editor-confirm").click();
    await page.clock.runFor(250);
    await page.locator("#editor-cancel-draft").click();
    assert.equal(await page.evaluate(()=>mpCooldown.until),second);
    await page.clock.runFor(750);
    assert.equal(await page.evaluate(()=>mpCooldown),null);
    // Apply is the only editor action that starts a fresh game clock.
    await page.locator("#edit-puzzle").click();await page.locator("#editor-confirm").click();
    await page.clock.runFor(500);
    await page.locator("#editor-apply").click();
    assert.equal(await page.evaluate(()=>elapsedCentiseconds()),0);
    assert.ok(await page.evaluate(start=>stats.startedAt>start,live.startedAt));
    // A puzzle completed by its givens has frozen statistics; editing must not unfreeze it.
    const complete='"'+[...puzzle.clues].join(" ")+'" "'+[...canonical].join(" ")+'"';
    await page.evaluate(complete=>{confirmLoad();$("puzzle").value=complete;load();},complete);
    assert.equal(await page.evaluate(()=>stats.frozen),true);
    const frozen=await page.evaluate(()=>({elapsed:elapsedCentiseconds(),startedAt:stats.startedAt}));
    await page.locator("#edit-puzzle").click();await page.locator("#editor-confirm").click();
    await page.clock.runFor(2000);
    await page.locator("#editor-cancel-draft").click();
    assert.deepEqual(await page.evaluate(()=>({elapsed:elapsedCentiseconds(),startedAt:stats.startedAt})),frozen);
    assert.equal(await page.evaluate(()=>stats.frozen),true);
    await page.clock.resume();
  });

  await t.test("desktop and mobile gameplay, ranking updates, and refresh", async b => {
    const browser = await chromium.launch({executablePath: process.env.CHROME_BIN || "/usr/bin/google-chrome",
      args: ["--no-sandbox"]});
    b.after(() => browser.close());
    const desktop = await browser.newContext({viewport: {width: 1440, height: 900}});
    const mobile = await browser.newContext(devices["iPhone 13"]);
    const alice = await desktop.newPage();
    const bob = await mobile.newPage();
    const errors = [];
    for (const page of [alice, bob]) page.on("pageerror", error => errors.push(error.message));
    const game = worker.url + "/multiplayer.html";
    await alice.goto(game);
    const generated = await alice.locator("#mp-name").inputValue();
    assert.match(generated, /^[A-Z][a-z]+ the [A-Z][a-z]+$/);
    await alice.getByRole("button", {name: "Generate another nickname"}).click();
    assert.notEqual(await alice.locator("#mp-name").inputValue(), generated);
    const nickname = alice.locator("#mp-name");
    await nickname.click();
    assert.equal(await nickname.evaluate(input => input.value.slice(input.selectionStart, input.selectionEnd)),
      await nickname.inputValue());
    await alice.keyboard.insertText("  Alice!2é  ");
    assert.equal(await nickname.inputValue(), "  Alice  ");
    await alice.locator("#mp-create").click();
    await alice.locator("#mp-room-code").waitFor();
    assert.equal(await alice.evaluate(() => mpState.players[0].name), "Alice");
    await bob.goto(alice.url());
    await bob.locator("#mp-name").fill("");
    await bob.locator("#mp-connect").click();
    await bob.locator("#mp-room-code").waitFor();
    const bobName = await bob.evaluate(() => mpState.players.find(player => player.id === mpState.you).name);
    assert.match(bobName, /^[A-Z][a-z]+ the [A-Z][a-z]+$/);
    await alice.getByRole("table", {name: "Players"}).getByRole("row").filter({hasText: bobName}).waitFor();
    await alice.locator("#mp-size:enabled").waitFor();
    for(const kind of ["reveals","checks"]){
      const slider=alice.locator("#mp-"+kind+"-range"),field=alice.locator("#mp-"+kind);
      assert.equal(await slider.getAttribute("min"), "0");
      assert.equal(await slider.inputValue(), "0");
      assert.equal(await field.inputValue(), "0");
      await slider.press("ArrowRight");
      assert.equal(await field.inputValue(), "1");
      await slider.press("Home");
      assert.equal(await field.inputValue(), "0");
      assert.equal(await bob.locator("#mp-"+kind+"-range").isEnabled(), false);
    }
    assert.equal(await alice.locator("#mp-start").isEnabled(), false);
    await alice.locator("#mp-size").press("Home");
    assert.equal(await alice.locator("#mp-size-out").innerText(), "4 × 4");
    await alice.locator("#mp-difficulty").press("Home");
    assert.equal(await alice.locator("#mp-difficulty-out").innerText(), "Very easy");
    assert.equal(await alice.locator("#mp-start").isEnabled(), false);
    await alice.locator("#mp-difficulty").press("ArrowRight");
    assert.equal(await alice.locator("#mp-difficulty-out").innerText(), "Easy");
    await bob.locator("#mp-difficulty-out").filter({hasText: /^Easy$/}).waitFor();
    assert.equal(await bob.locator("#mp-size").isEnabled(), false);
    assert.equal(await bob.locator("#mp-difficulty").isEnabled(), false);
    assert.equal(await bob.getByRole("radio", {name: "Off"}).isEnabled(), false);
    assert.equal(await bob.locator("#mp-start").isVisible(), false);
    assert.equal(await alice.locator("#mp-ranking").isVisible(), false);
    await alice.locator("#mp-start").click();
    await alice.locator("#mp-status").filter({hasText: /Get ready|Starting/}).waitFor();
    assert.equal(await alice.locator("#board .cell").count(), 0);
    assert.equal(await bob.locator("#board .cell").count(), 0);
    await bob.locator("#mp-game").waitFor();
    await alice.locator("#mp-game").waitFor();
    for(const page of [alice,bob]){
      assert.ok(await page.locator("#mp-game .mp-main-actions").isVisible());
      assert.ok(await page.locator("#editor-actions").isHidden(),"Singleplayer editor must stay hidden during multiplayer");
    }
    assert.equal(await alice.evaluate(() => selected), -1);
    assert.equal(await alice.locator("#board .cell:focus").count(), 0);
    // A touch clue before selection also establishes the top-left Tab stop.
    assert.equal(await bob.evaluate(() => selected), -1);
    await bob.locator("#board .clue:enabled").first().tap();
    assert.equal(await bob.evaluate(() => selected), 0);
    assert.equal(await bob.locator("#board .cell").first().evaluate(
      el => document.activeElement === el), true);
    assert.match(await bob.locator("#status").innerText(), /not complete yet/);
    await alice.evaluate(() => document.activeElement.blur());
    assert.equal(await alice.locator('#board .cell[tabindex="0"]').count(), 1);
    assert.equal(await alice.locator('#board .clue:not([tabindex="-1"])').count(), 0);
    await alice.keyboard.press("ArrowRight");
    assert.equal(await alice.evaluate(() => selected), 1);
    await alice.keyboard.press("ArrowDown");
    assert.equal(await alice.evaluate(() => selected), 5);
    assert.equal(await alice.locator("#board .cell").nth(5).evaluate(
      el => document.activeElement === el), true);
    await alice.evaluate(() => render());
    assert.equal(await alice.locator("#board .cell").nth(5).evaluate(
      el => document.activeElement === el), true);
    await alice.locator("#board .cell").nth(0).focus();
    assert.equal(await alice.evaluate(() => selected), 0);
    await alice.keyboard.press("Tab");
    assert.equal(await alice.locator("#pad button:focus").count(), 1);
    await alice.keyboard.press("ArrowRight");
    await alice.keyboard.press("2");
    await alice.keyboard.press("Delete");
    assert.equal(await alice.evaluate(() => selected), 0);
    assert.equal(await alice.evaluate(() => grid[0][0]), 0);
    await alice.keyboard.press("Shift+Tab");
    assert.equal(await alice.locator("#board .cell").nth(0).evaluate(
      el => document.activeElement === el), true);
    for (const page of [alice, bob]) {
      assert.equal(await page.locator("#domains").isVisible(), false);
      assert.equal(await page.locator("#pencil").isVisible(), true);
      assert.equal(await page.locator("#show-solution").isVisible(), false);
      assert.equal(await page.locator("#load").isVisible(), false);
      for(const kind of ["reveal","check"])assert.equal(await page.locator("#mp-"+kind).isEnabled(), false);
      await page.locator("#stats-toggle").click();
      assert.equal(await page.locator("#stat-reveals").innerText(), "0");
      assert.equal(await page.locator("#stat-checks").innerText(), "0");
      assert.equal(await page.locator("#stat-solution,#stat-domains").count(), 0);
      await page.locator("#stats-close").click();
      const layout = await page.evaluate(() => {
        const rect = id => document.getElementById(id).getBoundingClientRect();
        const game = rect("mp-game"), ranking = rect("mp-ranking"), settings = rect("mp-panel");
        return {
          width: innerWidth, scroll: document.documentElement.scrollWidth,
          columns: getComputedStyle(document.querySelector(".layout")).gridTemplateColumns.split(" ").length,
          gameRight: game.right, gameTop: game.top, gameBottom: game.bottom,
          rankingTop: ranking.top, rankingLeft: ranking.left, rankingBottom: ranking.bottom,
          settingsLeft: settings.left, settingsTop: settings.top
        };
      });
      assert.ok(layout.scroll <= layout.width);
      assert.equal(layout.columns, page === alice ? 2 : 1);
      assert.ok(layout.rankingBottom < layout.settingsTop);
      assert.equal(layout.rankingLeft, layout.settingsLeft);
      if (page === alice) {
        assert.ok(layout.rankingLeft > layout.gameRight);
        assert.equal(layout.rankingTop, layout.gameTop);
      } else {
        assert.ok(layout.rankingTop > layout.gameBottom);
      }
    }

    const desktopViewport = alice.viewportSize();
    for (const viewport of [desktopViewport, {width: 901, height: 440}]) {
      await alice.setViewportSize(viewport);
      const sidebar = await alice.locator(".mp-sidebar").evaluate(element => {
        const board = document.querySelector("#mp-game");
        const top = board.getBoundingClientRect().top;
        const sidebarRect = element.getBoundingClientRect(), gameRect = board.getBoundingClientRect();
        const overflows = element.scrollHeight > element.clientHeight;
        element.scrollTop = element.scrollHeight;
        const bottomControl = document.querySelector("#mp-leave").getBoundingClientRect();
        const metrics = {
          topDifference: sidebarRect.top - gameRect.top,
          bottomDifference: sidebarRect.bottom - gameRect.bottom,
          horizontalOverflow: element.scrollWidth > element.clientWidth,
          overflows, scrolled: element.scrollTop > 0,
          gameStayedPut: board.getBoundingClientRect().top === top,
          lastControlReachable: bottomControl.bottom <= sidebarRect.bottom
        };
        element.scrollTop = 0;
        return metrics;
      });
      assert.equal(sidebar.topDifference, 0);
      assert.equal(sidebar.bottomDifference, 0);
      assert.equal(sidebar.horizontalOverflow, false);
      if (viewport.height === 440) {
        assert.equal(sidebar.overflows, true);
        assert.equal(sidebar.scrolled, true);
        assert.equal(sidebar.gameStayedPut, true);
        assert.equal(sidebar.lastControlReachable, true);
      }
    }
    await alice.setViewportSize(desktopViewport);
    assert.equal(await bob.locator(".mp-sidebar").evaluate(element => getComputedStyle(element).overflowY), "visible");

    const squares = page => page.locator("#board .cell");
    const actionLayout = page => page.evaluate(() => {
      const rect = id => {
        const {x,y,width,height}=document.querySelector(id).getBoundingClientRect();
        return {x,y,width,height};
      };
      return {main:rect(".mp-main-actions"),extra:rect(".mp-extra-actions"),slot:rect(".mp-history-slot"),
        undo:rect("#undo"),redo:rect("#redo"),pencil:rect("#pencil"),
        hints:rect(".mp-hint-actions"),statistics:rect("#stats-toggle")};
    });
    const checkMobileRows = async (page,hasPencil) => {
      const r=await actionLayout(page);
      assert.equal(r.undo.y,r.redo.y);
      if(hasPencil)assert.equal(r.undo.y,r.pencil.y);
      assert.ok(r.extra.y>=r.main.y+r.main.height);
      assert.ok(r.hints.y>=r.extra.y);
      assert.ok(r.statistics.y>=r.extra.y);
    };
    await checkMobileRows(bob,true);
    // A partial sightline stays playable. A completed sightline is compared directly.
    const visibility = await alice.evaluate(() => {
      const currentGrid = grid, currentClues = clues, currentDiagnostics = diagnostics;
      try {
        grid = Array.from({length: n}, () => Array(n).fill(0));
        clues = Array(4*n).fill(0);
        clues[2*n] = 2;
        grid[0][0] = 4;
        const partial = evaluateState();
        grid[0] = [4,1,2,3];
        return {partial, complete: evaluateState(), reason: diagnosticMessage()};
      } finally {
        grid = currentGrid;clues = currentClues;diagnostics = currentDiagnostics;
      }
    });
    assert.deepEqual(visibility, {partial: false, complete: true, reason: "visibility clue mismatch"});

    // Rapid consecutive clicks on different squares must only select the second.
    const firstCell=await squares(bob).nth(0).boundingBox(),secondCell=await squares(bob).nth(1).boundingBox();
    await bob.mouse.click(firstCell.x+firstCell.width/2,firstCell.y+firstCell.height/2);
    await bob.mouse.click(secondCell.x+secondCell.width/2,secondCell.y+secondCell.height/2);
    assert.equal(await bob.locator("#picker").isVisible(),false);
    assert.equal(await bob.evaluate(()=>selected),1);
    // A real double-click still opens the picker after a board rerender.
    await squares(bob).nth(0).dblclick();
    const wrongHeight = bob.locator("#picker-pad button").getByText("3", {exact: true});
    assert.equal(await wrongHeight.isEnabled(), true);
    await wrongHeight.tap();
    assert.match(await squares(bob).nth(0).getAttribute("aria-label"), /value 3/);
    await bob.locator("#status").filter({hasText: /repeated height.*Undo/}).waitFor();
    await bob.reload();
    await bob.locator("#status").filter({hasText: /repeated height.*Undo/}).waitFor();
    await squares(bob).nth(1).click();
    assert.equal(await bob.locator("#pad button").getByText("1", {exact: true}).isEnabled(), false);
    await bob.keyboard.press("2");
    assert.match(await squares(bob).nth(1).getAttribute("aria-label"), /empty/);
    await bob.locator("#undo").tap();
    assert.match(await squares(bob).nth(0).getAttribute("aria-label"), /empty/);

    await alice.locator("#pencil").click();
    await squares(alice).nth(0).click();
    await alice.keyboard.press("1");
    assert.match(await squares(alice).nth(0).getAttribute("aria-label"), /pencil marks 1/);
    await alice.locator("#pencil").click();
    await squares(alice).nth(0).focus();
    await alice.keyboard.press("1");
    await alice.keyboard.press("u");
    assert.match(await squares(alice).nth(0).getAttribute("aria-label"), /empty/);
    await alice.keyboard.press("1");
    const startAt = await alice.evaluate(() => mpState.round.startAt);
    const elapsed = await alice.evaluate(() => mpElapsed());
    await alice.reload();
    await alice.locator("#mp-game").waitFor();
    assert.equal(await alice.evaluate(() => mpState.round.startAt), startAt);
    assert.ok(await alice.evaluate(() => mpElapsed()) >= elapsed);
    assert.match(await squares(alice).nth(0).getAttribute("aria-label"), /value 1/);

    await squares(bob).nth(0).dblclick();
    await bob.locator("#picker").waitFor();
    const selected = await squares(bob).nth(0).elementHandle();
    for (const i of [1, 8, 9, 14]) {
      await squares(alice).nth(i).click();
      await alice.keyboard.press(canonical[i]);
    }
    await bob.locator("#mp-results tr").filter({hasText: /Alice.*(?:Winner|Finished)/}).waitFor();
    assert.ok(await selected.evaluate(element => element.isConnected));
    assert.ok(await bob.locator("#picker").isVisible());
    await bob.locator("#picker-pad button").getByText("1", {exact: true}).tap();
    for (const i of [1, 8, 9, 14]) {
      await squares(bob).nth(i).dblclick();
      await bob.locator("#picker-pad button").getByText(canonical[i], {exact: true}).tap();
    }
    for (const page of [alice, bob]) {
      await page.locator("#mp-results tr").filter({hasText: new RegExp(bobName + ".*(?:Winner|Finished)")}).waitFor();
    }
    assert.deepEqual(await alice.locator("#mp-results tr").allTextContents(),
      (await bob.locator("#mp-results tr").allTextContents()).map(row =>
        row.replace(bobName + " (you)", bobName).replace("Alice", "Alice (you)")));
    await alice.locator("#mp-next").click();
    const detection = alice.getByRole("switch", {name: "Dead-end detection"});
    await detection.click();
    await bob.getByRole("switch", {name: "Dead-end detection", checked: false}).waitFor();
    await alice.locator("#mp-reveals-range").press("ArrowRight");
    await alice.locator("#mp-checks").fill("999");
    await alice.locator("#mp-checks").press("Tab");
    assert.equal(await alice.locator("#mp-checks-range").inputValue(), "15");
    await alice.locator("#mp-checks-range").press("Home");
    assert.equal(await alice.locator("#mp-checks").inputValue(), "0");
    await alice.locator("#mp-checks-range").press("ArrowRight");
    await bob.waitForFunction(()=>mpState.settings.reveals===1&&mpState.settings.checks===1);
    await alice.locator("#mp-start").click();
    await alice.locator("#mp-game").waitFor();
    await bob.locator("#mp-game").waitFor();
    await squares(alice).nth(0).click();
    await alice.locator("#pad button").getByText("3", {exact: true}).click();
    assert.match(await squares(alice).nth(0).getAttribute("aria-label"), /value 3/);
    await squares(alice).nth(0).focus();
    await alice.keyboard.press("1");
    assert.match(await squares(alice).nth(0).getAttribute("aria-label"), /value 1/);
    await alice.locator("#undo").click();
    assert.match(await squares(alice).nth(0).getAttribute("aria-label"), /value 3/);
    await squares(alice).nth(2).click();
    await alice.keyboard.press("2");
    assert.match(await squares(alice).nth(2).getAttribute("aria-label"), /value 3/);

    await squares(bob).nth(0).dblclick();
    await bob.locator("#picker-pad button").getByText("1", {exact: true}).tap();
    await squares(bob).nth(0).dblclick();
    await bob.locator("#picker-pad button").getByText("2", {exact: true}).tap();
    assert.match(await squares(bob).nth(0).getAttribute("aria-label"), /value 2/);

    await squares(alice).nth(0).click();
    await alice.locator("#mp-check").click();
    await alice.locator("#mp-check").filter({hasText:"Check (0)"}).waitFor();
    assert.match(await squares(alice).nth(0).getAttribute("aria-label"), /incorrect assignment/);
    await alice.locator("#mp-reveal").click();
    await alice.locator("#mp-reveal").filter({hasText:"Reveal (0)"}).waitFor();
    assert.match(await squares(alice).nth(0).getAttribute("aria-label"), /value 1/);
    await alice.locator("#undo").click();
    await alice.locator("#stats-toggle").click();
    assert.equal(await alice.locator("#stat-reveals").innerText(), "1");
    assert.equal(await alice.locator("#stat-checks").innerText(), "1");
    await alice.locator("#stats-close").click();
    await alice.reload();
    await alice.locator("#mp-game").waitFor();
    await alice.locator("#stats-toggle").click();
    assert.equal(await alice.locator("#stat-reveals").innerText(), "1");
    assert.equal(await alice.locator("#stat-checks").innerText(), "1");
    await alice.locator("#stats-close").click();
    await bob.locator("#stats-toggle").click();
    assert.equal(await bob.locator("#stat-reveals").innerText(), "0");
    assert.equal(await bob.locator("#stat-checks").innerText(), "0");
    await bob.locator("#stats-close").click();

    await alice.locator("#mp-end").click();
    await alice.locator("#mp-review").waitFor();
    await bob.waitForFunction(()=>mpState.phase==="finished");
    const beforeReview=await actionLayout(bob);
    await alice.locator("#mp-review").click();
    await bob.locator("#show-solution").waitFor();
    const afterReview=await actionLayout(bob);
    for(const key of ["main","extra","slot","pencil","hints","statistics"])
      assert.deepEqual(afterReview[key],beforeReview[key],"stable review layout: "+key);
    assert.equal(await bob.locator("#undo").isVisible(),false);
    await bob.locator("#show-solution").click();
    assert.equal(await squares(bob).nth(0).evaluate(cell=>cell.classList.contains("solution-mismatch")),true);
    await bob.locator("#show-solution").click();
    assert.equal(await squares(bob).nth(0).evaluate(cell=>cell.classList.contains("mp-wrong")),true);
    const afterHide=await actionLayout(bob);
    for(const key of ["main","extra","slot","pencil","hints","statistics"])
      assert.deepEqual(afterHide[key],beforeReview[key],"stable hide layout: "+key);
    await alice.locator("#mp-next").click();
    await alice.getByRole("radio", {name: "Light"}).check();
    await bob.getByRole("radio", {name: "Light", checked: true}).waitFor();
    assert.equal(await detection.getAttribute("aria-checked"), "true");
    assert.equal(await detection.isEnabled(), false);
    await alice.locator("#mp-start").click();
    await bob.locator("#mp-game").waitFor();
    await alice.locator("#mp-game").waitFor();
    await alice.locator("#stats-toggle").click();
    assert.equal(await alice.locator("#stat-reveals").innerText(), "0");
    assert.equal(await alice.locator("#stat-checks").innerText(), "0");
    await alice.locator("#stats-close").click();
    const lightPencil = bob.locator("#pencil");
    assert.equal(await lightPencil.isEnabled(), true);
    assert.equal(await bob.locator(".domain-digit").first().innerText(), "");
    await lightPencil.tap();
    await squares(bob).nth(0).dblclick();
    await bob.locator("#picker-pad button").getByText("3", {exact: true}).tap();
    assert.match(await squares(bob).nth(0).getAttribute("aria-label"), /empty pencil marks 3/);
    assert.equal(await bob.evaluate(() => mpCooldown), null);
    await bob.reload();
    await bob.locator("#mp-game").waitFor();
    assert.equal(await lightPencil.getAttribute("aria-pressed"), "true");
    assert.match(await squares(bob).nth(0).getAttribute("aria-label"), /empty pencil marks 3/);
    await lightPencil.tap();
    await squares(bob).nth(0).dblclick();
    const wrong = bob.locator("#picker-pad button").getByText("3", {exact: true});
    const right = bob.locator("#picker-pad button").getByText("1", {exact: true});
    assert.equal(await wrong.isEnabled(), true);
    await wrong.tap();
    assert.equal(await wrong.evaluate(button => getComputedStyle(button).animationName), "mp-refill");
    assert.equal(await right.isEnabled(), false);
    assert.equal(await lightPencil.isEnabled(), true);
    const until = await bob.evaluate(() => mpCooldown.until);
    await bob.keyboard.press("1");
    assert.match(await squares(bob).nth(0).getAttribute("aria-label"), /empty/);
    assert.equal(await bob.evaluate(() => mpCooldown.until), until);
    assert.equal(await bob.locator("#picker").isVisible(), true);
    await bob.locator("#picker-pad button:enabled").first().waitFor();
    assert.equal(await right.isEnabled(), true);
    assert.equal(await lightPencil.isEnabled(), true);
    await right.tap();
    assert.match(await squares(bob).nth(0).getAttribute("aria-label"), /value 1/);

    // Same assignment-only cooldown on the real multiplayer desktop board.
    const mpExpectCell = async index => {
      assert.equal(await alice.evaluate(() => selected), index);
      assert.equal(await squares(alice).nth(index).evaluate(el => document.activeElement === el), true);
      assert.equal(await alice.locator('#board .cell[tabindex="0"]').count(), 1);
      assert.equal(await squares(alice).nth(index).getAttribute("tabindex"), "0");
    };
    await alice.locator("#board .clue:enabled").first().click();
    await mpExpectCell(0);
    await alice.keyboard.press("1");
    assert.match(await squares(alice).nth(0).getAttribute("aria-label"), /value 1/);
    await alice.keyboard.press("ArrowRight");
    await mpExpectCell(1);
    await alice.keyboard.press("2");
    await alice.keyboard.press("u");
    const mpClockStart = new Date();
    await alice.clock.install({time: mpClockStart});
    await alice.clock.pauseAt(new Date(mpClockStart.getTime() + 2000));
    await alice.keyboard.press("1");
    await alice.locator("#pad button.mp-cooling").getByText("1", {exact: true}).waitFor();
    const mpDeadline = await alice.evaluate(() => mpCooldown.until);
    const mpAssignments = () => alice.evaluate(() => ({
      grid: grid.flat(), history: history.length, redo: redoHistory.length
    }));
    const mpBefore = await mpAssignments();
    await squares(alice).nth(8).click();
    await mpExpectCell(8);
    await alice.keyboard.press("ArrowRight");
    await mpExpectCell(9);
    await alice.keyboard.press("Tab");
    assert.equal(await alice.locator("#board .cell:focus").count(), 0);
    await alice.keyboard.press("Shift+Tab");
    await mpExpectCell(9);
    await alice.locator("#board .clue:enabled").first().click();
    await mpExpectCell(9);
    assert.match(await alice.locator("#status").innerText(), /not complete yet/);
    await alice.keyboard.press("2");
    await squares(alice).nth(0).click();
    await mpExpectCell(0);
    for (const key of ["Delete","u","r","Control+z","Control+Shift+z"]) {
      await alice.keyboard.press(key);
    }
    assert.equal(await alice.locator("#undo").isEnabled(), false);
    assert.equal(await alice.locator("#redo").isEnabled(), false);
    assert.equal(await alice.locator("#mp-reveal").isEnabled(), false);
    assert.equal(await alice.locator("#mp-check").isEnabled(), true);
    await squares(alice).nth(1).dblclick();
    assert.equal(await alice.locator("#picker-pad button:enabled").count(), 0);
    await alice.keyboard.press("ArrowDown");
    await mpExpectCell(5);
    assert.equal(await alice.locator("#picker").isVisible(), false);
    await alice.keyboard.press("ArrowUp");
    await mpExpectCell(1);
    await alice.keyboard.press("t");
    await alice.keyboard.press("4");
    assert.match(await squares(alice).nth(1).getAttribute("aria-label"), /pencil marks 4/);
    await alice.keyboard.press("t");
    assert.equal(await alice.locator("#pad button:enabled").count(), 0);
    assert.equal(await alice.evaluate(() => mpCooldown.until), mpDeadline);
    assert.deepEqual(await mpAssignments(), mpBefore);
    await alice.clock.runFor(1000);
    assert.equal(await alice.evaluate(() => mpCooldown), null);
    await mpExpectCell(1);
    await alice.keyboard.press("2");
    assert.match(await squares(alice).nth(1).getAttribute("aria-label"), /value 2/);
    await alice.clock.resume();

    for (const mode of ["Light", "Full"]) {
      await alice.locator("#mp-end").click();
      await alice.locator("#mp-next").click();
      if (mode === "Light") {
        // This fixture has no givens. A 4 in the first square already makes
        // its sightlines impossible even though it creates no Latin duplicate.
        const difficulty = alice.locator("#mp-difficulty:enabled");
        await difficulty.waitFor();
        await difficulty.press("ArrowRight");
        await difficulty.press("ArrowRight");
        await bob.locator("#mp-difficulty-out").filter({hasText: /^Hard$/}).waitFor();
      } else {
        await alice.getByRole("radio", {name: "Full"}).check();
        await bob.getByRole("radio", {name: "Full", checked: true}).waitFor();
      }
      assert.equal(await detection.getAttribute("aria-checked"), "true");
      assert.equal(await detection.isEnabled(), false);
      await alice.locator("#mp-start").click();
      await bob.locator("#mp-game").waitFor();
      assert.equal(await bob.locator("#pencil").isVisible(), mode === "Light");
      await checkMobileRows(bob,mode==="Light");
      assert.equal(await bob.locator(".domain-digit").first().innerText(), mode === "Light" ? "" : "1");
      await squares(bob).nth(0).dblclick();
      await bob.locator("#picker-pad button").getByText("4", {exact: true}).tap();
      assert.match(await squares(bob).nth(0).getAttribute("aria-label"), /value 4/);
      await bob.locator("#status").filter({hasText: /Contradiction:.*Undo/}).waitFor();
      assert.equal(await bob.evaluate(() => grid.flat().filter(Boolean).length), 1);
      await bob.locator("#undo").tap();
      await bob.locator("#status").filter({hasText: /height is now ruled out/}).waitFor();
      await bob.reload();
      await bob.locator("#mp-game").waitFor();
      assert.match(await squares(bob).nth(0).getAttribute("aria-label"), /empty/);
      await squares(bob).nth(0).dblclick();
      const ruledOut = bob.locator("#picker-pad button").getByText("4", {exact: true});
      if (mode === "Full") {
        assert.equal(await ruledOut.isEnabled(), false);
        assert.equal(await squares(bob).nth(0).locator(".domain-digit").last().evaluate(digit => digit.classList.contains("off")), true);
      } else {
        assert.equal(await ruledOut.isEnabled(), true);
        await ruledOut.tap();
        assert.equal(await ruledOut.evaluate(button => getComputedStyle(button).animationName), "mp-refill");
        await bob.locator("#picker-pad button:enabled").first().waitFor();
        assert.match(await squares(bob).nth(0).getAttribute("aria-label"), /empty/);
      }
    }
    await alice.locator("#mp-end").click();
    await alice.locator("#mp-next").click();
    await alice.locator("#mp-difficulty:enabled").press("ArrowLeft");
    await bob.locator("#mp-difficulty-out").filter({hasText:/^Medium$/}).waitFor();
    await alice.locator("#mp-puzzle-count-range").press("ArrowRight");
    await bob.waitForFunction(()=>mpState.settings.puzzleCount===2);
    await alice.locator("#mp-start").click();
    await bob.locator("#mp-game").waitFor();
    for(let i=0;i<2;i++){
      await bob.evaluate(values=>{grid=Array.from({length:n},(_,r)=>values.slice(r*n,(r+1)*n));render();mpSubmit();},solution);
      await bob.locator("#statistics").waitFor();
      if(i===0){await bob.locator("#mp-next-puzzle").click();await bob.waitForFunction(()=>mpPuzzleIndex===1&&!mpState.round.puzzleFinished);}
    }
    await bob.locator("#mp-finish-place").filter({hasText:"Winner"}).waitFor();
    const statistics = bob.locator("#statistics");
    const previous = bob.locator("#mp-previous-puzzle");
    const next = bob.locator("#mp-browse-next");
    await previous.click();
    await bob.waitForFunction(()=>mpPuzzleIndex===0);
    assert.ok(await statistics.isVisible());
    assert.equal(await bob.locator("#stats-toggle").getAttribute("aria-expanded"), "true");
    assert.equal(await previous.isEnabled(), false);
    assert.equal(await bob.locator("#stat-time").innerText(), await bob.evaluate(() =>
      formatTime(Math.floor(mpState.round.completedPuzzles[0].elapsedMs / 10))));
    await next.click();
    await bob.waitForFunction(()=>mpPuzzleIndex===1);
    assert.ok(await statistics.isVisible());
    assert.equal(await next.isEnabled(), false);
    await bob.locator("#stats-close").click();
    await previous.click();
    await bob.waitForFunction(()=>mpPuzzleIndex===0);
    assert.equal(await statistics.isVisible(), false);
    await next.click();
    await bob.waitForFunction(()=>mpPuzzleIndex===1);
    assert.equal(await statistics.isVisible(), false);
    await alice.locator("#mp-end").click();
    await bob.locator("#mp-ranking-expand").click();
    await bob.locator("#mp-ranking-dialog").waitFor();
    assert.match(await bob.locator("#mp-details-head").innerText(),/Puzzle 1.*Puzzle 2/s);
    assert.match(await bob.locator("#mp-details-body").innerText(),/checks.*reveals/s);
    await bob.locator("#mp-ranking-close").click();
    assert.deepEqual(errors, []);
  });

  await t.test("asset allowlists", async () => {
    const landing = await (await fetch(worker.url)).text();
    assert.match(landing, /Play multiplayer/);
    for (const path of ["/cloudflare/worker.mjs", "/cloudflare/migrations/0001_puzzles.sql",
      "/cloudflare/migrations-v2/0001_puzzles.sql", "/cloudflare/private/puzzles.seed.sql",
      "/cloudflare/private/v2-compact.seed.sql", "/wrangler.jsonc"]) {
      const response = await fetch(worker.url + path, {redirect: "manual"});
      assert.equal(response.status, 404, path);
    }
    assert.ok(!(await (await fetch(worker.url + "/multiplayer.html")).text()).includes(canonical));
  });
  assert.doesNotMatch(worker.logs(), /Room operation failed|API failure/);
});

test("v1 and v2 rooms survive cutovers and require compatible clients on rematch", {timeout: 75000}, async t => {
  const state = await mkdtemp(join(tmpdir(), "skyscraper-v2-test-"));
  let worker, host;
  t.after(async () => {
    host?.close();
    await worker?.stop();
    await rm(state, {recursive: true, force: true});
  });
  localWrangler(state, "d1", "migrations", "apply", "DB");
  localWrangler(state, "d1", "execute", "DB", "--command",
    `INSERT INTO puzzles VALUES ('legacy',4,'extreme_plus','${puzzle.clues}','${puzzle.givens}','${canonical}');`);
  localWrangler(state, "d1", "migrations", "apply", "DB_V2");
  localWrangler(state, "d1", "execute", "DB_V2", "--command",
    `INSERT INTO puzzles_v2 VALUES
       (4,'extreme_5plus',1,X'00000000000000000000000000000001',X'${puzzle.clues}${canonical}3f3d'),
       (4,'extreme_5plus',2,X'00000000000000000000000000000002',X'${puzzle.clues}${canonical}0000');`);
  worker = await startWorker(state, "--var", "PUZZLE_BANK_VERSION:v1");
  const legacyRoom = code();
  host = await client(worker.url, legacyRoom, "Host", true);
  assert.equal((await host.read(phase("lobby"))).bankVersion, "v1");
  host.send({type:"start", settings:{...settings, difficulty:"extreme_plus"}});
  const before = await host.read(phase("running"));
  const token = host.token;
  host.close();
  await worker.stop();

  worker = await startWorker(state, "--var", "PUZZLE_BANK_VERSION:v2");
  assert.deepEqual(await (await fetch(worker.url + "/api/puzzles")).json(),
    {version: "v2", categories: [{size: 4, difficulty: "extreme_5plus"}]});
  assert.deepEqual(await (await fetch(worker.url + "/api/puzzles?bank=v1")).json(),
    {version: "v1", categories: [{size: 4, difficulty: "extreme_plus"}]});
  const legacyCode = code();
  const oldHost = await client(worker.url, legacyCode, "Old Host", true, randomUUID(), worker.url, true);
  const capable = await client(worker.url, legacyCode, "Guest", false);
  try {
    assert.equal((await oldHost.read(phase("lobby"))).bankVersion,"v2");
    await capable.read(phase("lobby"));
    const options = {...settings, difficulty:"extreme_5plus"};
    oldHost.send({type:"start",settings:{...options,mode:"survival"}});
    await oldHost.read(failed("Refresh this page to play Survival"));
    oldHost.send({type:"start",settings:options});
    await oldHost.read(phase("countdown"));
  } finally { oldHost.close(); capable.close(); }

  host = await client(worker.url, legacyRoom, "Host", false, token);
  const resumed = await host.read(phase("running"));
  assert.equal(resumed.bankVersion, "v1");
  assert.equal(resumed.round.id, before.round.id);
  assert.deepEqual(resumed.round.puzzle, before.round.puzzle);
  host.send({type:"submit", roundId:resumed.round.id, grid:solution});
  await host.read(phase("finished"));
  host.send({type:"next"});
  await host.read(failed("Refresh this page"));
  host.send({type:"next", bankAware:true});
  const lobby = await host.read(phase("lobby"));
  assert.equal(lobby.bankVersion, "v2");
  assert.equal(lobby.settings.difficulty, "medium");
  host.send({type: "settings", settings: {...settings, difficulty: "extreme_plus"}});
  await host.read(failed("Invalid round settings"));
  host.send({type: "start", settings: {...settings, difficulty: "extreme_5plus", puzzleCount: 2}});
  const started = await host.read(state => state.phase === "running" && state.round.id !== resumed.round.id);
  assert.equal(started.settings.difficulty, "extreme_5plus");
  assert.equal(started.round.puzzleCount, 2);
  const roundId = started.round.id;
  assert.equal(started.round.puzzle.clues.join(""), puzzle.clues);
  verifyPublic(host.messages, host.token);
  host.send({type:"submit", roundId, puzzleIndex:0, grid:solution});
  await host.read(message => message.round?.completed === 1);
  host.send({type:"advance", roundId, puzzleIndex:0});
  const advanced = await host.read(message => message.round?.puzzleIndex === 1);
  assert.deepEqual([started, advanced].map(message => message.round.puzzle.givens.join("")).sort(),
    ["0000000000000000", puzzle.givens]);

  host.close();
  await worker.stop();
  worker = await startWorker(state);
  const outdated = await client(worker.url, code(), "Old", true, randomUUID(), worker.url, true);
  try { await outdated.read(failed("Refresh this page")); }
  finally { outdated.close(); }

  host = await client(worker.url, legacyRoom, "Host", false, token, worker.url, true);
  const continued = await host.read(phase("running"));
  assert.equal(continued.bankVersion,"v2");
  assert.equal(continued.round.id,roundId);
  assert.deepEqual(continued.round.puzzle,advanced.round.puzzle);
  host.send({type:"submit",roundId,puzzleIndex:1,grid:solution});
  await host.read(phase("finished"));
  host.send({type:"next",bankAware:true});
  await host.read(failed("Refresh this page"));
  host.close();
  host = await client(worker.url, legacyRoom, "Host", false, token);
  const finished = await host.read(phase("finished"));
  assert.equal(finished.bankVersion,"v2");
  host.send({type:"next",bankAware:true,supportedBanks});
  const migrated = await host.read(phase("lobby"));
  assert.equal(migrated.bankVersion,"v3");
  assert.equal(migrated.settings.difficulty,"easy_1");
});

test("v3 Survival checks moves, rotates boards and supports live spectating", {timeout: 75000}, async t => {
  const state = await mkdtemp(join(tmpdir(), "skyscraper-v3-test-"));
  let worker, browser, a, b;
  t.after(async () => {
    a?.close();
    b?.close();
    await browser?.close();
    await worker?.stop();
    await rm(state, {recursive:true, force:true});
  });
  localWrangler(state, "d1", "migrations", "apply", "DB_V3");
  localWrangler(state, "d1", "execute", "DB_V3", "--command",
    `INSERT INTO puzzles_v3 VALUES
       (4,'easy_1',1,X'${puzzle.clues}${canonical}3f3d'),
       (4,'easy_1',2,X'${puzzle.clues}${canonical}0000');`);
  worker = await startWorker(state);
  assert.deepEqual(await (await fetch(worker.url + "/api/puzzles")).json(),
    {version:"v3",categories:[{size:4,difficulty:"easy_1"}]});
  browser = await chromium.launch({executablePath:process.env.CHROME_BIN || "/usr/bin/google-chrome",args:["--no-sandbox"]});
  const page = await browser.newPage({viewport:{width:390,height:844}});
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto(worker.url + "/multiplayer.html");
  await page.click("#mp-create");
  await page.waitForSelector("#mp-size:enabled");
  const code = await page.innerText("#mp-room-code");
  await page.click("#mp-survival");
  assert.equal(await page.isVisible("#mp-puzzle-count"),false);
  assert.equal(await page.innerText("#mp-bank-label"),"5:00");
  assert.equal(await page.innerText("#mp-move-label"),"5s");
  assert.equal(await page.innerText("#mp-penalty-label"),"−60s");
  await page.press("#mp-size","Home");
  await page.press("#mp-difficulty","Home");
  await page.press("#mp-bank","Home");
  await page.press("#mp-penalty","Home");
  for(let i=0;i<3;i++){
    await page.press("#mp-bank","ArrowRight");
    await page.press("#mp-penalty","ArrowRight");
  }
  a = await client(worker.url, code, "Alice", false);
  b = await client(worker.url, code, "Bob", false);
  await b.read(phase("lobby"));
  await page.click("#mp-start");
  const initial = await a.read(phase("running"));
  // A v3-capable page without the Survival protocol cannot replace a player.
  const stale = await client(worker.url, code, "Alice", false, a.token, worker.url, false, 0);
  try { await stale.read(failed("Refresh this page to play Survival")); }
  finally { stale.close(); }
  assert.equal(initial.round.targets,undefined);
  await page.waitForSelector("#mp-budget");
  const cell=page.locator("#board .cell").first();
  const pad=page.locator("#pad button").first();
  await cell.click();
  const snapshot=()=>page.evaluate(()=>{
    const {round,you}=mpState;
    const {moveAt,moveMs,bankMs}=round.ranking.find(r=>r.playerId===you);
    return {you,id:round.id,revision:round.revision,index:round.puzzleIndex,
      board:grid.flat(),eliminated:round.eliminated,deadline:moveAt+moveMs+bankMs};
  });
  // A direct socket cannot play ahead. Replacing the socket must keep the
  // same deadline and old board, even with no browser animation running.
  const attempt={type:"height",roundId:initial.round.id,revision:0,index:0,value:2};
  a.send(attempt);
  const paused=await a.read(m=>m.round?.transitionUntil);
  const until=paused.round.transitionUntil;
  assert.deepEqual(paused.round.myBoard,initial.round.myBoard);
  assert.equal(paused.round.puzzleIndex,0);
  const early={...attempt,revision:1,value:1};
  a.send(early);
  await a.read(failed("Move unavailable"));
  const old=a;
  a=await client(worker.url,code,"Alice",false,old.token);
  old.close();
  const resumed=await a.read(phase("running"));
  assert.equal(resumed.round.transitionUntil,until);
  assert.equal(resumed.round.revision,1);
  assert.equal(resumed.round.ranking.find(p=>p.playerId===resumed.you).bankMs,40000);
  const revealed=await a.read(m=>m.round?.puzzleIndex===1);
  assert.ok(revealed.serverNow>=until);
  const start=revealed.round.ranking.find(p=>p.playerId===resumed.you).moveAt;
  assert.ok(start>=until && start<=revealed.serverNow);
  const releasedSocket=a;
  a=await client(worker.url,code,"Alice",false,releasedSocket.token);
  releasedSocket.close();
  const afterReveal=await a.read(phase("running"));
  assert.equal(afterReveal.round.transitionUntil,undefined);
  assert.equal(afterReveal.round.puzzleIndex,1);
  assert.equal(afterReveal.round.ranking.find(p=>p.playerId===resumed.you).moveAt,start);
  const before=await snapshot();
  await page.evaluate(()=>mpSocket.close());
  await page.waitForFunction(()=>!mpConnected);
  assert.ok(await cell.isDisabled());
  assert.ok(await pad.isDisabled());
  await page.waitForFunction(()=>mpConnected);
  assert.deepEqual(await snapshot(),before);
  assert.ok(await cell.isEnabled());
  assert.ok(await pad.isEnabled());
  assert.match(await page.innerText("#status"),/Reconnected/);

  // Complete whichever fixture was drawn, using the public test fixture only.
  let revision=0;
  for(const [index,height] of solution.entries()){
    if(before.board[index])continue;
    await page.locator("#board .cell").nth(index).click();
    await page.keyboard.press(String(height));
    await page.waitForFunction(r=>mpState.round.revision===r,++revision);
  }
  assert.match(await page.innerText("#status"),/Puzzle solved!/);
  const first = await page.evaluate(()=>mpState.round.myBoard);
  for (let i=1;i<=3;i++) {
    await cell.click();
    await page.keyboard.press("2");
    await page.waitForFunction(r=>mpState.round.revision===r,++revision);
    assert.ok(await cell.isDisabled());
    assert.equal(await cell.innerText(),"2");
    assert.ok(await cell.evaluate(e=>e.classList.contains("mp-wrong")));
    assert.equal(await page.locator("#mp-budget").evaluate(e=>getComputedStyle(e).animationName),"mistake-pulse");
    await page.waitForFunction(()=>!mistakeFlash&&!mpState.round.transitionUntil);
    if(i===1){
      assert.notDeepEqual(await page.evaluate(()=>mpState.round.myBoard),first);
      assert.match(await page.innerText("#status"),/Wrong height/);
    }
  }
  await page.waitForSelector("#mp-browse-next:enabled");
  const watched = await page.innerText("#mp-watching");
  await page.click("#mp-browse-next");
  assert.notEqual(await page.innerText("#mp-watching"),watched);
  await page.click("#mp-previous-puzzle");
  assert.equal(await page.innerText("#mp-watching"),watched);
  await page.reload();
  await page.waitForSelector("#mp-browse-next:enabled");
  const target = (await page.innerText("#mp-watching")).includes("Alice") ? a : b;
  target.send({type:"height",roundId:initial.round.id,revision:target===a?1:0,index:0,value:1});
  await page.waitForFunction(()=>grid[0][0]===1);
  assert.equal(await page.evaluate(()=>mpCanPlay()),false);
  target.send({type:"leave"});
  await page.waitForFunction(()=>mpState.phase==="finished");
  assert.equal(await page.isVisible("#mp-browse"),false);
  await page.click("#mp-next");
  await page.click("#mp-standard");
  await page.waitForSelector("#mp-puzzle-count");
  await page.click("#mp-start");
  await page.waitForFunction(()=>mpState.phase==="running");
  assert.equal(await page.isVisible("#mp-budget"),false);

  // Start another Survival round with room for several delayed moves.
  await page.click("#mp-end");
  await page.click("#mp-next");
  await page.click("#mp-survival");
  await page.press("#mp-bank","End");
  await page.press("#mp-penalty","Home");
  await page.click("#mp-start");
  await page.waitForFunction(()=>mpState.phase==="running");

  // Delay real server packets in order at the browser boundary. Inspect
  // controls synchronously after the reveal, before any timer can run.
  for(const [latency,throttle] of [[220,"none"],[700,"none"],[0,"timer"],[0,"frame"]]){
    const result=await page.evaluate(async({latency,throttle})=>{
      const socket=mpSocket,receive=socket.onmessage;
      const timer=window.setTimeout,frame=window.requestAnimationFrame;
      const revision=mpState.round.revision;
      const info={};
      let stale;
      const ready=new Promise((resolve,reject)=>{
        const timeout=timer(()=>reject(Error("No reveal")),5000);
        window.requestAnimationFrame=callback=>{
          if(throttle==="frame"&&mistakeFlash&&$("board").classList.contains("mistake-blank")){
            stale=callback;
            return 0;
          }
          return frame(callback);
        };
        socket.onmessage=event=>timer(()=>{
          const m=JSON.parse(event.data);
          if(m.round?.revision!==revision+1){receive(event);return;}
          if(m.round.transitionUntil){
            if(throttle==="timer")window.setTimeout=(callback,ms,...args)=>{
              if(mistakeFlash){stale=callback;return 0;}
              return timer(callback,ms,...args);
            };
            receive(event);
            window.setTimeout=timer;
            info.duration=mistakeFlash?parseFloat(getComputedStyle($("mp-budget")).animationDuration)*1000:0;
            info.visualOnly=grid[0][0]===0;
            return;
          }
          info.throttled=!!stale;
          receive(event);
          info.enabled=mpCanPlay()&&!$("board").querySelector(".cell").disabled;
          info.cleared=!mistakeFlash&&!$("board").classList.contains("mistake-blank")&&
            !$("board").querySelector(".mp-wrong")&&!$("mp-budget").classList.contains("mistake");
          stale?.();
          info.visible=getComputedStyle($("board")).visibility==="visible";
          clearTimeout(timeout);
          resolve();
        },latency);
      });
      try{
        mpHeight(0,2);
        await ready;
        return info;
      }finally{
        socket.onmessage=receive;
        window.setTimeout=timer;
        window.requestAnimationFrame=frame;
      }
    },{latency,throttle});
    assert.ok(result.visualOnly&&result.enabled&&result.cleared&&result.visible,JSON.stringify(result));
    assert.equal(result.throttled,throttle!=="none");
    if(latency===220)assert.ok(result.duration>0&&result.duration<400);
    if(latency===700)assert.equal(result.duration,0);
  }

  // Ending a live transition must not reveal the queued board later.
  await cell.click();
  await page.keyboard.press("2");
  await page.waitForFunction(()=>!!mistakeFlash);
  await page.evaluate(()=>document.getElementById("mp-end").click());
  await page.waitForFunction(()=>mpState.phase==="finished");
  const finalBoard=await snapshot();
  await delay(650);
  assert.deepEqual(await snapshot(),finalBoard);
  assert.ok(await page.isVisible("#board"));
  assert.equal(await page.locator("#board .mp-wrong,#mp-budget.mistake").count(),0);
  assert.deepEqual(errors,[]);
  verifyPublic(a.messages,b.token);
});
