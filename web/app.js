const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

let state = null;
let clockOffset = 0; // server time minus browser time, in ms
let weekOffset = 0;
let chimed = null;

const $ = (id) => document.getElementById(id);

function dateKey(d) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function serverNow() {
  return new Date(Date.now() + clockOffset);
}

function mondayOf(d) {
  const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  return monday;
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (value !== false && value != null) node.setAttribute(key, value === true ? "" : value);
  }
  node.append(...children.filter((c) => c != null));
  return node;
}

// Calls the API and returns its JSON. Problems the server explains (a duplicate habit name,
// say) show in the banner at the top; the promise then rejects.
async function request(path, body) {
  const res = await fetch(path, body === undefined
    ? { cache: "no-store" }
    : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (res.status === 401) {
    location.replace("/login");
    throw new Error("signed out");
  }
  const payload = await res.json().catch(() => null);
  if (!res.ok) {
    showError(payload?.error ?? `Something went wrong (${res.status}). Try again.`);
    throw new Error(`${path}: ${res.status}`);
  }
  showError(null);
  return payload;
}

// Same, for calls that return the tracker state.
async function api(path, body) {
  load(await request(path, body));
}

function showError(message) {
  $("error").hidden = !message;
  $("error").textContent = message ?? "";
}

function load(next) {
  state = next;
  clockOffset = new Date(state.now).getTime() - Date.now();
  render();
}

function minutesFor(habit) {
  const item = state.settings.block.find((b) => b.habit === habit);
  return item ? item.minutes : state.settings.default_minutes;
}

function dayRecord(key) {
  return state.days[key] || { done: [], skipped: [] };
}

function render() {
  const now = serverNow();
  $("today").textContent = now.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
  if (state.me) {
    $("account-line").hidden = false;
    $("me").textContent = state.me.username ?? state.me.email;
  }
  const today = dayRecord(dateKey(now));
  $("nav-today").textContent = `${state.habits.filter((h) => today.done.includes(h)).length}/${state.habits.length}`;
  $("nav-habits").textContent = String(state.habits.length);
  $("nav-block").textContent = state.settings.block.length ? state.settings.block_start : "";
  renderNow(now);
  renderChecklist(now);
  renderGrid(now);
  renderSettings();
  renderHabits();
  renderChip();
  renderFocus(now);
}

// ---------- Pages ----------

const VIEWS = { today: "Today", week: "This week", habits: "Habits", block: "Daily block", notifications: "Notifications", account: "Account", people: "People" };

function showView() {
  let view = location.hash.slice(1);
  const allowed = (v) => v in VIEWS && !document.querySelector(`[data-view="${v}"]`)?.closest("li")?.hidden;
  if (!allowed(view)) view = "week";
  document.querySelectorAll("section.view").forEach((section) => { section.hidden = section.dataset.view !== view; });
  document.querySelectorAll("#nav a").forEach((a) => {
    if (a.dataset.view === view) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });
  $("view-title").textContent = VIEWS[view];
  // Habits and the block editor share the list of habits, so refill the form when it comes back into view.
  if (view === "block" && state && !$("settings-form").contains(document.activeElement)) {
    delete $("settings-form").dataset.filled;
    renderSettings();
  }
}
window.addEventListener("hashchange", showView);

// ---------- Today ----------

const minutesOfDay = (hhmm) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };

