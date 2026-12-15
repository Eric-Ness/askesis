// The login page, and the page a setup link opens to choose a password.
const $ = (id) => document.getElementById(id);
const form = $("login");
// A setup link carries its code after the #, which browsers never send to the server on their own.
const code = location.hash.slice(1);
// Pasting a setup link into a tab already on this page only changes the #, so start over to read it.
window.addEventListener("hashchange", () => location.reload());
if (code) {
  history.replaceState(null, "", "/login");
  $("title").textContent = "Choose your password";
  $("send").textContent = "Save and sign in";
  $("hint").hidden = false;
  $("who").hidden = true;
  $("twice").hidden = false;
  form.password.autocomplete = "new-password";
  form.password.minLength = 10;
}

function problem(text) {
  $("problem").hidden = !text;
  $("problem").textContent = text;
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  problem("");
  if (code && form.password.value !== form.again.value) return problem("Those two don't match.");
  $("send").disabled = true;
  try {
    const body = code ? { code, password: form.password.value } : { username: form.username.value, password: form.password.value };
    const res = await fetch(code ? "/api/setup" : "/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => null);
    if (!res.ok) return problem(data?.error ?? "Something went wrong. Try again.");
    if (code) {
      $("title").textContent = "You're all set";
      const note = document.createElement("p");
      note.className = "sub";
      note.textContent = `Your username is ${data.username}. You'll need it to sign in on your other devices.`;
      const go = document.createElement("a");
      go.className = "button";
      go.href = "/";
      go.textContent = "Open Askesis";
      form.replaceChildren($("title"), note, go);
    } else location.replace("/");
  } catch {
    problem("Can't reach Askesis. Check your connection and try again.");
  } finally {
    $("send")?.removeAttribute("disabled");
  }
});
