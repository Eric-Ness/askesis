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

async function api(path, body) {
  const res = await fetch(path, body === undefined
    ? { cache: "no-store" }
    : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  load(await res.json());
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
  renderNow(now);
  renderGrid(now);
  renderSettings();
}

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
      el("div", { class: "clock", id: "clock" }),
      el("div", { class: "bar" }, el("span", { id: "bar" })),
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

  if (!blockDay) {
    panel.append(
      el("p", { class: "label" }, "Today"),
      el("p", { class: "habit" }, "No block today"),
      el("p", { class: "sub" }, "Start a timer from any habit below if you want one."),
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

function updateClock() {
  const timer = state && state.timer;
  const clock = $("clock");
  if (!timer || !clock) return;
  const ends = new Date(timer.ends).getTime();
  const total = timer.minutes * 60000;
  // While paused, the clock stays at the time left when Pause was pressed.
  const from = timer.paused ? new Date(timer.paused).getTime() : serverNow().getTime();
  const left = Math.max(0, ends - from);
  const mins = Math.floor(left / 60000);
  const secs = Math.floor((left % 60000) / 1000);
  clock.textContent = `${mins}:${String(secs).padStart(2, "0")}`;
  $("bar").style.width = `${100 - (left / total) * 100}%`;
  document.title = `${timer.paused ? "Paused · " : ""}${clock.textContent} · ${timer.habit}`;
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
  $("week-label").textContent = weekOffset === 0 ? "This week"
    : `${monday.toLocaleDateString(undefined, { month: "short", day: "numeric" })} to ${sunday.toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;

  const head = el("tr", {}, el("th", { scope: "col" }, ""),
    ...days.map((d, i) => el("th", { scope: "col", class: dateKey(d) === todayKey ? "today-col" : "" },
      DAY_NAMES[i], el("span", { class: "date" }, String(d.getDate())))));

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
    })));

  $("grid").replaceChildren(el("thead", {}, head), el("tbody", {}, ...rows));
}

function renderSettings() {
  const form = $("settings-form");
  if (form.contains(document.activeElement) || form.dataset.filled) return;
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
  delete form.dataset.filled;
  renderSettings();
  $("saved").hidden = false;
  setTimeout(() => { $("saved").hidden = true; }, 2000);
});

$("prev-week").addEventListener("click", () => { weekOffset -= 1; render(); });
$("next-week").addEventListener("click", () => { weekOffset += 1; render(); });
$("this-week").addEventListener("click", () => { weekOffset = 0; render(); });

setInterval(updateClock, 1000);
setInterval(() => api("/api/state").catch(() => {}), 15000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) api("/api/state").catch(() => {}); });
api("/api/state");
