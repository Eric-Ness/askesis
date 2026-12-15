// The login page, in four modes: sign in (/login), sign up (/signup), a forgotten password (/forgot) and the
// page a setup link opens to choose a password (/login#code).
const $ = (id) => document.getElementById(id);
const form = $("login");
// A setup link carries its code after the #, which browsers never send to the server on their own.
const code = location.hash.slice(1);
// Pasting a setup link into a tab already on this page only changes the #, so start over to read it.
window.addEventListener("hashchange", () => location.reload());
const mode = code ? "setup" : location.pathname === "/signup" ? "signup" : location.pathname === "/forgot" ? "forgot" : "login";
let turnstile = null;

function choosingPassword(label) {
  $("twice").hidden = false;
  $("password-label").textContent = label;
  form.password.autocomplete = "new-password";
  form.password.minLength = 10;
}
function hint(text) {
  $("hint").hidden = false;
  $("hint").textContent = text;
}

if (mode === "setup") {
  history.replaceState(null, "", "/login");
  $("title").textContent = "Choose your password";
  $("send").textContent = "Save and sign in";
  hint("Choose a password you don't use anywhere else. At least 10 characters; a few random words work well.");
  $("who").hidden = true;
  $("links").hidden = true;
  choosingPassword("Password");
} else if (mode === "signup") {
  document.title = "Sign up · Askesis";
  $("title").textContent = "Create your account";
  $("send").textContent = "Create account";
  hint("Pick a username and a password you don't use anywhere else: at least 10 characters. A few random words work well. No email needed.");
  form.username.autocomplete = "username";
  choosingPassword("Password");
  $("terms").hidden = false;
  $("links").innerHTML = 'Already have an account? <a href="/login">Sign in</a>';
  startRobotCheck();
} else if (mode === "forgot") {
  document.title = "Forgot password · Askesis";
  $("title").textContent = "Forgot your password?";
  $("send").textContent = "Set new password";
  hint("Use the recovery code you saved when you signed up. If you don't have one, ask the person who added you for a new setup link.");
  $("code-field").hidden = false;
  form.code.required = true;
  choosingPassword("New password");
  $("links").innerHTML = '<a href="/login">Back to sign in</a>';
}

// Loads Cloudflare's robot check only on the sign-up form.
async function startRobotCheck() {
  const config = await fetch("/api/config").then((r) => r.json()).catch(() => null);
  if (!config?.signup) {
    problem("Sign-up isn't open yet. Check back soon.");
    $("send").disabled = true;
    return;
  }
  window.onTurnstileLoad = () => {
    $("robot").hidden = false;
    turnstile = window.turnstile.render("#robot", { sitekey: config.turnstile, theme: "auto", action: "signup" });
  };
  const script = document.createElement("script");
  script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?onload=onTurnstileLoad&render=explicit";
  script.async = true;
  document.head.append(script);
}

function problem(text) {
  $("problem").hidden = !text;
  $("problem").textContent = text;
}

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

// After sign-up or recovery: the recovery code, shown once, which must be acknowledged before going on.
function showRecovery(username, recovery, first) {
  $("title").textContent = first ? "Welcome to Askesis" : "Your new password is set";
  const box = el("p", { className: "recovery" }, recovery);
  const copy = el("button", { type: "button", textContent: "Copy" });
  copy.addEventListener("click", async () => {
    await navigator.clipboard?.writeText(recovery).catch(() => {});
    copy.textContent = "Copied";
  });
  const tick = el("input", { type: "checkbox" });
  const go = el("a", { className: "button primary", href: "/#today", textContent: "Open Askesis" });
  go.setAttribute("aria-disabled", "true");
  go.addEventListener("click", (e) => { if (!tick.checked) e.preventDefault(); });
  tick.addEventListener("change", () => go.setAttribute("aria-disabled", String(!tick.checked)));
  form.replaceChildren(
    $("title"),
    el("p", { className: "sub" }, `Your username is ${username}. `, first ? "Here is your recovery code." : "Your old recovery code no longer works. Here is your new one."),
    el("div", { className: "recovery-row" }, box, copy),
    el("p", { className: "sub" }, "Askesis has no email for you, so this code is the only way back in if you forget your password. Save it in your password manager or write it down. It won't be shown again."),
    el("label", { className: "saved-it" }, tick, " I've saved my recovery code"),
    el("div", { className: "actions" }, go),
  );
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  problem("");
  if (mode !== "login" && form.password.value !== form.again.value) return problem("Those two passwords don't match.");
  const body = mode === "setup" ? { code, password: form.password.value }
    : mode === "forgot" ? { username: form.username.value, code: form.code.value, password: form.password.value }
    : mode === "signup" ? { username: form.username.value, password: form.password.value, turnstile: turnstile === null ? "" : window.turnstile.getResponse(turnstile) }
    : { username: form.username.value, password: form.password.value };
  const path = { setup: "/api/setup", forgot: "/api/recover", signup: "/api/signup", login: "/api/login" }[mode];
  $("send").disabled = true;
  try {
    const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      if (mode === "signup" && turnstile !== null) window.turnstile.reset(turnstile);
      return problem(data?.error ?? "Something went wrong. Try again.");
    }
    if (mode === "signup" || mode === "forgot") return showRecovery(data.username, data.recovery, mode === "signup");
    if (mode === "setup") {
      $("title").textContent = "You're all set";
      const go = el("a", { className: "button", href: "/", textContent: "Open Askesis" });
      form.replaceChildren($("title"), el("p", { className: "sub" }, `Your username is ${data.username}. You'll need it to sign in on your other devices.`), go);
    } else location.replace("/");
  } catch {
    problem("Can't reach Askesis. Check your connection and try again.");
  } finally {
    $("send")?.removeAttribute("disabled");
  }
});