function renderChecklist(now) {
  const { settings } = state;
  const key = dateKey(now);
  const today = dayRecord(key);
  const blockDay = settings.block_days.includes((now.getDay() + 6) % 7);
  const mark = (done) => el("span", { class: `tick${done ? " on" : ""}`, "aria-hidden": "true" }, done ? "✓" : "");
  const toggle = (habit) => () => api("/api/toggle", { habit, date: key });

  let at = minutesOfDay(settings.block_start);
  const blockRows = settings.block.map((item) => {
    const from = at;
    at += item.minutes;
    const done = today.done.includes(item.habit);
    const skipped = !done && today.skipped.includes(item.habit);
    const running = state.timer?.habit === item.habit;
    const when = done ? "Done" : running ? (state.timer.paused ? "Paused" : "Timer running") : skipped ? "Skipped today" : `${clockText(from)} to ${clockText(at)}`;
    return el("li", { class: "check-row" },
      el("button", { type: "button", class: "tick-button", "aria-pressed": String(done), "aria-label": `${item.habit}: ${done ? "done" : "not done"}`, onclick: toggle(item.habit) }, mark(done)),
      el("div", { class: "check-text" }, el("strong", {}, item.habit), el("span", { class: "hint" }, when)),
      done || running ? null : el("button", {
        type: "button", class: state.next === item.habit && !state.timer ? "primary" : "",
        onclick: () => api("/api/timer/start", { habit: item.habit }),
      }, `Start ${item.minutes} min`));
  });

  const inBlock = new Set(settings.block.map((b) => b.habit));
  const tiles = state.habits.filter((h) => !inBlock.has(h)).map((habit) => {
    const done = today.done.includes(habit);
    return el("button", { type: "button", class: `tile${done ? " on" : ""}`, "aria-pressed": String(done), onclick: toggle(habit) }, mark(done), habit);
  });

  $("checklist").replaceChildren(
    settings.block.length ? el("section", { class: "card" },
      el("h2", {}, blockDay ? `Daily block, ${settings.block_start} to ${clockText(at)}` : "Daily block (not on today)"),
      el("ol", { class: "check-list" }, ...blockRows)) : null,
    tiles.length ? el("section", { class: "card" },
      el("h2", {}, settings.block.length ? "Anytime today" : "Today"),
      el("div", { class: "tiles" }, ...tiles)) : null,
  );
}

// ---------- Timer: header chip and Focus mode ----------

let focusClosedFor = null; // the timer whose Focus mode was closed, so it stays closed for that timer

function timerButtons(timer, cls = "") {
  return [
    timer.paused
      ? el("button", { type: "button", class: `primary ${cls}`, onclick: () => api("/api/timer/resume", {}) }, "Resume")
      : el("button", { type: "button", class: `primary ${cls}`, onclick: () => api("/api/timer/pause", {}) }, "Pause"),
    el("button", { type: "button", class: `quiet ${cls}`, title: "Ends the timer without checking the habit off", onclick: () => api("/api/timer/stop", {}) }, "Stop"),
  ];
}

function renderChip() {
  const chip = $("chip");
  const { timer } = state;
  chip.hidden = !timer;
  if (!timer) return chip.replaceChildren();
  chip.replaceChildren(
    el("button", { type: "button", class: "chip-open", title: "Open Focus mode", onclick: () => { focusClosedFor = null; renderFocus(serverNow()); } },
      el("strong", {}, timer.habit), el("span", { class: "js-clock" })),
    ...timerButtons(timer, "small"),
  );
  updateClock();
}

function renderFocus(now) {
  const { timer, settings } = state;
  const focus = $("focus");
  const open = Boolean(timer) && focusClosedFor !== timer.started;
  if (focus.hidden === !open && !open) return;
  const opening = open && focus.hidden;
  focus.hidden = !open;
  document.body.classList.toggle("focusing", open);
  if (!open) return;
  // Keyboard focus goes to Pause when Focus mode opens, and stays on its buttons when they're redrawn.
  const hadFocus = opening || focus.contains(document.activeElement);
  const today = dayRecord(dateKey(now));
  const inBlock = settings.block.some((b) => b.habit === timer.habit);
  $("focus-steps").replaceChildren(...(inBlock ? settings.block.map((item) => {
    const done = today.done.includes(item.habit);
    const current = item.habit === timer.habit;
    return el("li", { class: current ? "current" : done ? "done" : "" }, done ? `✓ ${item.habit}` : item.habit);
  }) : []));
  $("focus-label").textContent = timer.paused ? "Paused" : "Now";
  $("focus-habit").textContent = timer.habit;
  $("focus-of").textContent = `of ${timer.minutes} minutes`;
  $("focus-actions").replaceChildren(...timerButtons(timer));
  if (hadFocus) $("focus-actions").querySelector("button").focus();
  const later = inBlock ? settings.block.slice(settings.block.findIndex((b) => b.habit === timer.habit) + 1).find((b) => !today.done.includes(b.habit)) : null;
  $("focus-next").textContent = timer.paused ? "The time left is saved until midnight."
    : later ? `Next: ${later.habit}, ${later.minutes} minutes.` : "When the timer ends, it's checked off.";
  updateClock();
}

$("focus-leave").addEventListener("click", () => {
  focusClosedFor = state.timer?.started ?? null;
  renderFocus(serverNow());
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !$("focus").hidden) $("focus-leave").click();
});

