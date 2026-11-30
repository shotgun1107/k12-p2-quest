"use strict";

const { readFileSync } = require("node:fs");
const { createServer } = require("node:http");
const { join } = require("node:path");
const { openExpedition } = require("./expedition");
const { acceptWebSocket, rejectUpgrade } = require("./websocket");

const MAX_PLAYERS = 600;
const assets = new Map([
  ["/", "index.html", "text/html; charset=utf-8"],
  ["/game.js", "game.js", "text/javascript; charset=utf-8"],
  ["/style.css", "style.css", "text/css; charset=utf-8"],
].map(([path, file, type]) => [path, [type, readFileSync(join(__dirname, "public", file))]]));

process.umask(0o027);
const game = openExpedition(process.env.DB_PATH ?? "/data/db.sqlite");
const version = process.env.K12_COMMIT ?? "local";
const clients = new Set();

function respond(response, status, type, body) {
  response.writeHead(status, {
    "Content-Type": type,
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(body);
}

function json(response, value) {
  respond(response, 200, "application/json; charset=utf-8", JSON.stringify(value));
}

const server = createServer({ headersTimeout: 10_000, requestTimeout: 15_000 }, (request, response) => {
  if (request.method !== "GET") {
    response.setHeader("Allow", "GET");
    return respond(response, 405, "text/plain; charset=utf-8", "Method not allowed\n");
  }
  const path = request.url.split("?", 1)[0];
  if (path === "/healthz") return json(response, { ok: true });
  if (path === "/version") return json(response, { version });
  const asset = assets.get(path);
  if (asset) return respond(response, 200, ...asset);
  respond(response, 404, "text/plain; charset=utf-8", "Not found\n");
});

function onAction(client, text) {
  let action;
  try {
    action = JSON.parse(text);
  } catch {
    return;
  }
  if (!action || !Number.isSafeInteger(action.run) || action.run < 1 ||
      !Number.isSafeInteger(action.moves) || action.moves < 0) return;

  try {
    let changed;
    if (action.type === "move") {
      changed = game.move(action.run, action.moves, action.target);
    } else if (action.type === "next-run") {
      changed = game.nextRun(action.run, action.moves);
    }
    if (changed) {
      const state = JSON.stringify(game.snapshot());
      for (const peer of clients) peer.send(state);
    }
  } catch (error) {
    console.error("Expedition update failed", error);
    client.close(1011);
  }
}

server.on("upgrade", (request, socket, head) => {
  socket.on("error", () => socket.destroy());
  if (request.url !== "/play") return rejectUpgrade(socket, "404 Not Found");
  const { origin, host } = request.headers;
  if (origin !== undefined && origin !== `https://${host}` && origin !== `http://${host}`) {
    return rejectUpgrade(socket, "403 Forbidden");
  }
  if (clients.size >= MAX_PLAYERS) return rejectUpgrade(socket, "503 Service Unavailable");

  const client = acceptWebSocket(request, socket, onAction);
  if (!client) return;
  clients.add(client);
  socket.once("close", () => clients.delete(client));

  try {
    client.send(JSON.stringify(game.snapshot()));
    client.receive(head);
  } catch (error) {
    console.error("Expedition state read failed", error);
    client.close(1011);
  }
});

const heartbeat = setInterval(() => {
  for (const client of clients) client.ping();
}, 30_000).unref();

server.once("close", () => {
  clearInterval(heartbeat);
  game.close();
});

function stop() {
  server.close();
  for (const client of clients) client.close(1001);
}

process.once("SIGTERM", stop);
process.once("SIGINT", stop);
server.listen(Number(process.env.PORT ?? 8080), "0.0.0.0", () => {
  console.log(`Listening on port ${server.address().port}`);
});
