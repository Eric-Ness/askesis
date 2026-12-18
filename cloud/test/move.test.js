import { test } from "node:test";
import assert from "node:assert/strict";
import { deviceKind, oldAddress } from "../src/move.js";

const NEW = "https://askesisapp.org";
const at = (path) => oldAddress(new URL(`https://akesisapp.com${path}`), NEW);

test("Windows apps keep working at the old address", () => {
  assert.equal(at("/api/device/notifications"), "device");
});

test("old service workers and public files are still served", () => {
  for (const path of ["/sw.js", "/public/icon-192.png", "/public/download/Askesis.exe"]) assert.equal(at(path), "asset", path);
});

test("old open tabs are signed out, so they go to the login page", () => {
  for (const path of ["/api/state", "/api/push/subscribe", "/api/login"]) assert.equal(at(path), "signed-out", path);
});

test("pages move to the same place at the new address", () => {
  assert.equal(at("/"), "https://askesisapp.org/");
  assert.equal(at("/login"), "https://askesisapp.org/login");
  assert.equal(at("/start?habit=Deep%20work"), "https://askesisapp.org/start?habit=Deep%20work");
  assert.equal(at("/signup"), "https://askesisapp.org/signup");
});

test("device kinds match across old and new labels", () => {
  assert.equal(deviceKind("iPhone (home screen app)"), "iPhone");
  assert.equal(deviceKind("iPhone, Safari"), "iPhone");
  assert.equal(deviceKind("Mac, Safari"), deviceKind("Mac (home screen app)"));
  assert.notEqual(deviceKind("Mac, Chrome"), deviceKind("Windows PC, Edge"));
  assert.equal(deviceKind(null), "");
});
