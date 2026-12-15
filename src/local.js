// Local entry point. No dependencies outside Node 24.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseEnv } from "node:util";

const config = parseEnv(
  readFileSync(new URL("../.env.example", import.meta.url), "utf8"),
);
for (const file of [".env", ".env.local"]) {
  if (existsSync(file))
    Object.assign(config, parseEnv(readFileSync(file, "utf8")));
}
for (const [key, value] of Object.entries(config)) process.env[key] ??= value;
const env = process.env;
const command = process.argv[2] || "run";
if (
  !env.NTFY_TOPIC &&
  ["run", "once", "test"].includes(command) &&
  process.stdin.isTTY
) {
  const terminal = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    const topic = (await terminal.question("Enter your ntfy topic: ")).trim();
    if (!/^[\w-]+$/.test(topic)) throw Error("Invalid ntfy topic");
    env.NTFY_TOPIC = topic;
    writeFileSync(".env.local", "\nNTFY_TOPIC=" + topic + "\n", {
      flag: "a",
      mode: 0o600,
    });
  } finally {
    terminal.close();
  }
}
if (!env.NTFY_TOPIC)
  throw Error("Set NTFY_TOPIC in .env.local before running the monitor.");
env.DATABASE_PATH = resolve(
  env.DATABASE_PATH === "/data/monitor.db"
    ? "data/monitor.db"
    : env.DATABASE_PATH,
);
if (!["test", "validate"].includes(command)) {
  mkdirSync(dirname(env.DATABASE_PATH), { recursive: true });
  console.log("Local database:", env.DATABASE_PATH);
}
await import("./service.js");
