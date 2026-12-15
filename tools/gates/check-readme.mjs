// Gate G8: the README covers what a new person and the admin need to do.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const readme = readFileSync(new URL("../../README.md", import.meta.url), "utf8");
const section = (heading) => {
  const start = readme.indexOf(`\n## ${heading}`);
  assert.ok(start >= 0, `README has a "## ${heading}" section`);
  const end = readme.indexOf("\n## ", start + 1);
  return readme.slice(start, end < 0 ? undefined : end);
};

const invite = section("Adding someone");
assert.match(invite, /People/, "adding people points to the People panel");
assert.match(invite, /setup link/i, "adding people explains setup links");
assert.match(invite, /forg/i, "covers forgotten passwords");

const signup = section("Signing up");
assert.match(signup, /recovery code/i, "sign-up explains recovery codes");
assert.match(signup, /Turnstile/, "sign-up explains the robot check");
assert.match(signup, /delete/i, "explains deleting an account");

const notifications = section("Notifications");
assert.match(notifications, /Askesis\.exe/, "Windows steps include the download");
assert.match(notifications, /Run anyway/, "explains the SmartScreen warning");
for (const device of ["iPhone", "Android", "Mac", "Windows app"]) assert.match(notifications, new RegExp(device), `notifications cover ${device}`);
assert.match(notifications, /Add to Home Screen/, "iPhone steps include adding to the home screen");
assert.match(notifications, /askesis\.connect/, "Windows steps include the connect command");
assert.match(notifications, /test notification/i, "explains how to test");

console.log("readme verified");