function renderNow(now) {
  const panel = $("now");
  panel.replaceChildren();
  const { settings, timer } = state;

  if (timer) {
    const paused = Boolean(timer.paused);
    panel.classList.toggle("paused", paused);
    panel.append(
      el("p", { class: "label" }, paused ? "Paused" : "Focus"),
      el("p", { class: "habit" }, timer.habit),
      el("div", { class: "clock js-clock" }),
      el("div", { class: "bar" }, el("span", { class: "js-bar" })),
      el("p", { class: "sub" }, paused
        ? "The time left is saved until midnight. Resume when you're back."
        : "When the timer ends, it's checked off."),
      el("div", { class: "actions" },
        paused
          ? el("button", { type: "button", class: "primary", onclick: () => api("/api/timer/resume", {}) }, "Resume")
          : el("button", { type: "button", onclick: () => api("/api/timer/pause", {}) }, "Pause"),
        el("button", {
          type: "button", class: "quiet", title: "Ends the timer without checking the habit off",
          onclick: () => api("/api/timer/stop", {}),
        }, "Stop timer")),
    );
    updateClock();
    return;
  }
  panel.classList.remove("paused");

  const blockDay = settings.block_days.includes((now.getDay() + 6) % 7);
  const today = dayRecord(dateKey(now));
  const steps = settings.block.map((item, i) => {
    const done = today.done.includes(item.habit);
    const skipped = today.skipped.includes(item.habit);
    return `${i ? " → " : ""}${item.habit}${done ? " ✓" : skipped ? " (skipped)" : ""}`;
  }).join("");

  if (!settings.block.length) {
    panel.append(
      el("p", { class: "label" }, "Today"),
      el("p", { class: "habit" }, "No daily block yet"),
      el("p", { class: "sub" }, "Open Daily block and add the habits you want nudges for. Until then, tick habits off below."),
    );
    return;
  }

  if (!blockDay) {
    panel.append(
      el("p", { class: "label" }, "Today"),
      el("p", { class: "habit" }, "No block today"),
      el("p", { class: "sub" }, "Tick off habits below as you do them."),
    );
    return;
  }

  if (!state.next) {
    panel.append(
      el("p", { class: "label" }, "Today's block"),
      el("p", { class: "habit" }, "Block finished"),
      el("p", { class: "sub" }, steps),
    );
    return;
  }

  const [h, m] = settings.block_start.split(":").map(Number);
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m);
  const minutes = minutesFor(state.next);
  panel.append(
    el("p", { class: "label" }, now < start ? `Block starts at ${settings.block_start}` : "Up next"),
    el("p", { class: "habit" }, state.next),
    el("p", { class: "sub" }, steps),
    el("div", { class: "actions" },
      el("button", { type: "button", class: "primary", onclick: () => api("/api/timer/start", { habit: state.next }) },
        `Start ${minutes} min`),
      el("button", { type: "button", onclick: () => api("/api/skip", { habit: state.next }) }, "Skip today")),
  );
}

const RING = 2 * Math.PI * 132;

function updateClock() {
  const timer = state && state.timer;
  if (!timer) { document.title = "Askesis"; return; }
  const ends = new Date(timer.ends).getTime();
  const total = timer.minutes * 60000;
  // While paused, the clock stays at the time left when Pause was pressed.
  const from = timer.paused ? new Date(timer.paused).getTime() : serverNow().getTime();
  const left = Math.max(0, ends - from);
  const mins = Math.floor(left / 60000);
  const secs = Math.floor((left % 60000) / 1000);
  const text = `${mins}:${String(secs).padStart(2, "0")}`;
  document.querySelectorAll(".js-clock").forEach((node) => { node.textContent = text; });
  document.querySelectorAll(".js-bar").forEach((node) => { node.style.width = `${100 - (left / total) * 100}%`; });
  $("focus-ring").style.strokeDasharray = `${RING}`;
  $("focus-ring").style.strokeDashoffset = `${RING * (left / total)}`;
  document.title = `${timer.paused ? "Paused · " : ""}${text} · ${timer.habit}`;
  if (!timer.paused && left === 0 && chimed !== timer.ends) {
    chimed = timer.ends;
    chime();
    setTimeout(() => api("/api/state"), 6000);
  }
}

function chime() {
  try {
    const ctx = new AudioContext();
    [660, 880].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.15, ctx.currentTime + i * 0.25);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.25 + 0.6);
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + i * 0.25);
      osc.stop(ctx.currentTime + i * 0.25 + 0.6);
    });
  } catch {
    // Sound is a bonus; the notification still arrives.
  }
}

