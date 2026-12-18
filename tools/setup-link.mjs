// Gives an account a username and prints a setup link for it. Needed once for accounts from before usernames
// (the admin's included), and as a way back in if the admin forgets their password:
//   node tools/setup-link.mjs USERNAME --account admin@example.com
// Without --account it makes or reuses an account keyed by the username. --local uses the test database on this PC.
// The link works once, for 3 days. Anyone who has it can choose that password, so keep it private.
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const username = (args[0] ?? "").toLowerCase();
const account = (option("--account") ?? username).toLowerCase();
const persist = option("--persist-to");
if (!/^[a-z0-9][a-z0-9._-]{1,29}$/.test(username) || !/^[a-z0-9@._+-]{2,254}$/.test(account)) {
  console.error("Usage: node tools/setup-link.mjs USERNAME [--account EXISTING_ACCOUNT_KEY]");
  process.exit(1);
}
const code = randomBytes(24).toString("base64url");
const hash = createHash("sha256").update(code).digest("base64url");
const now = new Date().toISOString();
// The username can't already belong to a different account (the unique index refuses it).
const sql = `INSERT INTO users (email, username, created) VALUES ('${account}', '${username}', '${now}') ON CONFLICT(email) DO UPDATE SET username = excluded.username; `
  + `DELETE FROM setup_codes WHERE email = '${account}'; `
  + `INSERT INTO setup_codes (code_hash, email, expires) VALUES ('${hash}', '${account}', ${Date.now() + 3 * 86400000});`;
const where = args.includes("--local") ? ["--local", ...(persist ? ["--persist-to", persist] : [])] : ["--remote", "--yes"];
const shell = process.platform === "win32";
const run = spawnSync("npx", ["wrangler", "d1", "execute", "askesis", ...where, "--command", shell ? `"${sql}"` : sql],
  { cwd: fileURLToPath(new URL("../cloud/", import.meta.url)), shell, encoding: "utf8", input: "y\n" });
if (run.status !== 0) {
  console.error(`Couldn't make the link.\n${run.stderr || run.stdout}`);
  process.exit(1);
}
console.log(`${option("--origin") ?? (args.includes("--local") ? "http://127.0.0.1:8787" : "https://askesisapp.org")}/login#${code}`);
