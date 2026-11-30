"use strict";

const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { mkdtempSync, rmSync, statSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { createInterface } = require("node:readline");
const { test } = require("node:test");

function launch(db, version) {
  const child = spawn(process.execPath, ["server.js"], {
    cwd: join(__dirname, ".."),
    env: { ...process.env, PORT: "0", DB_PATH: db, K12_COMMIT: version },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (data) => { stderr += data; });
  const exit = once(child, "exit");
  const output = createInterface({ input: child.stdout });
  const port = Promise.race([
    once(output, "line", { signal: AbortSignal.timeout(5000) }),
    exit.then(([code, signal]) => { throw new Error(`Server exited (${code ?? signal})\n${stderr}`); }),
  ]).then(([line]) => {
    const match = /^Listening on port (\d+)$/.exec(line);
    assert.ok(match, line);
    return Number(match[1]);
  });

  return {
    port,
    async stop() {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      return exit;
    },
  };
}

function get(port, path) {
  return fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(5000) });
}

function connect(t, port) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/play`);
  t.after(() => socket.close());
  return socket;
}

async function nextState(socket) {
  const [event] = await once(socket, "message", { signal: AbortSignal.timeout(5000) });
  const state = JSON.parse(event.data);
  assert.equal(state.type, "state");
  return state;
}

function move(socket, target, moves) {
  socket.send(JSON.stringify({ type: "move", run: 1, moves, target }));
}

test("HTTP and two WebSocket clients observe the same restored expedition", { timeout: 20_000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "p2-quest-server-"));
  const db = join(directory, "db.sqlite");
  const version = "11".repeat(20);
  let server = launch(db, version);
  try {
    const port = await server.port;
    const health = await get(port, "/healthz");
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true });
    const reportedVersion = await get(port, "/version");
    assert.equal(reportedVersion.status, 200);
    assert.deepEqual(await reportedVersion.json(), { version });
    const html = await get(port, "/");
    assert.equal(html.status, 200);
    assert.match(await html.text(), /<title>유물 길찾기<\/title>/);
    assert.equal((await get(port, "/game.js")).status, 200);
    assert.equal((await get(port, "/style.css")).status, 200);
    assert.equal(statSync(db).mode & 0o777, 0o640);

    const one = connect(t, port);
    const two = connect(t, port);
    const [left, right] = await Promise.all([nextState(one), nextState(two)]);
    assert.deepEqual(left, right);
    assert.equal(left.position, 10);
    assert.equal(left.moves, 0);

    const first = Promise.all([nextState(one), nextState(two)]);
    move(one, 19, 0);
    const [stepped, mirrored] = await first;
    assert.deepEqual(stepped, mirrored);
    assert.equal(stepped.position, 19);
    assert.equal(stepped.moves, 1);

    const second = Promise.all([nextState(one), nextState(two)]);
    move(two, 28, 0);
    move(two, 28, 1);
    const [saved, observed] = await second;
    assert.deepEqual(saved, observed);
    assert.equal(saved.position, 28);
    assert.equal(saved.moves, 2);

    assert.deepEqual(await server.stop(), [0, null]);
    const newVersion = "22".repeat(20);
    server = launch(db, newVersion);
    const nextPort = await server.port;
    assert.deepEqual(await (await get(nextPort, "/version")).json(), { version: newVersion });
    assert.deepEqual(await nextState(connect(t, nextPort)), saved);
  } finally {
    await server.stop();
    rmSync(directory, { recursive: true, force: true });
  }
});