function renderGrid(now) {
  const monday = mondayOf(now);
  monday.setDate(monday.getDate() + weekOffset * 7);
  const days = DAY_NAMES.map((_, i) => {
    const d = new Date(monday);
    d.setDate(monday.getDate() + i);
    return d;
  });
  const todayKey = dateKey(now);
  const blockHabits = new Set(state.settings.block.map((b) => b.habit));

  const sunday = days[6];
  // The page title already says "This week", so the grid's own heading gives the dates.
  $("week-label").textContent = `${monday.toLocaleDateString(undefined, { month: "short", day: "numeric" })} to ${sunday.toLocaleDateString(undefined, { month: "short", day: "numeric" })}${weekOffset === 0 ? "" : weekOffset < 0 ? " (earlier)" : " (ahead)"}`;

  const head = el("tr", {}, el("th", { scope: "col" }, ""),
    ...days.map((d, i) => el("th", { scope: "col", class: dateKey(d) === todayKey ? "today-col" : "" },
      DAY_NAMES[i], el("span", { class: "date" }, String(d.getDate())))),
    el("th", { scope: "col", class: "week-col" }, "Week"));

  const rows = state.habits.map((habit) => el("tr", {},
    el("th", { scope: "row" },
      el("div", { class: "row-head" },
        el("span", {}, habit, blockHabits.has(habit) ? el("span", { class: "block-tag", title: "In your focus block" }, "●") : null),
        el("button", {
          type: "button", class: "play", title: `Start a ${minutesFor(habit)}-minute timer`,
          "aria-label": `Start ${habit} timer`, onclick: () => api("/api/timer/start", { habit }),
        }, `▶ ${minutesFor(habit)}`))),
    ...days.map((d) => {
      const key = dateKey(d);
      const record = dayRecord(key);
      const done = record.done.includes(habit);
      const skipped = !done && record.skipped.includes(habit);
      return el("td", { class: key === todayKey ? "today-col" : "" },
        el("button", {
          type: "button", class: `cell${skipped ? " skipped" : ""}`,
          "aria-pressed": done ? "true" : "false",
          "aria-label": `${habit}, ${d.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}`,
          onclick: () => api("/api/toggle", { habit, date: key }),
        }, done ? "✕" : skipped ? "skip" : ""));
    }),
    (() => {
      const count = days.filter((d) => dayRecord(dateKey(d)).done.includes(habit)).length;
      return el("td", { class: "week-col" },
        el("div", { class: "progress" }, el("div", { class: "bar" }, el("span", { style: `width: ${count / 7 * 100}%` })), el("span", { class: "hint" }, `${count}/7`)));
    })()));

  $("grid").replaceChildren(el("thead", {}, head), el("tbody", {}, ...rows));
}

// `saved` refills the form even while the Save button has the focus, so a later refresh has no reason to.
function renderSettings(saved = false) {
  const form = $("settings-form");
  if (!saved && (form.contains(document.activeElement) || form.dataset.filled)) return;
  const s = state.settings;
  form.block_start.value = s.block_start;
  form.nudge_until.value = s.nudge_until;
  form.reminders.value = s.reminders;
  form.reminder_minutes.value = s.reminder_minutes;
  form.default_minutes.value = s.default_minutes;
  form.sound.checked = s.sound !== false;
  // Only the Cloudflare version has a time zone; the local one uses the PC's clock.
  if (s.timezone) {
    $("timezone-field").hidden = false;
    form.timezone.value = s.timezone;
    if (!$("timezones").children.length && Intl.supportedValuesOf) {
      $("timezones").replaceChildren(...Intl.supportedValuesOf("timeZone").map((tz) => el("option", { value: tz })));
    }
  }
  $("days-field").replaceChildren(...DAY_NAMES.map((name, i) =>
    el("label", {}, el("input", { type: "checkbox", name: "day", value: i, checked: s.block_days.includes(i) }), name)));
  draftBlock = s.block.map((item) => ({ ...item }));
  renderBlockEditor();
  form.dataset.filled = "1";
}

// The block being edited. It's only saved when the form is.
let draftBlock = [];

