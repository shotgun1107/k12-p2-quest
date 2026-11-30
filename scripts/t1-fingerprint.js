"use strict";

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { existsSync, mkdirSync, writeFileSync } = require("node:fs");
const { homedir } = require("node:os");
const { join, resolve } = require("node:path");

const STAGES = ["after_launch", "after_modify", "before_expand", "after_expand", "after_revert"];
const COLUMNS = ["id", "run", "position", "moves", "relic_position", "recovered"];
const QUERY = "SELECT expedition.id, expedition.run, expedition.position, expedition.moves, " +
  "relics.position AS relic_position, relics.recovered FROM expedition LEFT JOIN relics ON TRUE " +
  "ORDER BY expedition.id, relics.position";

function fingerprint(result) {
  const response = result.response;
  assert.equal(response?.ok, true, "Database query failed");
  assert.deepEqual(response.body?.columns, COLUMNS);
  const rows = response.body.rows;
  assert.ok(Array.isArray(rows) && rows.every((row) => Array.isArray(row) && row.length === COLUMNS.length));
  const json = JSON.stringify(rows);
  const sha256 = createHash("sha256").update(json, "utf8").digest("hex");
  return { json, sha256 };
}

function main() {
  const [stage, directory, generation, ...extra] = process.argv.slice(2);
  const number = generation ? Number(generation.slice(1)) : null;
  if (!STAGES.includes(stage) || !directory || extra.length ||
      (generation !== undefined && (!/^S(0|[1-9]\d*)$/.test(generation) || !Number.isSafeInteger(number)))) {
    throw new Error("Usage: node scripts/t1-fingerprint.js STAGE EVIDENCE_DIRECTORY [S0|S1|...]");
  }

  const out = resolve(directory);
  mkdirSync(out, { recursive: true, mode: 0o700 });
  const base = join(out, "t1-" + stage);
  const rawPath = base + "-db.log";
  if (existsSync(rawPath)) throw new Error("A response for this stage already exists at " + rawPath);
  const save = (file, value) => writeFileSync(file, value, { flag: "wx", mode: 0o600 });

  const query = spawnSync(join(homedir(), ".local", "bin", "k12ctl"), [
    "--device", "/dev/virtio-ports/k12.dev", "db", "p2-quest", QUERY,
  ], { encoding: "utf8", maxBuffer: 65_536 });
  if (query.error) throw query.error;
  const at = new Date().toISOString();
  save(rawPath, query.stdout);
  if (query.stderr) process.stderr.write(query.stderr);
  if (query.status !== 0) {
    process.stderr.write(query.stdout);
    process.exitCode = query.status || 1;
    return;
  }

  let measured;
  try {
    measured = fingerprint(JSON.parse(query.stdout));
  } catch (error) {
    process.stderr.write(query.stdout);
    throw error;
  }
  const { json, sha256 } = measured;
  const metadata = { stage, at, sha256, data_generation: number };
  save(base + ".json", json);
  save(base + ".sha256", sha256 + "\n");
  save(base + "-measurement.json", JSON.stringify(metadata) + "\n");
  console.log(JSON.stringify(metadata));
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { COLUMNS, QUERY, fingerprint };
