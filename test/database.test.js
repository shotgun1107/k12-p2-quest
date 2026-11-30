"use strict";

const assert = require("node:assert/strict");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { test } = require("node:test");
const { openExpedition } = require("../expedition");
const { COLUMNS, QUERY, fingerprint } = require("../scripts/t1-fingerprint");
const migration = require("../k12/migrations/S0-S1.json");

function databasePath(t) {
  const directory = mkdtempSync(join(tmpdir(), "p2-quest-database-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return join(directory, "db.sqlite");
}

function measurement(db) {
  const rows = db.prepare(QUERY).all().map(Object.values);
  return fingerprint({ response: { ok: true, body: { columns: COLUMNS, rows } } });
}

test("SQLite restores moves and hashes the registered columns in the same row order", (t) => {
  const path = databasePath(t);
  const game = openExpedition(path);
  let saved;
  try {
    const initial = game.snapshot();
    assert.equal(initial.run, 1);
    assert.equal(initial.moves, 0);
    assert.deepEqual(initial.recovered, []);
    assert.equal(game.nextRun(1, 0), false);
    assert.equal(game.move(1, 0, 9), false);
    assert.equal(game.move(1, 0, 19), true);
    assert.equal(game.move(1, 0, 28), false);
    assert.equal(game.move(1, 1, 28), true);
    assert.equal(game.move(1, 2, 37), true);
    saved = game.snapshot();
    assert.equal(saved.moves, 3);
    assert.deepEqual(saved.recovered, [37]);
  } finally {
    game.close();
  }

  const reopened = openExpedition(path);
  try {
    assert.deepEqual(reopened.snapshot(), saved);
  } finally {
    reopened.close();
  }

  const reader = new DatabaseSync(path, { readOnly: true });
  try {
    const observed = measurement(reader);
    assert.deepEqual(JSON.parse(observed.json), [
      [1, 1, 37, 3, 16, 0],
      [1, 1, 37, 3, 37, 1],
      [1, 1, 37, 3, 67, 0],
    ]);
    assert.match(observed.sha256, /^[0-9a-f]{64}$/);
    assert.equal(measurement(reader).sha256, observed.sha256);
    assert.equal(reader.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
  } finally {
    reader.close();
  }
});

test("the exit opens after three relics and the next run resets the shared expedition", (t) => {
  const game = openExpedition(databasePath(t));
  try {
    function walk(positions, previousMoves) {
      for (const [index, target] of positions.entries()) {
        assert.equal(game.move(1, previousMoves + index, target), true, "move to " + target);
      }
    }

    const toLockedExit = [19, 28, 37, 46, 47, 48, 49, 50, 41, 32, 23, 14, 15, 16, 25, 34, 43, 52, 61];
    walk(toLockedExit, 0);
    assert.equal(game.move(1, toLockedExit.length, 70), false);
    const lastRelicAndExit = [52, 51, 50, 59, 68, 67, 68, 59, 50, 51, 52, 61, 70];
    walk(lastRelicAndExit, toLockedExit.length);
    const completed = game.snapshot();
    assert.equal(completed.finished, true);
    assert.deepEqual(completed.recovered, [16, 37, 67]);
    assert.equal(game.move(1, completed.moves, 61), false);
    assert.equal(game.nextRun(1, completed.moves), true);
    const reset = game.snapshot();
    assert.equal(reset.run, 2);
    assert.equal(reset.moves, 0);
    assert.equal(reset.position, 10);
    assert.deepEqual(reset.recovered, []);
    assert.equal(game.move(1, 0, 19), false);
  } finally {
    game.close();
  }
});

test("the S0 to S1 expansion adds a readable hint and preserves every fingerprint row", (t) => {
  const path = databasePath(t);
  const game = openExpedition(path);
  let saved;
  try {
    assert.equal(game.move(1, 0, 19), true);
    assert.equal(game.move(1, 1, 28), true);
    assert.equal(game.move(1, 2, 37), true);
    saved = game.snapshot();
  } finally {
    game.close();
  }

  const writer = new DatabaseSync(path);
  const revisedHint = "출구 쪽 세로 통로는 오른쪽에 있습니다.";
  try {
    const countableColumns = writer.prepare("PRAGMA table_info(expedition)");
    const original = measurement(writer);
    assert.deepEqual(countableColumns.all().map(({ name }) => name), ["id", "run", "position", "moves"]);

    function checkMigration() {
      for (const sql of migration.checks) {
        const rows = writer.prepare(sql).all();
        assert.ok(rows.length > 0, sql);
        assert.ok(rows.every((row) => Object.values(row)[0]), sql);
      }
    }
    checkMigration();
    writer.exec("BEGIN IMMEDIATE");
    writer.exec(migration.sql);
    writer.exec("COMMIT");
    checkMigration();

    assert.deepEqual(countableColumns.all().map(({ name }) => name), ["id", "run", "position", "moves", "hint"]);
    assert.deepEqual(measurement(writer), original);
    assert.equal(writer.prepare("SELECT hint FROM expedition WHERE id = 1").get().hint, saved.hint);
    writer.prepare("UPDATE expedition SET hint = ? WHERE id = 1").run(revisedHint);
    assert.deepEqual(measurement(writer), original);
  } finally {
    writer.close();
  }

  const migrated = openExpedition(path);
  try {
    assert.deepEqual(migrated.snapshot(), { ...saved, hint: revisedHint });
  } finally {
    migrated.close();
  }
});