const clockText = (minutes) =>
  `${String(Math.floor(minutes / 60) % 24).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

function blockTimes() {
  const [h, m] = ($("settings-form").block_start.value || state.settings.block_start).split(":").map(Number);
  let at = h * 60 + m;
  const slots = draftBlock.map((item) => {
    const from = at;
    at += item.minutes || 0;
    return `${clockText(from)} to ${clockText(at)}`;
  });
  return { slots, end: clockText(at) };
}

function updateBlockTimes() {
  const { slots, end } = blockTimes();
  $("block-field").querySelectorAll(".block-time").forEach((node, i) => { node.textContent = slots[i]; });
  const summary = $("block-end");
  if (summary) summary.textContent = draftBlock.length ? `The block ends at ${end}.` : "No habits in the block, so no nudges.";
}

function moveBlockItem(index, step) {
  const [item] = draftBlock.splice(index, 1);
  draftBlock.splice(index + step, 0, item);
  renderBlockEditor();
  // Keep focus on the same arrow so the item can be moved again with the keyboard.
  const target = $("block-field").querySelector(`[data-move="${index + step}:${step}"]`);
  (target && !target.disabled ? target : $("block-field").querySelector(`[data-row="${index + step}"] input`))?.focus();
}

function renderBlockEditor() {
  const { slots } = blockTimes();
  const rows = draftBlock.map((item, i) => el("li", { class: "block-row", "data-row": i },
    el("span", { class: "block-order" }, String(i + 1)),
    el("span", { class: "block-habit" }, item.habit),
    el("span", { class: "block-time" }, slots[i]),
    el("label", { class: "block-minutes" },
      el("input", {
        type: "number", min: 1, max: 180, value: item.minutes, required: true, "aria-label": `${item.habit} minutes`,
        oninput: (event) => { item.minutes = Number(event.target.value); updateBlockTimes(); },
      }),
      "min"),
    el("div", { class: "block-actions" },
      el("button", {
        type: "button", class: "icon", "data-move": `${i}:-1`, disabled: i === 0,
        "aria-label": `Move ${item.habit} earlier`, onclick: () => moveBlockItem(i, -1),
      }, "↑"),
      el("button", {
        type: "button", class: "icon", "data-move": `${i}:1`, disabled: i === draftBlock.length - 1,
        "aria-label": `Move ${item.habit} later`, onclick: () => moveBlockItem(i, 1),
      }, "↓"),
      el("button", {
        type: "button", class: "icon remove", "aria-label": `Remove ${item.habit} from the block`,
        onclick: () => { draftBlock.splice(i, 1); renderBlockEditor(); $("add-habit")?.focus(); },
      }, "✕"))));

  const available = state.habits.filter((habit) => !draftBlock.some((item) => item.habit === habit));
  const adder = available.length ? el("div", { class: "block-add" },
    el("select", { id: "add-habit", "aria-label": "Habit to add" }, ...available.map((habit) => el("option", { value: habit }, habit))),
    el("input", { type: "number", id: "add-minutes", min: 1, max: 180, value: state.settings.default_minutes, "aria-label": "Minutes for the added habit" }),
    el("span", { class: "unit" }, "min"),
    el("button", {
      type: "button",
      onclick: () => {
        const minutes = Number($("add-minutes").value);
        draftBlock.push({ habit: $("add-habit").value, minutes: minutes >= 1 && minutes <= 180 ? minutes : state.settings.default_minutes });
        renderBlockEditor();
        $("add-habit")?.focus();
      },
    }, "Add to block")) : null;

  $("block-field").replaceChildren(
    el("ol", { class: "block-list" }, ...rows),
    el("p", { class: "hint", id: "block-end" }),
    adder,
  );
  updateBlockTimes();
}

$("settings-form").block_start.addEventListener("input", updateBlockTimes);

$("settings-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  await api("/api/settings", {
    block_start: form.block_start.value,
    nudge_until: form.nudge_until.value,
    reminders: Number(form.reminders.value),
    reminder_minutes: Number(form.reminder_minutes.value),
    default_minutes: Number(form.default_minutes.value),
    sound: form.sound.checked,
    ...(state.settings.timezone ? { timezone: form.timezone.value.trim() } : {}),
    block_days: [...form.querySelectorAll('input[name="day"]:checked')].map((c) => Number(c.value)),
    block: draftBlock.map(({ habit, minutes }) => ({ habit, minutes })),
  });
  renderSettings(true);
  $("saved").hidden = false;
  setTimeout(() => { $("saved").hidden = true; }, 2000);
});

// ---------- Your habits ----------

function renderHabits() {
  const list = $("habit-list");
  // Don't redraw under someone who is typing a new name.
  if (list.contains(document.activeElement) && document.activeElement.tagName === "INPUT") return;
  list.replaceChildren(...state.habits.map((habit, i) => el("li", { class: "block-row habit-row", "data-habit": habit },
    el("span", { class: "block-order" }, String(i + 1)),
    el("input", {
      type: "text", value: habit, maxlength: 40, "aria-label": `Rename ${habit}`, class: "habit-name",
      onchange: (event) => editHabits("rename", { habit, name: event.target.value }),
      onkeydown: (event) => { if (event.key === "Enter") event.target.blur(); },
    }),
    el("div", { class: "block-actions" },
      el("button", {
        type: "button", class: "icon", disabled: i === 0, "aria-label": `Move ${habit} up`,
        onclick: () => editHabits("move", { habit, step: -1 }, `[data-habit="${CSS.escape(habit)}"] [aria-label^="Move"]`),
      }, "↑"),
      el("button", {
        type: "button", class: "icon", disabled: i === state.habits.length - 1, "aria-label": `Move ${habit} down`,
        onclick: () => editHabits("move", { habit, step: 1 }, `[data-habit="${CSS.escape(habit)}"] [aria-label$="down"]`),
      }, "↓"),
      el("button", {
        type: "button", class: "icon remove", "aria-label": `Remove ${habit}`,
        onclick: () => {
          if (window.confirm(`Remove "${habit}"? It leaves your tracker and daily block. Its past check marks are kept.`)) {
            editHabits("remove", { habit });
          }
        },
      }, "✕")))));
}

async function editHabits(action, body, refocus) {
  try {
    await api(`/api/habits/${action}`, body);
  } catch {
    renderHabits();
    return;
  }
  // The block editor lists habits too, so refill it.
  delete $("settings-form").dataset.filled;
  renderSettings();
  if (!refocus) return;
  // At the top or bottom of the list that arrow is off, so use the row's other one.
  const target = document.querySelector(refocus);
  (target?.disabled ? target.parentElement.querySelector("button:not(:disabled)") : target)?.focus();
}

$("add-habit-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = event.target.name;
  await editHabits("add", { name: input.value });
  if ($("error").hidden) input.value = "";
  input.focus();
});

// ---------- Notifications and devices ----------

let account = null;

const pushSupported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const installed = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;

function deviceLabel() {
  const ua = navigator.userAgent;
  const device = isIos ? (/iPad/.test(ua) || navigator.maxTouchPoints > 1 && /Mac/.test(ua) ? "iPad" : "iPhone")
    : /Android/.test(ua) ? "Android phone" : /Mac/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows PC" : "Computer";
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "browser";
  return installed ? `${device} (home screen app)` : `${device}, ${browser}`;
}

function keyBytes(base64url) {
  const base64 = base64url.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4)), (c) => c.charCodeAt(0));
}

async function thisSubscription() {
  if (!pushSupported) return null;
  const registration = await navigator.serviceWorker.ready;
  return registration.pushManager.getSubscription();
}

async function loadAccount() {
  try {
    const res = await fetch("/api/account", { cache: "no-store" });
    if (!res.ok) return; // The local version has no accounts.
    account = await res.json();
  } catch {
    return;
  }
  $("nav-notify-item").hidden = false;
  $("nav-people-item").hidden = !account.admin;
  $("nav-account-item").hidden = false;
  $("delete-account").hidden = account.admin;
  $("password-form").username.value = account.username ?? "";
  showView();
  await renderNotify();
  if (account.admin) loadPeople();
}

// On a Mac or Linux computer, Askesis works best as its own app. Safari's Dock app even gets notifications
// with Safari closed. Shown only in a browser tab, not once Askesis is already installed.
function installTip() {
  const ua = navigator.userAgent;
  const mac = /Macintosh/.test(ua) && !isIos;
  const linux = /Linux/.test(ua) && !/Android/.test(ua);
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "";
  if (installed) return "";
  if (mac && browser === "Safari") {
    return "Make Askesis its own app: in Safari's menu bar choose File, then Add to Dock. Open it from the Dock and turn on notifications there. They then arrive even when Safari is closed.";
  }
  if (mac) return "Tip: open askesisapp.org in Safari and choose File, then Add to Dock. Askesis becomes its own app, and its notifications arrive even when no browser is open.";
  if (linux && (browser === "Chrome" || browser === "Edge")) {
    return `Make Askesis its own app: click the install icon at the right of the address bar, or open ${browser}'s menu and choose Install. Notifications arrive while ${browser} is running.`;
  }
  return "";
}

