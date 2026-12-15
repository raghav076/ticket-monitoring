import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

test("standalone launcher loads local config and reopens SQLite after expiry", () => {
  const cwd = mkdtempSync(join(tmpdir(), "local-monitor-"));
  writeFileSync(
    join(cwd, ".env.local"),
    "NTFY_TOPIC=mock\nSTART_DATE=2000-12-17\nEND_DATE=2000-12-25\n",
  );
  const run = (command) => {
    const result = spawnSync(
      process.execPath,
      [resolve("src/local.js"), command],
      {
        cwd,
        env: { SYSTEMROOT: process.env.SYSTEMROOT },
        encoding: "utf8",
        timeout: 5000,
      },
    );
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  run("validate");
  assert.equal(existsSync(join(cwd, "data")), false);
  run("once");
  assert.ok(existsSync(join(cwd, "data", "monitor.db")));
  assert.match(run("status"), /expired/);
});
