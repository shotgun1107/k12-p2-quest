"use strict";

const { DatabaseSync } = require("node:sqlite");

const MAZE = [
  "#########",
  "#S..#..R#",
  "#.#.#.#.#",
  "#.#...#.#",
  "#R###.#.#",
  "#.......#",
  "#.###.#.#",
  "#...R.#E#",
  "#########",
];
const DEFAULT_HINT = "가운데 가로 통로를 따라 미로의 양쪽으로 이동할 수 있습니다.";
const WIDTH = MAZE[0].length;
const CELLS = MAZE.join("");
const START = CELLS.indexOf("S");
const EXIT = CELLS.indexOf("E");
const RELICS = [...CELLS].flatMap((tile, position) => tile === "R" ? [position] : []);

function distance(from, to) {
  const columns = Math.abs(from % WIDTH - to % WIDTH);
  const rows = Math.abs(Math.floor(from / WIDTH) - Math.floor(to / WIDTH));
  return columns + rows;
}

function openExpedition(filename) {
  const db = new DatabaseSync(filename);
  try {
    db.exec(`
      PRAGMA busy_timeout = 1000;
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS expedition (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        run INTEGER NOT NULL CHECK (run BETWEEN 1 AND ${Number.MAX_SAFE_INTEGER}),
        position INTEGER NOT NULL CHECK (position BETWEEN 0 AND ${CELLS.length - 1}),
        moves INTEGER NOT NULL CHECK (moves BETWEEN 0 AND ${Number.MAX_SAFE_INTEGER})
      ) STRICT;
      CREATE TABLE IF NOT EXISTS relics (
        position INTEGER PRIMARY KEY CHECK (position IN (${RELICS.join(", ")})),
        recovered INTEGER NOT NULL DEFAULT 0 CHECK (recovered IN (0, 1))
      ) STRICT;
      INSERT INTO expedition (id, run, position, moves) VALUES (1, 1, ${START}, 0)
        ON CONFLICT(id) DO NOTHING;
      INSERT INTO relics (position) VALUES ${RELICS.map((position) => `(${position})`).join(", ")}
        ON CONFLICT(position) DO NOTHING;
      COMMIT;
    `);

    const hasHint = db.prepare("PRAGMA table_info(expedition)").all().some(({ name }) => name === "hint");
    const hintColumn = hasHint ? "expedition.hint" : "NULL";
    const readState = db.prepare(`
      SELECT expedition.run, expedition.position, expedition.moves,
             ${hintColumn} AS hint, relics.position AS relic_position, relics.recovered
      FROM expedition LEFT JOIN relics ON TRUE
      WHERE expedition.id = 1
      ORDER BY relics.position
    `);
    const readPosition = db.prepare("SELECT run, position, moves FROM expedition WHERE id = 1");
    const remaining = db.prepare("SELECT position FROM relics WHERE recovered = 0 LIMIT 1");
    const step = db.prepare("UPDATE expedition SET position = ?, moves = moves + 1 WHERE id = 1");
    const recover = db.prepare("UPDATE relics SET recovered = 1 WHERE position = ? AND recovered = 0");
    const reset = db.prepare(`UPDATE expedition SET run = run + 1, position = ${START}, moves = 0 WHERE id = 1`);
    const resetRelics = db.prepare("UPDATE relics SET recovered = 0 WHERE recovered = 1");

    function write(apply) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = apply();
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    }

    return {
      snapshot() {
        const records = readState.all();
        const { run, position, moves, hint } = records[0];
        const recovered = records.filter((record) => record.recovered).map((record) => record.relic_position);
        return {
          type: "state", maze: MAZE, run, position, moves, recovered,
          hint: hint ?? DEFAULT_HINT, finished: position === EXIT,
        };
      },

      move(run, moves, target) {
        if (!Number.isInteger(target) || target < 0 || target >= CELLS.length || CELLS[target] === "#") return false;

        return write(() => {
          const current = readPosition.get();
          if (current.run !== run || current.moves !== moves || current.position === EXIT ||
              distance(current.position, target) !== 1 || (target === EXIT && remaining.get())) return false;
          step.run(target);
          recover.run(target);
          return true;
        });
      },

      nextRun(run, moves) {
        return write(() => {
          const current = readPosition.get();
          if (current.run !== run || current.moves !== moves || current.position !== EXIT) return false;
          reset.run();
          resetRelics.run();
          return true;
        });
      },

      close() {
        db.close();
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

module.exports = { openExpedition };