async function renderNotify() {
  const tip = installTip();
  $("install-tip").hidden = !tip;
  $("install-tip").textContent = tip;
  const subscription = await thisSubscription().catch(() => null);
  const status = $("push-status");
  const actions = $("push-actions");
  actions.replaceChildren();

  if (!pushSupported) {
    status.textContent = isIos && !installed
      ? "On an iPhone or iPad, notifications only work from the home screen app. In Safari, tap the Share button, then Add to Home Screen. Open Askesis from your home screen and come back here."
      : "This browser can't receive notifications. Try Chrome, Edge, Firefox or Safari.";
  } else if (Notification.permission === "denied") {
    status.textContent = "Notifications are blocked for this site. Allow them in your browser's site settings, then reload.";
  } else if (subscription && account.push.some((p) => p.endpoint === subscription.endpoint)) {
    status.textContent = "Notifications are on for this device.";
    actions.append(el("button", { type: "button", onclick: turnOffPush }, "Turn off on this device"));
  } else {
    status.textContent = isIos
      ? "Turn on notifications to get nudges on this phone, even when Askesis is closed."
      : "Turn on notifications to get nudges from this browser, even when the tab is closed.";
    actions.append(el("button", { type: "button", class: "primary", onclick: turnOnPush }, "Turn on notifications"));
  }

  const rows = [
    ...account.push.map((p) => ({
      label: `${p.label || "Browser"}${subscription?.endpoint === p.endpoint ? " (this device)" : ""}`,
      detail: p.origin ? `Notifications since ${new Date(p.created).toLocaleDateString()}`
        : "Set up at the old address, akesisapp.com. Open askesisapp.org on that device and turn notifications on there; this entry then goes away.",
      remove: () => request("/api/push/remove", { id: p.id }),
    })),
    ...account.devices.map((d) => ({
      label: `${d.name} (Windows app)`,
      detail: d.last_seen ? `Last checked in ${new Date(d.last_seen).toLocaleString()}` : "Not connected yet",
      remove: () => request("/api/devices/remove", { id: d.id }),
    })),
  ];
  $("device-list").replaceChildren(...(rows.length ? rows.map((row) => el("li", {},
    el("div", {}, el("strong", {}, row.label), el("span", { class: "hint" }, row.detail)),
    el("button", {
      type: "button", class: "quiet",
      onclick: async () => {
        if (!window.confirm(`Stop notifications to ${row.label}?`)) return;
        account = (await row.remove()).account;
        renderNotify();
      },
    }, "Remove"))) : [el("li", { class: "hint" }, "No devices get notifications yet.")]));
}

