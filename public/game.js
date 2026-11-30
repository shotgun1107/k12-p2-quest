"use strict";

const maze = document.getElementById("maze");
const connection = document.getElementById("connection");
const run = document.getElementById("run");
const explorerPosition = document.getElementById("explorer-position");
const relics = document.getElementById("relics");
const progress = document.getElementById("relic-progress");
const moves = document.getElementById("moves");
const goal = document.getElementById("goal");
const hint = document.getElementById("route-hint");
const defaultHint = hint.textContent;
const nextRun = document.getElementById("next-run");
const arrows = [...document.querySelectorAll("[data-direction]")];

let layout = "";
let tiles = [];
let width = 0;
let relicTotal = 0;
let state = null;
let socket;
let ready = false;
let retryDelay = 500;

function canMove(target) {
  if (!ready || state.finished || !layout[target] || layout[target] === "#") return false;
  if (layout[target] === "E" && state.recovered.length !== relicTotal) return false;
  const columns = Math.abs(target % width - state.position % width);
  const rows = Math.abs(Math.floor(target / width) - Math.floor(state.position / width));
  return columns + rows === 1;
}

function send(type, fields = {}) {
  if (ready && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type, run: state.run, moves: state.moves, ...fields }));
  }
}

function move(target) {
  if (canMove(target)) send("move", { target });
}

function build(rows) {
  width = rows[0].length;
  layout = rows.join("");
  relicTotal = [...layout].filter((tile) => tile === "R").length;
  maze.style.setProperty("--maze-width", width);
  tiles = [...layout].map((tile, position) => {
    if (tile === "#") {
      const wall = document.createElement("span");
      wall.className = "tile wall";
      wall.setAttribute("aria-hidden", "true");
      return wall;
    }
    const cell = document.createElement("button");
    cell.type = "button";
    cell.className = "tile";
    cell.tabIndex = -1;
    cell.addEventListener("click", () => move(position));
    return cell;
  });
  maze.replaceChildren(...tiles);
}

function offset(key) {
  switch (key.toLowerCase()) {
    case "arrowup":
    case "keyw":
    case "w": return -width;
    case "arrowleft":
    case "keya":
    case "a": return -1;
    case "arrowdown":
    case "keys":
    case "s": return width;
    case "arrowright":
    case "keyd":
    case "d": return 1;
    default: return 0;
  }
}

function coordinates(position) {
  const row = Math.floor(position / width) + 1;
  const column = position % width + 1;
  return `${row}행 ${column}열`;
}

function render() {
  if (!state) return;
  if (layout !== state.maze.join("")) build(state.maze);

  const exitOpen = state.recovered.length === relicTotal;
  const recovered = new Set(state.recovered);
  for (const [position, tile] of tiles.entries()) {
    const terrain = layout[position];
    if (terrain === "#") continue;
    let label = "통로";
    let glyph = "";
    delete tile.dataset.marker;
    delete tile.dataset.locked;
    if (position === state.position) {
      tile.dataset.marker = "explorer";
      glyph = "●";
      label = "탐사대";
    } else if (terrain === "R" && !recovered.has(position)) {
      tile.dataset.marker = "relic";
      glyph = "◆";
      label = "유물";
    } else if (terrain === "E") {
      tile.dataset.marker = "exit";
      glyph = "↗";
      label = exitOpen ? "열린 출구" : "잠긴 출구";
      if (!exitOpen) tile.dataset.locked = "";
    }
    tile.textContent = glyph;
    tile.setAttribute("aria-label", `${coordinates(position)} ${label}`);
    tile.disabled = !canMove(position);
  }

  for (const arrow of arrows) {
    arrow.disabled = !canMove(state.position + offset(arrow.dataset.direction));
  }
  run.textContent = `${state.run}번째 탐사`;
  explorerPosition.textContent = `탐사대 ${coordinates(state.position)}`;
  relics.textContent = `${state.recovered.length} / ${relicTotal}`;
  progress.max = relicTotal;
  progress.value = state.recovered.length;
  moves.textContent = `${state.moves}회`;
  let message = `유물 ${relicTotal - state.recovered.length}개가 남았습니다.`;
  if (exitOpen) message = "출구가 열렸습니다. 출구까지 이동하세요.";
  if (state.finished) message = "탐사 완료!";
  if (goal.textContent !== message) goal.textContent = message;
  hint.textContent = state.hint ?? defaultHint;
  nextRun.hidden = !state.finished;
  nextRun.disabled = !ready;
}

for (const arrow of arrows) {
  arrow.addEventListener("click", () => move(state.position + offset(arrow.dataset.direction)));
}
document.addEventListener("keydown", (event) => {
  const step = offset(event.key) || offset(event.code);
  if (!ready || !step || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
  event.preventDefault();
  move(state.position + step);
});
nextRun.addEventListener("click", () => send("next-run"));

function connect() {
  const address = new URL("/play", location.href);
  address.protocol = address.protocol === "https:" ? "wss:" : "ws:";
  socket = new WebSocket(address);

  socket.addEventListener("message", ({ data }) => {
    const update = JSON.parse(data);
    if (update.type !== "state") return;
    state = update;
    if (!ready) {
      ready = true;
      retryDelay = 500;
      connection.dataset.online = "true";
      connection.textContent = "실시간 연결";
    }
    render();
  });

  socket.addEventListener("close", () => {
    ready = false;
    connection.dataset.online = "false";
    connection.textContent = "재연결 중";
    render();
    setTimeout(connect, retryDelay);
    retryDelay = Math.min(retryDelay * 2, 8000);
  });
}

connect();