async function turnOnPush() {
  if (!account.vapid_public_key) return showError("Notifications aren't set up on the server yet.");
  if (await Notification.requestPermission() !== "granted") return renderNotify();
  const registration = await navigator.serviceWorker.ready;
  try {
    const subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true, applicationServerKey: keyBytes(account.vapid_public_key),
    });
    account = (await request("/api/push/subscribe", { ...subscription.toJSON(), label: deviceLabel() })).account;
  } catch (error) {
    if (!$("error").hidden) return;
    showError(`Couldn't turn on notifications: ${error.message}`);
  }
  renderNotify();
}

async function turnOffPush() {
  const subscription = await thisSubscription();
  if (subscription) {
    account = (await request("/api/push/remove", { endpoint: subscription.endpoint })).account;
    await subscription.unsubscribe();
  }
  renderNotify();
}

$("test-notify").addEventListener("click", async () => {
  await request("/api/notify/test", {});
  $("test-sent").hidden = false;
  setTimeout(() => { $("test-sent").hidden = true; }, 3000);
});

$("add-device-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const result = await request("/api/devices/add", { name: event.target.name.value });
  account = result.account;
  event.target.reset();
  const box = $("new-key");
  box.hidden = false;
  box.replaceChildren(
    el("p", {}, el("strong", {}, "Your key for this PC. Copy it now; it won't be shown again.")),
    el("code", { class: "key" }, result.key),
    el("div", { class: "actions" },
      el("button", {
        type: "button",
        onclick: async (e) => { await navigator.clipboard.writeText(result.key); e.target.textContent = "Copied"; },
      }, "Copy key"),
      el("button", { type: "button", class: "quiet", onclick: () => { box.hidden = true; box.replaceChildren(); } }, "Done")),
    el("p", { class: "hint" }, "On that PC, open the Askesis app (", el("a", { href: "/public/download/Askesis.exe", download: true }, "download it"),
      ") and paste the key when it asks. Running it from source instead? In the askesis folder, run ",
      el("code", {}, ".venv\\Scripts\\python -m askesis.connect"), "."),
  );
  renderNotify();
});

// ---------- People (admin) ----------

async function loadPeople() {
  renderPeople(await request("/api/admin/users"));
}

// Shows a fresh setup link once, to copy and send.
function showLink(result) {
  const box = $("new-link");
  box.hidden = !result.link;
  if (!result.link) return;
  box.replaceChildren(
    el("p", {}, el("strong", {}, `Setup link for ${result.for}. Send it privately; it works once, for 3 days.`)),
    el("code", { class: "key" }, result.link),
    el("div", { class: "actions" },
      el("button", {
        type: "button",
        onclick: async (e) => { try { await navigator.clipboard.writeText(result.link); e.target.textContent = "Copied"; } catch { e.target.textContent = "Select and copy it"; } },
      }, "Copy link"),
      el("button", { type: "button", class: "quiet", onclick: () => { box.hidden = true; box.replaceChildren(); } }, "Done")),
  );
}

function renderPeople(result) {
  showLink(result);
  $("people-list").replaceChildren(...result.users.map((u) => {
    const name = u.username ?? u.key;
    const status = !u.username ? "Needs a username: run tools/setup-link.mjs for this account"
      : !u.ready ? "Hasn't used their setup link yet"
        : `${u.admin ? "Admin. " : ""}${u.last_seen ? `Last here ${new Date(u.last_seen).toLocaleDateString()}` : "Set up"}`;
    return el("li", {},
      el("div", {}, el("strong", {}, name), el("span", { class: "hint" }, status)),
      el("div", { class: "actions" },
        u.username ? el("button", {
          type: "button", class: "quiet",
          onclick: async () => {
            const what = u.ready ? `Make a new setup link for ${name}? Their current password stops working once they use it, and their devices are signed out.` : `Make a new setup link for ${name}? The old one stops working.`;
            if (window.confirm(what)) renderPeople(await request("/api/admin/link", { key: u.key }));
          },
        }, "New setup link") : null,
        u.admin ? null : el("button", {
          type: "button", class: "quiet",
          onclick: async () => {
            if (window.confirm(`Remove ${name}? Their account and all their tracker data are deleted.`)) renderPeople(await request("/api/admin/remove", { key: u.key }));
          },
        }, "Remove")));
  }));
}

$("invite-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  renderPeople(await request("/api/admin/add", { username: event.target.username.value }));
  event.target.reset();
});

// ---------- Account ----------

$("password-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  if (form.password.value !== form.again.value) return showError("Those two new passwords don't match.");
  await request("/api/account/password", { current: form.current.value, password: form.password.value });
  form.reset();
  form.username.value = account.username ?? "";
  $("password-saved").hidden = false;
  setTimeout(() => { $("password-saved").hidden = true; }, 6000);
});

$("recovery-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const { recovery } = await request("/api/account/recovery", { password: event.target.password.value });
  event.target.reset();
  const box = $("new-recovery");
  box.hidden = false;
  box.replaceChildren(
    el("p", {}, el("strong", {}, "Your new recovery code. Save it now; it won't be shown again.")),
    el("code", { class: "key" }, recovery),
    el("div", { class: "actions" },
      el("button", { type: "button", onclick: async (e) => { await navigator.clipboard.writeText(recovery); e.target.textContent = "Copied"; } }, "Copy code"),
      el("button", { type: "button", class: "quiet", onclick: () => { box.hidden = true; box.replaceChildren(); } }, "Done")),
  );
});

$("delete-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!confirm("Delete your Askesis account and everything in it? This can't be undone.")) return;
  await request("/api/account/delete", { password: event.target.password.value });
  location.replace("/");
});

$("sign-out").addEventListener("click", async () => {
  await request("/api/logout", {}).catch(() => {});
  location.replace("/login");
});

if (pushSupported) navigator.serviceWorker.register("/sw.js").catch(() => {});
loadAccount();

$("prev-week").addEventListener("click", () => { weekOffset -= 1; render(); });
$("next-week").addEventListener("click", () => { weekOffset += 1; render(); });
$("this-week").addEventListener("click", () => { weekOffset = 0; render(); });

setInterval(updateClock, 1000);
setInterval(() => api("/api/state").catch(() => {}), 15000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) api("/api/state").catch(() => {}); });
showView();
api("/api/state");
