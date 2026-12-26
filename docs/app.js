import * as P from "./protocol.js";
import { LANGS, pickLang, translate } from "./i18n.js";
import { load as loadEffects, Player, paint as paintPicture, glow } from "./effects.js";
import { parse, format } from "./route.js";
import { W, place as spot, put } from "./photo.js";
import * as F from "./flash.js";
import * as A from "./air.js";
import * as B from "./bluetooth.js";
import { Steady } from "./steady.js";
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter((k) => k !== null && k !== undefined && k !== false)); return n; };
const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private window */ } } };
for (const k of ["mini60he-last-good", "mini60he-light"]) try { localStorage.removeItem(k); } catch { /* left by older versions of this page */ }
const G = P.GAME, mm = (v) => (v / 100).toFixed(2), TRAVEL = 340;

let lang = LANGS[store.get("lang")] ? store.get("lang") : pickLang(navigator.languages || [navigator.language || "en"]);
const t = (key, vars) => translate(lang, key, vars);
const why = (e) => e.code ? t(e.code, e.vars) : e.message;

let kb = null, demo = false, saved = null, draft = null, info = null, busy = false;
let page = "keys", layer = "base", cat = "chars", query = "", picked = new Set(), split = false;
let moved = null;                                         // where the last assigned function came from
let past = [], future = [], lastEdit = "", lastAt = 0, installer = null;
let live = false, drawGauge = null;                       // live: a slider is moving, so do not rebuild it
let say = ["idle"];

const log = (key, vars) => { $("log").textContent = `${new Date().toLocaleTimeString(lang)}  ${t(key, vars)}\n` + $("log").textContent.slice(0, 8000); };
const status = (key, vars) => { say = [key, vars]; $("status").textContent = key ? t(key, typeof vars === "function" ? vars() : vars) : ""; $("status").hidden = !key || ["idle", "not_connected"].includes(key); };   // the photo already says "not connected"
const copy = (b) => Object.fromEntries(Object.entries(b).map(([k, v]) => [k, v.slice()]));
const same = (n) => ({ fn: P.sameFn, base: P.sameBase }[n] || P.equal)(saved[n], draft[n]);
const dirty = () => (saved ? P.EDITABLE.filter((n) => !same(n)) : []);

/** Every change goes through here, so it can be undone. Edits with the same tag in quick succession count as one. */
function edit(tag, change) {
  const now = Date.now();
  if (!tag || tag !== lastEdit || now - lastAt > 900) { past.push(copy(draft)); if (past.length > 100) past.shift(); }
  lastEdit = tag; lastAt = now; future = [];
  const used = P.dksUsed(draft.base); moved = null; change(); P.settle(draft);
  for (const n of used) if (!P.dksUsed(draft.base).includes(n)) draft.dks.fill(0, n * 16, n * 16 + 16);   // a removed DKS key leaves no record behind
  if (live) { drawBoard(); drawGauge?.(); bar(); } else render();
}
function step(from, to) { if (!from.length) return; to.push(copy(draft)); draft = from.pop(); lastEdit = ""; moved = null; render(); }

// ---- address -------------------------------------------------------------------
const address = (to = {}) => format({ demo, page, layer, ...to }), go = (to) => { location.hash = address(to); };
/** The address always tells what is shown, without a new step in the history. */
const settle = () => { if (address() !== location.hash) history.replaceState(null, "", address()); };
function show(a) {
  if (a.page !== page || (a.page === "keys" && a.layer !== layer)) { if (a.page !== page) { armed = null; build = blank(); sim = null; } picked = new Set(); query = ""; }
  page = a.page; if (page === "keys") layer = a.layer;
}
function route() {
  if (flashing()) { page = "fw"; if (location.hash !== address()) history.replaceState(null, "", address()); return; }        // stay here until the keyboard is done
  const a = parse(location.hash), was = page; show(a);
  if (a.demo && !saved) return startDemo();
  if (!a.demo && demo) { demo = false; saved = draft = info = null; past = []; future = []; status(navigator.hid ? "idle" : "unsupported"); known(); }     // back to the first page, or to the real keyboard
  if (saved) settle(); render(); if (page !== was) scrollTo(0, 0);
  if (page === "led") sync(["light"]);
}
addEventListener("hashchange", route);

// ---- connection --------------------------------------------------------------
/** moved: the same keyboard, which only went to another link a moment ago. Its settings are known, so they are not all read before going on. */
async function connect(device, moved = false) {
  if (busy) return;
  busy = true; off = false; bar(); moved = moved && !!saved && !demo && (!lost || Date.now() - lostAt < 60000);
  try {
    if (kb) await kb.close().catch(() => {});
    kb = new P.Keyboard(device, { log }); kb.onTravel = feed; streaming = null; reading = true; bar(); await kb.open();
    status("reading");
    const raw = await kb.read("info"), fw = await kb.firmware(); info = parseInfo(raw); info.fw = fw; info.revision = kb.revision;
    const fresh = {}; for (const n of P.EDITABLE) fresh[n] = moved ? saved[n] : await load(n);
    const pending = demo ? [] : dirty(), old = draft;             // keep edits made before a dropped link
    demo = false; saved = fresh; draft = copy(fresh); for (const n of pending) draft[n] = old[n];
    if (!moved) { past = []; future = []; } lost = false; settle(); ready(); render();
    log("log_read", { link: kb.link.name, n: kb.retries });
  } catch (e) { if (saved && !demo) lost = true; status(e.code || "err_silent", e.vars); if (!e.code) $("status").textContent = e.message; }
  finally { busy = reading = false; bar(); syncStream(); }
  if (moved && !lost) setTimeout(sync, 1500, P.EDITABLE);                  // in the background, not over 2.4G
  if (page === "fw") render();                                            // its buttons were drawn while busy
  if (saved && !demo && kb?.device.opened) await putBack();
}
/** Does the keyboard answer on this device? The dongle may be plugged in while the switch is on Bluetooth. Throws the reason if not. */
async function answers(device) { const k = new P.Keyboard(device); try { await k.open(); await k.read("info", 2); return device; } finally { await k.close().catch(() => {}); } }
/** Among the devices the user allowed before: the cable first, then the dongle. */
let reading = false, probe = null;
const allowed = () => probe ??= firstAnswering().finally(() => { probe = null; });
async function firstAnswering() {
  const l = (await navigator.hid?.getDevices() ?? []).filter(P.linkFor).sort((a, b) => !!P.linkFor(b).live - !!P.linkFor(a).live);
  for (const d of l) try { return await answers(d); } catch { /* the next one */ }
  return null;
}
/** The program on this computer (docs/bluetooth.js): Bluetooth, and from version 4 on all three links. launch: start it if it does not run. Remembers only
 *  that this computer has it. */
const hasProgram = () => store.get("bluetooth-program") === "1";
let program = 0, launches = 0;                                                         // its version while it runs
async function throughProgram(launch) {
  if (!B.supported()) return { why: "" };
  program = await B.running(500); if (!program && launch) { B.launch(); status("bt_open"); if (await B.arrives(hasProgram() ? 12000 : 5000)) program = await B.running(1000); }
  if (!program) return { why: "bt_helper" };
  store.set("bluetooth-program", "1"); if (program < B.NEWEST) setUp(); else $("bthelp").hidden = true; status("looking");
  if (program < B.ALL) try { return { device: await answers(new B.BluetoothKeyboard()) }; } catch (e) { return { why: e.code || "bt_silent" }; }
  for (const end = Date.now() + 6000; Date.now() < end;) { const way = await find(["usb", "air", "bt"]); if (way) return { device: new B.BluetoothKeyboard(undefined, way) }; await new Promise((r) => setTimeout(r, 300)); }
  return { why: "bt_none" };
}
/** Goes to the link the keyboard is on as soon as it was switched or plugged in: the program tells (version 6). */
let whereNow = null, listening = false, tryAt = 0, pause = 2000, lookedAt = 0;   // whereNow: what the program said last, null: nothing yet
async function listen() {
  if (listening) return; listening = true;
  await B.listen((way) => { whereNow = way; tryAt = 0; pause = 2000; toPlace(); });
  whereNow = null; program = await B.running(1000); listening = false;
}
const look = () => { if (whereNow && whereNow !== "air") { tryAt = 0; return; } if (Date.now() - lookedAt < 1500) return; lookedAt = Date.now(); whereNow = ""; B.look(); };
async function toPlace() {
  const on = wayNow(); if (whereNow === null || whereNow === on || busy || demo || off || flashing() || document.hidden) return;
  if (!whereNow) { if (on) gone(); return; }
  if (Date.now() < tryAt) return; tryAt = Date.now() + pause; pause = Math.min(2 * pause, 30000);
  await connect(new B.BluetoothKeyboard(undefined, whereNow), true); if (lost && whereNow === "air") look();
}
/** The program ends 15 minutes after the last page, so the page starts it again: when it opens, or, if the browser refused that, with the next click. */
async function wake() {
  if (!hasProgram() || !B.supported() || program || demo || off || launches > 1 || flashing()) return;
  launches++; if ((program = await B.running(500))) return;
  B.launch(); if (await B.arrives(15000)) program = await B.running(1000);
}
let polled = 0;
async function keepUp() {
  if (program >= B.NEWEST) { listen(); return toPlace(); }
  if (!program && hasProgram() && !document.hidden && !busy && Date.now() - polled > 5000) { polled = Date.now(); program = await B.running(500); }
  return follow();
}
/** The same with version 4, which has to be asked. Steady questions make the 2.4G link drop (the maker's page does the
 *  same), so while the keyboard is on 2.4G only the other two links are asked, and while it is nowhere 2.4G is asked seldom, or when a key is pressed. */
let following = false, nowhere = 0, due = 0, airDue = 0; const find = B.finder();
const wayNow = () => saved && kb && !lost && !demo ? B.wayOf(kb.link) : "";
let lostAt = 0; const gone = () => { lost = true; lostAt = Date.now(); streaming = null; airDue = 0; hurry = Date.now() + 12000; status("lost"); bar(); if (whereNow === "air") look(); };
let hurry = 0;                                                           // just lost: probably on its way to another link
async function follow(poke) {
  const now = Date.now(), on = wayNow();
  if (following || program < B.ALL || busy || demo || off || flashing() || document.hidden || (poke !== true && now < due)) return;
  following = true; let way = null;
  try {
    if (on && on !== "air") way = await find([on]);
    if (!way) {
      const rest = ["usb", "bt"].filter((w) => w !== on);
      if (on !== "air" && (on || poke === true || now < hurry || now >= airDue)) { rest.push("air"); airDue = now + 20000; }
      way = await find(rest);
    }
    if (!way && !on) program = await B.running(1000);
  } finally { following = false; due = Date.now() + (on && on !== "air" ? 800 : 2000); }
  if (busy || demo || off || flashing() || on !== wayNow()) return;
  if (way && way !== on) return connect(new B.BluetoothKeyboard(undefined, way), true);
  nowhere = way || on === "air" ? 0 : nowhere + 1; if (on && nowhere > 1) gone();
}
for (const type of ["keydown", "focus"]) addEventListener(type, () => { if (!wayNow()) program >= B.NEWEST ? look() : follow(true); });          // it may just have woken up
for (const type of ["pointerdown", "keydown"]) addEventListener(type, () => { if (saved && !program && !busy) wake(); });
setInterval(keepUp, 500); setInterval(() => { if (program && document.hidden) B.running(3000); }, 300000);      // it ends 15 minutes after the last question
/** The one button: cable, dongle or Bluetooth, whichever the keyboard answers on. The browser only asks when it has to: for a cable or dongle it
 *  was never allowed to use. */
const canConnect = !!navigator.hid || B.supported();
let chooseFirst = false;
async function search(direct) {
  if (busy) return; if (lost && saved && !direct) return reconnect(); if (kb?.device.opened && !lost) return connect(kb.device);
  off = false; busy = true; bar(); status("looking"); let device, bt = {};
  try {
    program = hasProgram() ? await B.running(300) : 0; const old = program && program < B.ALL;
    if (hasProgram() && !old) { bt = await throughProgram(true); if (bt.device || program >= B.ALL) { device = bt.device; return; } }
    const choose = async () => { try { return (await navigator.hid?.requestDevice({ filters: P.FILTERS }))?.find(P.linkFor); } catch { return null; } };   // refused when the click is too long ago
    device = await allowed();
    if (!device && chooseFirst) device = await choose();
    if (!device && !hasProgram()) { bt = await throughProgram(false); device = bt.device; }
    if (!device && !chooseFirst) device = await choose();
    if (!device && old) { bt = await throughProgram(false); device = bt.device; }
    if (!device && bt.why === "bt_helper") { bt = await throughProgram(true); device = bt.device; }
  } finally { busy = false; bar(); finish(device, bt.why); }
}
function finish(device, why) {
  chooseFirst = !device && why !== "bt_helper"; if (device) return connect(device);
  status(!why || why === "bt_none" ? "looked" : why); if (why === "bt_helper") setUp();
}
/** The keyboard was moved to another link, or sleeps. While the page is shown it asks every few seconds whether the keyboard still answers; if not, it
 *  looks on every link it may use and goes on there, with the unsaved changes. The question is one that does not keep the keyboard awake. */
let lost = false, checking = false, lastTry = 0, lastLook = 0;
const isBluetooth = () => kb?.link.name === "Bluetooth";
const alive = () => (isBluetooth() && kb.measures ? kb.travel() : kb.read("info", 2)).then(() => true, () => false);
async function check() {
  const idle = () => !busy && !demo && !off && !!saved && !!kb && !flashing();
  if (checking || !idle() || document.hidden || program >= B.ALL || wayNow() === "air" || (lost && Date.now() - lastLook < 15000)) return;
  checking = true; let device = null;
  try {
    if (!lost) {
      const from = kb; if (kb.device.opened && ((streaming && !pushes(kb)) || await alive() || (idle() && await alive()))) return;
      if (from !== kb || !idle()) return;
      lost = true; streaming = null; status("lost"); bar(); if (B.supported()) setUp();
    }
    lastLook = Date.now(); device = await allowed();
    if (!device && hasProgram() && lost && Date.now() - lastTry > 10000) { if ((program = await B.running(500)) && program < B.ALL) device = await answers(new B.BluetoothKeyboard()).catch(() => null); lastTry = Date.now(); }
  } finally { checking = false; }
  if (device && lost && idle()) await connect(device);
}
setInterval(check, 4000);
addEventListener("keydown", () => { if (lost) { lastTry = lastLook = 0; check(); } });                       // it may just have woken up
/** The button while the keyboard is lost: check() tries all that needs no question, so what is left is a device to allow, or a program to start. */
async function reconnect() {
  if (hasProgram()) { program = await B.running(300); if (program >= B.ALL || !program) return search(true); }
  let device; try { device = (await navigator.hid?.requestDevice({ filters: P.FILTERS }))?.find(P.linkFor); } catch { /* cancelled */ }
  await probe; if (!lost) return; if (device) return connect(device);
  lastTry = lastLook = 0; check();
}
/** Shows how to install the program and connects as soon as it runs. */
let watching = false;
async function setUp() {
  const box = $("bthelp"), old = program > 0 && program < B.NEWEST; box.hidden = false; if ($("bthelpold")) $("bthelpold").hidden = !old; box.scrollIntoView({ block: "nearest" }); if (watching) return; watching = true;
  const over = () => box.hidden, found = await B.arrives(1800000, { each: 60000, pause: 1500, stop: over, least: B.NEWEST }); watching = false;
  if (found && !box.hidden) { program = await B.running(3000); store.set("bluetooth-program", "1"); box.hidden = true; off = false; keepUp(); }
}
/** Lets the keyboard go; the page then waits for the user instead of connecting by itself. */
let off = false, shown = false;
async function disconnect() {
  if (busy || flashing()) return;
  if (demo) { location.hash = format({ ...parse(location.hash), demo: false }); return; }
  if (dirty().length && !confirm(t("leave"))) return;
  const was = kb; off = true; busy = true; bar();
  try { await quiet(); } catch { /* it is leaving anyway */ }
  await was?.close().catch(() => {}); lost = false; streaming = null; kb = null; saved = draft = info = null; past = []; future = []; busy = false; status("not_connected"); render();
}
async function load(n) { if (n !== "light") return kb.read(n); const { data, sure } = await kb.readLight(); colorSure = sure; return data; }
/** Settings can change without this page: with the keyboard's own keys, or from another program. Reads again, unless there are unsaved changes. */
let rereading = false;
async function sync(names) {
  const free = () => kb?.device.opened && !lost && !busy && !demo && saved && !dirty().length && !document.hidden;
  if (rereading || !free() || wayNow() === "air") return;                // a hundred questions
  rereading = true;
  try {
    const from = kb, base = saved, was = colorSure, fresh = {}; for (const n of names) fresh[n] = await load(n);
    if (from !== kb || base !== saved || !free()) return;
    const other = names.filter((n) => !P.equal(fresh[n], saved[n])); if (!other.length && was === colorSure) return;
    saved = { ...saved, ...fresh }; draft = copy(saved); past = []; future = []; moved = null; render();
  } catch { /* the next read or save reports it */ } finally { rereading = false; }
}
addEventListener("focus", () => sync(P.EDITABLE));
setInterval(() => page === "led" && kb?.link.live && sync(["light"]), 3000);
/** "1.53 patch 8"; stock and the first patches have no number. */
const running = () => info.revision ? t("fw_name", { base: info.version, n: info.revision }) : `${info.version} · ${t("fw_" + info.fw)}`;
const ready = () => { status("", null); $("link").textContent = (demo ? t("demo_on") + " · " : "") + t("firmware", { v: demo ? info.version : running() }); battery(); };
const hint = (key) => { status(key); setTimeout(() => say[0] === key && ready(), 4000); };
function startDemo() {
  demo = true; lost = false; info = { version: "1.53", battery: 64, charging: false };
  saved = Object.fromEntries(P.EDITABLE.map((n) => [n, new Uint8Array(P.BLOCKS[n].size)]));
  for (const [id, e] of P.FN_DEFAULT) P.setEntry(saved.fn, id, e);
  for (const k of P.KEYS) P.setRt(saved.rt, k.id, { act: 150, press: 0, release: 0, continuous: false });
  P.setLight(saved.light, { mode: 11, rgb: [255, 255, 255], multi: true, bright: 5, speed: 3, dir: 0 });
  saved.game[G.sleep] = 1; saved.game[G.rate] = 6; saved.game[G.stability] = saved.game[G.autocal] = 1;
  draft = copy(saved); past = []; future = []; settle(); ready(); render();
}
let before = null;                                         // what the keyboard held before the last save, until this page is closed
async function save() {
  if (demo) { saved = copy(draft); render(); return; }
  if (["base", "fn"].some((n) => dirty().includes(n)) && P.twins(draft).length) { go({ page: "keys" }); setTimeout(() => hint("twin_first")); return; }
  busy = true; bar(); status("writing");
  try {
    await quiet();     // keep the line free while writing
    before = P.toBackup(saved);
    const todo = dirty(); saved = { ...saved }; const lit = todo.includes("light") || todo.includes("colors"); let colors;
    for (const n of todo.filter((x) => x !== "light")) {
      const { data, sent } = await kb.write(n, saved[n], draft[n], n === "fn" ? P.sameFn : P.equal);
      if (n === "colors") colors = data; else { saved[n] = data; draft[n] = data.slice(); }
      log("log_write", { name: n, n: sent });
    }
    if (lit) {                                                          // colours count as saved only once the keyboard shows them
      saved.light = (await kb.writeLight(draft.light)).data; draft.light = saved.light.slice(); if (colors) { saved.colors = colors; draft.colors = colors.slice(); }
      colorSure = true; log("log_write", { name: "light", n: 1 });
    }
    past = []; future = []; status("saved"); setTimeout(() => say[0] === "saved" && ready(), 4000);
  } catch (e) { status("save_failed", () => ({ why: why(e) + " " })); }
  finally { busy = false; render(); syncStream(); }
}

// ---- battery -----------------------------------------------------------------
const watch = new P.BatteryWatch();
const wantsNotice = () => store.get("battery-notice") === "1" && "Notification" in window && Notification.permission === "granted";
const notify = (n) => new Notification(t("low_title", { n }), { body: t("low_body"), icon: "icon.svg", tag: "battery" });
const parseInfo = (raw) => P.parseInfo(raw, B.wayOf(kb.link) !== "usb" || kb.revision >= 11);
function battery() {
  $("battery").textContent = info ? info.battery === null ? t("battery_none") : t("battery", { n: info.battery }) + (info.charging ? ` (${t("charging")})` : "") : "";
  $("battery").className = info && info.battery !== null && info.battery <= 20 && !info.charging ? "low" : "";
}
let skipped = 0;                                                         // over 2.4G every five minutes
// The firmware does not count this command as activity, so asking does not keep the keyboard awake.
setInterval(async () => {
  if (!kb?.device.opened || lost || busy || demo || streaming || (wayNow() === "air" && ++skipped % 5)) return;
  try {
    info = { ...info, ...parseInfo(await kb.read("info", 1)) }; battery(); $("battery").title = "";
    if (watch.update(info) !== null && wantsNotice()) notify(info.battery);
  } catch { $("battery").title = t("batt_old"); }
}, 60_000);

// ---- building blocks ---------------------------------------------------------
const btn = (text, onclick, props = {}) => el("button", { type: "button", onclick, ...props }, text);
const toggleBtn = (text, on, onclick, cls = "chip") => { const b = btn(text, onclick, { className: cls }); b.setAttribute("aria-pressed", on); return b; };
const sw = (text, help, on, change) => el("label", { className: "sw" }, el("input", { type: "checkbox", checked: on, onchange: (e) => change(e.target.checked) }), el("span", {}, text, help && el("span", { className: "help" }, help)));
const field = (text, input) => el("label", { className: "f" }, text, input);
const help = (text, cls = "") => el("p", { className: "help " + cls }, text);
function slider(text, value, min, max, change, ends, g = "", by = 1) {
  const r = el("input", { type: "range", min, max, step: by, value }), n = el("input", { type: "number", min: min / 100, max: max / 100, step: by / 100, value: mm(value) });
  r.setAttribute("aria-label", text); n.setAttribute("aria-label", text + " (mm)"); r.dataset.f = text; n.dataset.f = text + "n"; r.dataset.g = n.dataset.g = g;
  r.oninput = () => { n.value = mm(+r.value); live = true; try { change(+r.value); } finally { live = false; } };
  r.onchange = () => render();
  n.onchange = () => change(Math.max(min, Math.min(max, Math.round(+n.value * 100) || min)));
  return el("div", { className: "sl" }, el("h3", {}, text), el("span", { className: "help" }, "mm"), r, n, ends && el("span", { className: "ends" }, el("span", {}, ends[0]), el("span", {}, ends[1])));
}

// ---- drag and drop -----------------------------------------------------------
// Pointer based, so the picture under the pointer is ours. A source has _drag (what it carries), a target has _drop(what) and maybe _ok(what).
let drag = null, swallow = false;
const source = (n, what) => { n._drag = what; n.classList.add("grab"); return n; };
const target = (n, drop, ok) => { n._drop = drop; n._ok = ok; return n; };
function targetAt(e, what) {
  for (let n = document.elementFromPoint(e.clientX, e.clientY); n; n = n.parentElement) if (n._drop) return !n._ok || n._ok(what) ? n : null;
  return null;
}
addEventListener("pointerdown", (e) => { const n = e.target.closest?.(".grab"); swallow = false; if (n && e.button === 0) drag = { n, what: n._drag, x: e.clientX, y: e.clientY, over: null, ghost: null }; });
addEventListener("pointermove", (e) => {
  if (!drag) return;
  if (!drag.ghost) {
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return;
    drag.ghost = el("div", { className: "ghost" }, drag.what.text); document.body.append(drag.ghost); document.body.classList.add("dragging"); drag.n.classList.add("lifted");
  }
  e.preventDefault(); drag.ghost.style.translate = `${e.clientX}px ${e.clientY}px`;
  const over = targetAt(e, drag.what);
  if (over !== drag.over) { drag.over?.classList.remove("drop"); (drag.over = over)?.classList.add("drop"); }
});
function endDrag(drop) {
  const d = drag; drag = null; if (!d?.ghost) return;
  d.ghost.remove(); document.body.classList.remove("dragging"); d.n.classList.remove("lifted"); d.over?.classList.remove("drop");
  swallow = true; setTimeout(() => { swallow = false; });           // the click that follows is part of the drag
  if (drop && d.over) d.over._drop(d.what);
}
addEventListener("pointerup", () => endDrag(true)); addEventListener("pointercancel", () => endDrag(false));
addEventListener("keydown", (e) => { if (e.key === "Escape" && drag?.ghost) { endDrag(false); swallow = true; } });
addEventListener("click", (e) => { if (swallow) { swallow = false; e.stopPropagation(); e.preventDefault(); } }, true);

// ---- board -------------------------------------------------------------------
const isRt = () => page === "rt", isLive = () => page === "live", isLed = () => page === "led", mapLayer = () => page === "adv" ? "base" : layer;
const changed = (id) => isLive() ? false : isLed() ? P.getLight(draft.light).mode === P.CUSTOM && P.toHex(P.getColor(saved.colors, id)) !== P.toHex(P.getColor(draft.colors, id)) : isRt() ? !P.equal(saved.rt.slice(id * 8, id * 8 + 8), draft.rt.slice(id * 8, id * 8 + 8))
  : (() => { const l = mapLayer(), a = P.effective(l, saved[l], id), b = P.effective(l, draft[l], id); return a.some((v, i) => v !== b[i]); })();
function drawBoard() {
  const active = ["keys", "adv", "rt", "live", "led"].includes(page); $("board").inert = !active; $("stage").classList.toggle("stick", active);
  const l = page === "keys" ? layer : "base";
  $("board").replaceChildren(...P.KEYS.map((k) => {
    let kids, cls = "key", title = k.label, e = null;
    if (isLed()) { cls += " led"; kids = [el("b", { className: k.label.length > (k.w < 1.25 ? 4 : 6) && k.w < 1.5 ? "long" : "" }, k.label)]; }
    else if (isRt() || isLive()) {
      const r = P.getRt(draft.rt, k.id); if (r.press) cls += " rt";
      kids = [el("i", { className: "fill" }), el("b", {}, k.label), el("small", {}, isLive() ? "" : mm(r.act) + (r.press ? " RT" : ""))];
    } else {
      e = P.effective(l, draft[l], k.id); const custom = !P.isDefault(l, k.id, e), text = P.isNothing(e) ? "–" : P.describe(e, t).replace("Bluetooth", "BT"), plain = l === "base" && !custom;
      if (custom) cls += " custom"; title = `${k.label}: ${P.describe(e, t)}`;
      kids = [el("small", {}, plain ? "" : k.label), el("b", { className: (plain ? k.label.length : text.length) > (k.w < 1.25 ? 4 : k.w < 1.5 ? 6 : 8) ? "long" : "" }, plain ? k.label : text)];   // big: what the key does now
    }
    if (changed(k.id)) cls += " changed";
    const b = el("button", { type: "button", className: cls, title }, ...kids);
    b.dataset.key = k.id; put(b, k); b.setAttribute("aria-pressed", picked.has(k.id));
    if (e) source(b, { id: k.id, e, usage: k.usage, text: page === "adv" ? k.label : P.describe(e, t) });
    if (page === "keys") target(b, (w) => dropOnKey(k.id, w), (w) => w.id !== k.id);
    return b;
  }));
  $("kb").classList.toggle("lit", isLed()); if (isLed()) lightUp(performance.now());
}
let paint = null, from = null;                                        // true = selecting, false = clearing, while dragging
const keyAt = (e, x = e.clientX, y = e.clientY) => { const n = document.elementFromPoint(x, y)?.closest("[data-key]"); return n ? +n.dataset.key : null; };
$("board").addEventListener("pointerdown", (e) => {
  const id = keyAt(e); if (id === null) return;
  if (isRt() || painting()) { paint = isLed() || !picked.has(id); stroke++; from = e; mark(id); }
  if (isLive() && demo) sim = { id, depth: 0, down: true };
});
addEventListener("pointermove", (e) => {
  if (paint === null) return;
  const dx = e.clientX - from.clientX, dy = e.clientY - from.clientY, n = Math.ceil(Math.hypot(dx, dy) / 12) || 1;
  for (let i = 1; i <= n; i++) { const id = keyAt(e, from.clientX + dx * i / n, from.clientY + dy * i / n); if (id !== null) mark(id); }   // a fast mouse skips keys
  from = e;
});
for (const type of ["pointerup", "pointercancel"]) addEventListener(type, () => { if (sim) sim.down = false; if (paint !== null) { paint = null; render(); } });
let stroke = 0;
function mark(id) {
  if (isLed()) { live = true; try { edit("paint" + stroke, () => P.setColor(draft.colors, id, P.fromHex(brush))); } finally { live = false; } return; }
  paint ? picked.add(id) : picked.delete(id); $("board").querySelector(`[data-key="${id}"]`).setAttribute("aria-pressed", paint); }
$("board").addEventListener("click", (e) => {
  const id = +e.target.closest("[data-key]")?.dataset.key; if (Number.isNaN(id) || isLive()) return;
  if (isLed()) { if (painting() && e.detail === 0) { stroke++; mark(id); render(); } return; }
  if (isRt()) { if (e.detail === 0) { picked.has(id) ? picked.delete(id) : picked.add(id); render(); } return; }  // keyboard users
  if (page === "adv") { const k = P.keyById.get(id); fillArmed({ id, usage: k.usage, text: k.label }); return; }
  picked = new Set([id]); query = "";
  const [kind, , usage] = P.effective(layer, draft[layer], id);   // open the group the current function is in
  cat = P.isNothing(P.effective(layer, draft[layer], id)) ? "control" : kind === 2 ? (P.CHARS.includes(usage) ? "chars" : "control") : ({ 3: "media", 13: "func" })[kind] || cat;
  render();
});

// ---- key assignment ----------------------------------------------------------
const assign = (id, e, also) => edit("", () => P.assignKey(mapLayer(), draft[mapLayer()], id, e, also));
/** Assigns from the list or back to factory. A function is in one place: it leaves the key that had it. */
const place = (id, e) => edit("", () => { const left = P.place(draft, layer, id, e); if (left.length) moved = { layer, id, left }; });
const keyName = (h) => (h.layer === "fn" ? "Fn + " : "") + P.keyById.get(h.id).label, keyNames = (list) => list.map(keyName).join(", ");
function dropOnKey(id, w) {
  picked = new Set([id]);
  if (w.id !== undefined) return edit("", () => P.swapKeys(layer, draft[layer], w.id, id));
  if (!w.add) return place(id, w.e);
  const now = P.effective(layer, draft[layer], id); assign(id, [2, (now[0] === 2 ? now[1] : 0) | w.add, now[0] === 2 ? now[2] : 0, 0]);
}
const keyEntry = (u) => u >= 0xe0 ? [2, 1 << (u - 0xe0), 0, 0] : [2, 0, u, 0], modUsages = P.MODS.map((_, i) => 0xe0 + i);
const LISTS = { chars: P.CHARS.map(keyEntry), control: [...[...modUsages, ...P.CONTROL].map(keyEntry), P.NOTHING], media: P.MEDIA.map((v) => [3, v & 255, v >> 8, 0]), func: P.FUNCS.map((c) => [13, 0, 0, c]) };
function palette() {
  const [id] = picked, now = id === undefined ? [0, 0, 0, 0] : P.effective(layer, draft[layer], id), mods = now[0] === 2 ? now[1] : 0;
  const use = (w) => id === undefined ? hint("pick_first") : w.add ? assign(id, [2, mods ^ w.add, now[0] === 2 ? now[2] : 0, 0]) : place(id, w.e);
  const tile = (e) => {
    const text = P.describe(e, t), on = P.isNothing(e) ? P.isNothing(now) : e[0] === now[0] && (e[0] === 2 && e[2] ? e[2] === now[2] : e.every((v, i) => v === now[i]));
    return source(toggleBtn(text, on, () => use({ e }), ""), { e, text });
  };
  const search = el("input", { type: "search", placeholder: t("search"), value: query }); search.dataset.f = "search"; search.setAttribute("aria-label", t("search"));
  const rest = el("div", { className: "stack" }), fill = () => rest.replaceChildren(...results());
  search.oninput = () => { query = search.value; fill(); };   // the box itself stays, so Vietnamese and Chinese input keep working
  const results = () => {
    const q = query.trim().toLowerCase();
    if (q) { const hit = Object.values(LISTS).flat().filter((e) => P.describe(e, t).toLowerCase().includes(q)); return [hit.length ? el("div", { className: "pal wide" }, ...hit.map(tile)) : help(t("no_match"))]; }
    const out = [el("div", { className: "tabs" }, ...Object.keys(LISTS).map((c) => toggleBtn(t("cat_" + c), cat === c, () => { cat = c; panel(); }, "")))];
    if (cat === "chars" || cat === "control") out.push(el("div", { className: "row" }, el("span", { className: "help" }, t("with_mods")),
      ...P.MODS.map((m) => source(toggleBtn("+ " + t("mod_" + m), !!(mods & m), () => use({ add: m })), { add: m, text: "+ " + t("mod_" + m) }))));
    if (now[0] === 2 && !now[2] && mods & (mods - 1)) out.push(help(t("combo_mods"), "warn"));
    if (cat === "func") { out.push(help(t("func_note"))); if (!demo && info.fw !== "new") out.push(help(t("func_" + info.fw), "warn")); }
    return [...out, el("div", { className: "pal" + (cat === "chars" ? "" : " wide") }, ...LISTS[cat].map(tile))];
  };
  fill(); return [search, rest];
}
function keysPage() {
  const [id] = picked, bin = target(el("div", { className: "bin" }, t("bin")), (w) => place(w.id, [0, 0, 0, 0]), (w) => w.id !== undefined);
  let card;
  if (id === undefined) card = [el("h2", {}, t("pick_key")), help(t("pick_key_help"))];
  else {
    const now = P.effective(layer, draft[layer], id), def = P.defaultEntry(layer, id), isDef = P.isDefault(layer, id, now);
    const came = moved?.id === id && moved.layer === layer ? moved.left : null, twins = P.holders(draft, layer, id, now);
    card = [el("h2", {}, (layer === "fn" ? "Fn + " : "") + P.keyById.get(id).label),
      el("div", { className: "now" }, el("span", { className: "help" }, t("current")), el("b", {}, P.describe(now, t)), help(isDef ? t("is_factory") : `${t("factory")}: ${P.describe(def, t)}`)),
      came && now[0] !== 13 && el("div", { className: "row" }, help(t("moved_from", { keys: keyNames(came) })), btn(t("keep_both"), () => edit("", () => { for (const h of came) P.setEntry(draft[h.layer], h.id, h.was); }))),
      twins.length && now[0] !== 13 ? el("div", { className: "row" }, help(t("also_on", { keys: keyNames(twins) })), btn(t("only_here"), () => place(id, now))) : null,
      btn(t("reset_key"), () => place(id, [0, 0, 0, 0]), { disabled: isDef })];
  }
  const doubles = P.twins(draft).map(({ e, at }) => el("section", { className: "card" }, el("h2", {}, t("twin", { what: P.describe(e, t) })), help(t("twin_help", { keys: keyNames(at) }), "warn"),
    el("div", { className: "row" }, ...at.map((h) => btn(keyName(h), () => edit("", () => P.place(draft, h.layer, h.id, e)))))));
  return [...doubles, el("section", { className: "card" }, ...card, bin), el("section", { className: "card" }, ...palette())];
}

// ---- advanced keys -----------------------------------------------------------
const blank = () => ({ rs: [null, null], socd: [null, null], tap: [null, null, null], toggle: [null] });
let build = blank(), armed = null;                                     // armed: the slot a click fills, for people who do not drag
const isKey = (w) => w.id !== undefined, isOut = (w) => usageOf(w) !== null, isPairable = (w) => isKey(w) && P.keyById.get(w.id).usage < 0x65;
/** The key usage something carries, or null. A board key stands for what it types now, or for its legend if that is not a single key. */
function usageOf(w) {
  const single = (e) => e?.[0] !== 2 ? 0 : !e[2] ? (e[1] ? 0xe0 + Math.log2(e[1]) : 0) : w.id !== undefined && e[1] ? 0 : e[2];
  let u = single(w.e);
  if (w.id !== undefined) { const e = P.effective("base", draft.base, w.id); u = e[0] === 9 ? e[2] : e[0] === 10 ? e[1] : single(e); if (!Number.isInteger(u) || !u) u = w.usage; }
  return u && u !== 0xaf && Number.isInteger(u) ? u : null;
}
function slot(name, label, value, ok, put) {
  const n = toggleBtn("", armed?.name === name, () => { armed = armed?.name === name ? null : { name, ok, put }; panel(); }, "slot" + (value ? " full" : ""));
  n.append(el("span", { className: "help" }, label), el("b", {}, value || t("slot_empty")));
  return target(n, (w) => { armed = null; put(w); }, ok);
}
function fillArmed(w) {
  if (!armed) return hint("slot_first"); if (!armed.ok(w)) return hint("slot_bad");
  const { put } = armed; armed = null; put(w);
}
const labelOf = (id) => id === null ? "" : P.keyById.get(id).label, nameOf = (u) => u ? P.usageName(u, t) : "";
function advPage() {
  const link = (x) => el("span", { className: "link" }, x);
  const box = (name, ...kids) => el("section", { className: "card" }, el("h2", {}, t(name + "_title")), help(t(name + "_help")), el("div", { className: "slots" }, ...kids));
  const { tap } = build, KU = (id) => P.keyById.get(id).usage;
  const pair = (name, sign, kind, mode) => {                             // two slots; the pair is made once both are filled
    const p = build[name], set = (i) => (w) => { p[i] = w.id; if (p[0] !== null && p[1] !== null) { build[name] = [null, null]; assign(p[0], [kind, mode, KU(p[0]), KU(p[1])], p[1]); } else panel(); };
    const one = (i) => slot(name + i, t("slot_key"), labelOf(p[i]), (w) => isPairable(w) && w.id !== p[1 - i], set(i));
    return box(name, one(0), link(sign), one(1));
  };
  const addDks = (w) => { const n = P.dksFree(draft.base); if (n === null) return hint("dks_full"); edit("", () => { P.assignKey("base", draft.base, w.id, [8, n, 0, 0]); P.setDks(draft.dks, n, P.newDks(usageOf(w))); }); $("panel").querySelector(`[data-item="${w.id}"]`)?.scrollIntoView({ block: "start" }); };
  const setTap = (i) => (w) => {
    if (i === 0) { tap[0] = w.id; tap[1] ??= usageOf(w); } else tap[i] = usageOf(w);
    if (tap[0] !== null && tap[1] && tap[2]) { build.tap = [null, null, null]; assign(tap[0], [9, tap[2], tap[1], 20]); } else panel();
  };
  const items = P.advanced(draft.base).map(({ ids, e }) => {
    const [id, two] = ids, tag = "adv" + id, set = (i, v) => assign(id, e.map((x, n) => n === i ? v : x), two), out = (i, label) => slot(tag + i, label, nameOf(e[i]), isOut, (w) => set(i, usageOf(w)));
    const body = P.isPriority(e) ? [el("div", { className: "slots" }, el("kbd", {}, labelOf(id)), ...(P.isDefault("base", id, [2, e[1], e[2], 0]) ? [] : [link("→"), el("kbd", {}, P.describe([2, e[1], e[2], 0], t))])),
        el("div", { className: "row" }, ...[1, 2].map((m) => toggleBtn(t("prio_" + m), e[3] === m, () => set(3, m)))), e[3] === 1 && help(t("prio_mods"))].filter(Boolean)
      : e[0] === 8 ? dksEditor(id, e[1]) : e[0] === 12 ? [el("div", { className: "slots" }, el("kbd", {}, nameOf(e[2])), link("↕"), el("kbd", {}, nameOf(e[3]))), help(t("rs_fn"), "warn")]
      : e[0] === 11 ? [el("div", { className: "slots" }, el("kbd", {}, nameOf(e[2])), link("↔"), el("kbd", {}, nameOf(e[3]))),
        el("div", { className: "row" }, ...P.SOCD.map((m) => toggleBtn(t("socd_" + m, { key: nameOf(e[m === 2 ? 3 : 2]) }), e[1] === m, () => set(1, m))))]
      : e[0] === 9 ? [el("div", { className: "slots" }, el("kbd", {}, labelOf(id)), link("→"), out(2, t("tap")), out(1, t("hold"))), holdTime(id, e)]
      : [el("div", { className: "slots" }, el("kbd", {}, labelOf(id)), link("→"), out(1, t("toggle_key")))];
    const item = el("div", { className: "item" }, el("div", { className: "row" }, el("h3", {}, t({ 2: "prio", 8: "dks", 12: "rs", 9: "tap", 10: "toggle", 11: "socd" }[e[0]] + "_title")), btn(t("remove"), () => assign(id, P.isPriority(e) ? [2, e[1], e[2], 0] : [0, 0, 0, 0], two), { className: "push" })), ...body); item.dataset.item = id; return item;
  });
  const extra = [...modUsages, ...P.CONTROL.filter((u) => u !== 0xaf)].map((u) => { const e = keyEntry(u), text = nameOf(u); return source(btn(text, () => fillArmed({ e })), { e, text }); });
  const now = (w) => P.effective("base", draft.base, w.id), prio = box("prio", slot("p0", t("slot_key"), "", (w) => isKey(w) && P.canPriority(now(w)), (w) => assign(w.id, [...now(w).slice(0, 3), 1])));
  if (!demo && !(info.revision >= P.PRIORITY_FROM)) prio.append(help(t("prio_old", { n: P.PRIORITY_FROM }), "warn"));
  return [el("div", { className: "stack" }, prio,
      pair("rs", "↕", 12, 0), pair("socd", "↔", 11, 3),
      box("dks", slot("d0", t("slot_key"), "", (w) => isKey(w) && isOut(w), addDks)),
      box("tap", slot("t0", t("slot_key"), labelOf(tap[0]), isKey, setTap(0)), link("→"), slot("t1", t("tap"), nameOf(tap[1]), isOut, setTap(1)), slot("t2", t("hold"), nameOf(tap[2]), isOut, setTap(2))),
      box("toggle", slot("g0", t("slot_key"), "", (w) => isKey(w) && isOut(w), (w) => assign(w.id, [10, usageOf(w), 0, 0])))),
    el("div", { className: "stack" }, el("section", { className: "card" }, el("h2", {}, t("adv_list")), ...(items.length ? items : [help(t("adv_none"))])),
      el("section", { className: "card" }, el("h2", {}, t("adv_extra")), el("div", { className: "pal wide" }, ...extra)))];
}
/** Four keys against four depths. A cell says what a key does when the travel passes that depth. */
function dksEditor(id, n) {
  const d = P.getDks(draft.dks, n), set = (tag, patch) => edit(tag, () => P.setDks(draft.dks, n, { ...P.getDks(draft.dks, n), ...patch }));
  const point = (i) => t("dks_p_" + (i + 1)), put = (list, k, v) => list.map((x, j) => j === k ? v : x);
  const cell = (k, p) => {
    const v = d.acts[k][p], b = btn(v ? t(["", "dks_tap", "dks_hold"][v]) : "–", () => set("", { acts: put(d.acts, k, put(d.acts[k], p, (v + 1) % (p < 3 ? 3 : 2))) }), { className: "cell" + (v ? " on" : ""), disabled: !d.keys[k][1] && !d.keys[k][0] });
    b.dataset.f = `dks${id}-${k}-${p}`; b.setAttribute("aria-label", `${t("dks_key", { n: k + 1 })}, ${point(p)}: ${v ? b.textContent : t("nothing")}`); return el("td", {}, b);
  };
  const key = (k) => { const [m, u] = d.keys[k], has = m || u; return el("tr", {}, el("td", {}, slot(`dks${id}-${k}`, t("dks_key", { n: k + 1 }), has ? P.describe([2, m, u, 0], t) : "", isOut, (w) =>
    set("", { keys: put(d.keys, k, [0, usageOf(w)]), acts: d.acts[k].some(Boolean) ? d.acts : put(d.acts, k, [1, 0, 0, 0]) }))), ...[0, 1, 2, 3].map((p) => cell(k, p))); };
  return [el("div", { className: "slots" }, el("kbd", {}, labelOf(id))), help(t("dks_cells")),
    el("div", { className: "scroll" }, el("table", { className: "dks" }, el("thead", {}, el("tr", {}, el("th", {}), ...d.points.map((v, i) => el("th", {}, (i < 2 ? "↓ " : "↑ ") + (v / 10).toFixed(1) + " mm")))), el("tbody", {}, ...[0, 1, 2, 3].map(key)))),
    ...d.points.map((v, i) => slider(point(i), v * 10, 10, 330, (x) => set(`dks${n}-${i}`, { points: P.movePoint(P.getDks(draft.dks, n).points, i, Math.round(x / 10)) }), null, "", 10))];
}
function holdTime(id, e) {
  const n = el("b", {}, e[3] * 10 + " ms"), r = el("input", { type: "range", min: 10, max: Math.max(50, e[3]), step: 1, value: e[3], oninput: () => { n.textContent = r.value * 10 + " ms"; }, onchange: () => assign(id, [e[0], e[1], e[2], +r.value]) });
  r.dataset.f = "hold" + id; return el("label", { className: "f" }, el("span", { className: "row" }, t("hold_time"), n), r);
}

// ---- travel ------------------------------------------------------------------
function rtPage() {
  const ids = [...picked], n = ids.length;
  if (!n) return [el("section", { className: "card", style: "grid-column:1/-1" }, el("h2", {}, t("rt_pick")), help(t("rt_pick_help")))];
  const all = ids.map((id) => P.getRt(draft.rt, id)), v = all[0], on = !!(v.press || v.release), two = split || v.press !== v.release;
  const change = (tag, patch) => edit("rt" + tag, () => {
    for (const id of picked) { const r = { ...P.getRt(draft.rt, id), ...patch }; if (!r.press !== !r.release) r.press = r.release = r.press || r.release; P.setRt(draft.rt, id, r); }
  });
  const act = (x) => change("act", { act: x }), pos = (x) => Math.max(0, Math.min(100, x / TRAVEL * 100)) + "%";
  const gauge = el("div", { className: "gauge big" }), depth = el("i", { className: "depth" }), marks = el("div");
  gauge.append(depth, ...[1, 2, 3].map((x) => el("i", { className: "tick", style: `top:${pos(x * 100)}` }, x + " mm")), marks);
  const pair = (key, x) => split || P.getRt(draft.rt, ids[0]).press !== P.getRt(draft.rt, ids[0]).release ? { [key]: x } : { press: x, release: x };
  const moves = { act: (x) => act(Math.max(10, Math.min(330, Math.round(x / 5) * 5))),
    press: (x) => change("p", pair("press", Math.max(2, Math.min(200, x - P.getRt(draft.rt, ids[0]).act)))), release: (x) => change("r", pair("release", Math.max(2, Math.min(200, P.getRt(draft.rt, ids[0]).act - x)))) };
  drawGauge = () => {
    const r = P.getRt(draft.rt, ids[0]), h = (name, at, text) => { const n = el("div", { className: "handle " + name, style: `top:${pos(at)}`, title: t(name) }, el("span", {}, text)); n.dataset.h = name; return n; };
    marks.replaceChildren(...(r.press ? [el("i", { className: "band up", style: `top:${pos(r.act - r.release)};bottom:calc(100% - ${pos(r.act)})` }), el("i", { className: "band dn", style: `top:${pos(r.act)};bottom:calc(100% - ${pos(r.act + r.press)})` }),
      h("release", r.act - r.release, "↑ " + mm(r.release)), h("press", r.act + r.press, "↓ " + mm(r.press))] : []), h("act", r.act, mm(r.act)));
    for (const [f, x] of [["act", r.act], ["press", r.press], ["release", r.release]]) for (const n of $("panel").querySelectorAll(`[data-g="${f}"]`)) if (n !== document.activeElement || !live) n.value = n.type === "range" ? x : mm(x);
  };
  drawGauge();
  gauge.onpointerdown = (e) => {
    const move = moves[e.target.closest("[data-h]")?.dataset.h || "act"], b0 = gauge.getBoundingClientRect();
    const at = (x) => { live = true; try { move(Math.round((x.clientY - b0.top) / b0.height * TRAVEL)); } finally { live = false; } };
    const up = () => { removeEventListener("pointermove", at); removeEventListener("pointerup", up); removeEventListener("pointercancel", up); render(); };
    e.preventDefault(); document.activeElement?.blur?.(); if (!e.target.closest("[data-h]")) at(e);
    addEventListener("pointermove", at); addEventListener("pointerup", up); addEventListener("pointercancel", up);
  };
  const mixed = all.some((r) => r.act !== v.act || r.press !== v.press || r.release !== v.release || r.continuous !== v.continuous), max = Math.max(200, v.press, v.release);
  return [el("section", { className: "card" }, el("h2", {}, n === 1 ? P.keyById.get(ids[0]).label : t("selected", { n })), mixed && help(t("mixed"), "warn"),
    el("div", { className: "travel" }, gauge, el("div", {}, slider(t("act"), v.act, 10, Math.max(330, v.act), act, null, "act"), help(t("act_help")), help(t("drag_gauge")), v.act < 40 && help(t("act_low"), "warn")))),
  el("section", { className: "card" }, sw(t("rt"), t("rt_help"), on, (x) => change("", x ? { press: 15, release: 15 } : { press: 0, release: 0 })),
    ...(on ? [two ? slider(t("press"), v.press, 2, max, (x) => change("p", { press: x }), [t("fast"), t("slow")], "press") : slider(t("press") + " / " + t("release").toLowerCase(), v.press, 2, max, (x) => change("pr", { press: x, release: x }), [t("fast"), t("slow")], "press"),
      two && slider(t("release"), v.release, 2, max, (x) => change("r", { release: x }), [t("fast"), t("slow")], "release"),
      draft.game[G.stability] && Math.min(v.press, v.release) < 15 ? el("div", { className: "row" }, help(t("stability_warn"), "warn"), btn(t("turn_off"), () => edit("", () => { draft.game[G.stability] = 0; }))) : null,
      sw(t("split"), null, two, (x) => { split = x; x ? render() : change("", { release: v.press }); }),
      sw(t("continuous"), t("continuous_help"), v.continuous, (x) => change("", { continuous: x }))] : []))];
}

// ---- live travel -------------------------------------------------------------
let streaming = null, syncing = false, sim = null, focus = null, recent = [], trace = [], ticking = 0;   // trace: recent presses of the key being shown
const presses = new Map(), WINDOW = 5000, GONE = 300;                    // the firmware goes quiet when a key is released
const wantsLive = () => !!saved && (isLive() || (isRt() && wayNow() !== "air")) && !document.hidden;     // over 2.4G only where it is the point of the page
/** Over the cable the keyboard sends by itself, but not through the program. */
const pushes = (k) => k.link.live && !k.link.asks;
/** Switches the stream on or off to match the page. After connecting the state is unknown, so it is always sent once. */
async function syncStream() {
  if (wantsLive() && !ticking) ticking = requestAnimationFrame(tick);
  if (syncing || busy || demo || lost || !kb?.device.opened || !kb.measures) return;
  syncing = true; if (!pushes(kb)) return fetchTravel(kb).finally(() => { syncing = false; });
  try { while (kb.device.opened && !busy && streaming !== wantsLive()) { const on = wantsLive(); await kb.stream(on); streaming = on; } }
  catch (e) { log("log_live", { why: why(e) }); } finally { syncing = false; }
}
/** Keeps the line free while something else is sent. */
async function quiet() { if (streaming && pushes(kb)) await kb.stream(false); streaming = false; }
/** Over 2.4G and Bluetooth the page keeps asking. The samples carry their time, so the curve is right although they come in bunches (steady.js). */
let steady = null;
async function fetchTravel(from) {
  steady = new Steady();
  let bad = 0, last = performance.now(), heard = last; const quietFor = () => performance.now() - heard, on = () => from === kb && kb.device.opened && !busy && !demo && wantsLive();
  while (on() && (bad < 2 || quietFor() < 6000) && performance.now() - last < 300000) {                                 // asking keeps the keyboard awake, so not for ever
    try { const l = await from.travel(), now = performance.now(); if (!on()) break; streaming = true; bad = 0; heard = now; if (l.length) last = now; steady.add(l, l.clock, now); await new Promise((r) => setTimeout(r, 10)); }
    catch (e) { if (!bad++) log("log_live", { why: why(e) }); await new Promise((r) => setTimeout(r, 200)); }
  }
  if (from === kb) { streaming = false; if (bad > 1 && wayNow() === "air") gone(); else if (bad) setTimeout(check); }
}
function feed({ id, depth }, now = performance.now()) {
  let p = presses.get(id);
  if (p && !p.end && (depth < 5 || now - p.at > GONE)) { if (depth < 5) p.at = now; release(p); }   // two quick taps are two presses
  if (!p || p.end) { if (depth < 5) return; presses.set(id, p = { id, start: now, peak: 0, points: [[now, 0]], end: 0 }); if (focus !== id) trace = []; focus = id; trace.push(p); }
  p.at = now; p.depth = depth; p.peak = Math.max(p.peak, depth); p.points.push([now, depth]);
  if (p.points.length > 6000) p.points.splice(0, 1000);
}
function release(p) { p.end = p.at; p.depth = 0; p.points.push([p.at, 0]); recent.unshift({ id: p.id, peak: p.peak, ms: Math.round(p.end - p.start) }); recent.length = Math.min(recent.length, 8); drawRecent(); }
function tick(now) {
  ticking = 0; if (!wantsLive()) return;
  if (steady) for (const s of steady.due(now)) feed(s, s.at);
  if (sim) { sim.depth = Math.max(0, Math.min(TRAVEL, sim.depth + (sim.down ? 2 : -2) * Math.min(100, now - (sim.at ?? now - 16)))); sim.at = now; if (sim.depth) feed(sim, now); else { const p = presses.get(sim.id); if (p && !p.end) { p.at = now; release(p); } sim = null; } }
  for (const p of presses.values()) if (!p.end && now - p.at > GONE) release(p);
  for (const [id, p] of presses) {
    const n = $("board").querySelector(`[data-key="${id}"]`); if (!n) continue;
    n.querySelector(".fill").style.height = Math.min(100, p.depth / TRAVEL * 100) + "%"; n.classList.toggle("down", p.depth >= P.getRt(draft.rt, id).act);
    if (isLive()) n.querySelector("small").textContent = p.end ? "" : mm(p.depth);
  }
  if (focus !== null) drawLive(presses.get(focus), now);
  ticking = requestAnimationFrame(tick);
}
const svg = (tag, attrs, text) => { const n = document.createElementNS("http://www.w3.org/2000/svg", tag); for (const k in attrs) n.setAttribute(k, attrs[k]); if (text) n.textContent = text; return n; };
function drawLive(p, now) {
  const depth = $("panel").querySelector(".depth"); if (depth) depth.style.height = Math.min(100, p.depth / TRAVEL * 100) + "%";
  const chart = $("chart"); if (!chart || !isLive()) return;
  trace = trace.filter((x) => x === p || now - x.end < WINDOW);
  const act = P.getRt(draft.rt, p.id).act, w = chart.clientWidth, h = chart.clientHeight, x = (at) => 34 + (w - 34) * (1 - (now - at) / WINDOW), y = (v) => 10 + (h - 20) * Math.min(1, v / TRAVEL);
  $("livekey").textContent = P.keyById.get(p.id).label; $("livenow").textContent = mm(p.depth) + " mm"; $("livepeak").textContent = mm(p.peak) + " mm";
  $("liveact").style.display = ""; $("liveact").style.top = act / TRAVEL * 100 + "%"; $("liveact").firstChild.textContent = mm(act);
  const line = trace.flatMap((q) => q.points.filter(([at]) => now - at < WINDOW).map(([at, v]) => `${x(at).toFixed(1)},${y(v).toFixed(1)}`)); if (p.end) line.push(`${w},${y(0)}`);
  chart.setAttribute("viewBox", `0 0 ${w} ${h}`);
  chart.replaceChildren(...[0, 1, 2, 3].flatMap((v) => [svg("line", { x1: 34, x2: w, y1: y(v * 100), y2: y(v * 100), class: "grid" }), svg("text", { x: 0, y: y(v * 100) + 4 }, v + " mm")]),
    svg("line", { x1: 34, x2: w, y1: y(act), y2: y(act), class: "actline" }), svg("polyline", { points: line.join(" "), class: "trace" }));
}
function drawRecent() {
  const n = $("recent"); if (!n) return;
  n.replaceChildren(...recent.map((r) => el("tr", {}, el("td", {}, P.keyById.get(r.id).label), el("td", {}, mm(r.peak) + " mm"), el("td", {}, r.ms + " ms"))));
}
function livePage() {
  if (!demo && !kb?.measures) {
    const helper = kb?.revision >= 9, link = helper ? el("a", { href: "m60-bluetooth.cmd", download: "" }, t("bt_get")) : el("a", { href: "#/firmware" }, t("nav_fw"));       // an old program or an old firmware
    return [el("section", { className: "card", style: "grid-column:1/-1" }, el("h2", {}, t(helper ? "live_helper" : "live_old")), help(t(helper ? "live_helper_help" : "live_old_help")), el("div", { className: "row" }, link))];
  }
  const stat = (key, id) => el("div", { className: "now" }, el("span", { className: "help" }, t(key)), el("b", { id }, "–"));
  setTimeout(drawRecent);
  return [el("section", { className: "card" }, el("h2", { id: "livekey" }, t("live_press")), help(t(demo ? "live_demo" : "live_help")),
      el("div", { className: "stats" }, stat("live_now", "livenow"), stat("live_deep", "livepeak")),
      el("div", {}, el("div", { className: "gauge big still" }, el("i", { className: "depth" }), ...[1, 2, 3].map((x) => el("i", { className: "tick", style: `top:${x * 100 / TRAVEL * 100}%` }, x + " mm")), el("div", { id: "liveact", className: "handle act", style: "display:none" }, el("span", {}, ""))))),
    el("section", { className: "card" }, el("h2", {}, t("live_chart")), svg("svg", { id: "chart", role: "img", "aria-label": t("live_chart") }), el("h3", {}, t("live_recent")),
      el("table", {}, el("thead", {}, el("tr", {}, ...["slot_key", "live_deep", "live_time"].map((k) => el("th", {}, t(k))))), el("tbody", { id: "recent" })))];
}
document.addEventListener("visibilitychange", syncStream); for (const type of ["keydown", "pointerdown"]) addEventListener(type, syncStream);     // it may have stopped asking
addEventListener("pagehide", () => { if (streaming && kb && pushes(kb) && kb.device.opened) kb.stream(false).catch(() => {}); });
// While measuring, keys must not scroll the page or press buttons.
addEventListener("keydown", (e) => { if (isLive() && streaming && !e.ctrlKey && !e.altKey && !e.metaKey) e.preventDefault(); });

// ---- lights ------------------------------------------------------------------
let brush = "#ff0000", colorSure = true;          // colorSure: see readLight
const painting = () => isLed() && P.getLight(draft.light).mode === P.CUSTOM, SWATCHES = ["#ff0000", "#ff5000", "#ffff00", "#00ff00", "#00ffff", "#0000ff", "#ff0080", "#ffffff"];
const still = matchMedia("(prefers-reduced-motion: reduce)"), players = new Map(), playerOf = (key) => players.get(key) || players.set(key, new Player()).get(key);
let pictures = [], painted = 0, moving = 0;                             // pictures: [canvas, light to show]
function picture(id, light, width = 176) { const c = el("canvas", { width, height: Math.round(width / 3) }); c.setAttribute("aria-hidden", "true"); pictures.push([c, light, playerOf(id)]); return c; }
const HERO = { mode: 11, rgb: [255, 255, 255], multi: true, bright: 5, speed: 3, dir: 0 };
/** The photo: the chosen effect with its colour, brightness, speed and direction. */
function lightUp(now) {
  const l = P.getLight(draft.light), dim = (P.BRIGHT.find(([v]) => v === l.bright)?.[1] ?? 100) / 100, c = playerOf("board").at(still.matches ? 0 : now, l, draft.colors);
  glow($("glow"), c, l.mode === P.CUSTOM ? 1 : dim, spot, W);
}
function animate(now) {
  moving = 0; if (document.hidden || (saved && !isLed())) return;
  if (now - painted > 45) {                                             // about 20 pictures a second
    painted = now; if (saved) lightUp(now); else glow($("glow"), playerOf("hero").at(still.matches ? 0 : now, HERO), 1, spot, W);
    for (const [c, l, player] of pictures) if (c.isConnected) { const box = c.getBoundingClientRect(); if (box.bottom > 0 && box.top < innerHeight) paintPicture(c, player.at(still.matches ? 0 : now, l, draft?.colors)); }
  }
  moving = requestAnimationFrame(animate);
}
const move = () => { if (!moving) moving = requestAnimationFrame(animate); };
document.addEventListener("visibilitychange", move);
function colorPick(label, value, change) {
  const c = el("input", { type: "color", value, onchange: () => change(c.value) }); c.setAttribute("aria-label", label); c.dataset.f = "color";
  return el("div", { className: "row" }, c, ...SWATCHES.map((h) => { const b = toggleBtn("", h === value, () => change(h), "swatch"); b.style.background = h; b.setAttribute("aria-label", h); return b; }));
}
function ledPage() {
  const l = P.getLight(draft.light), { mode } = l, set = (patch) => edit("", () => P.setLight(draft.light, { ...P.getLight(draft.light), ...patch }));
  const pick = (m) => edit("", () => {
    const now = P.getLight(draft.light), hex = P.toHex(now.rgb); P.setLight(draft.light, { ...now, mode: m, bright: Math.max(2, now.bright), speed: Math.max(1, now.speed) });
    if (m === P.CUSTOM && P.KEYS.every((k) => !P.getColor(draft.colors, k.id).some(Boolean))) for (const k of P.KEYS) P.setColor(draft.colors, k.id, P.fromHex(hex));   // start lit, not dark
  });
  pictures = []; move();
  const tile = (m) => { const b = toggleBtn("", mode === m, () => pick(m), "fx"); b.append(picture(m, { ...l, mode: m, speed: Math.max(1, l.speed) }), el("span", {}, t("fx_" + m))); b.dataset.f = "fx" + m; return b; };
  const group = (title, list) => [el("h3", {}, t(title)), el("div", { className: "fxs" }, ...list.map(tile))];
  const options = (title, list, value, key) => [el("h3", {}, t(title)), el("div", { className: "row" }, ...list.map(([v, text]) => toggleBtn(text, value === v, () => set({ [key]: v }))))];
  const all = (rgb) => edit("", () => { for (const k of P.KEYS) P.setColor(draft.colors, k.id, rgb); });
  const side = [];
  if (mode === P.CUSTOM) side.push(el("h2", {}, t("led_paint")), help(t("led_paint_help")), colorPick(t("led_color"), brush, (h) => { brush = h; panel(); }),
    el("div", { className: "row" }, btn(t("led_fill"), () => all(P.fromHex(brush))), btn(t("led_clear"), () => all([0, 0, 0]))));
  else if (mode) {
    side.push(el("h2", {}, t("led_color")));
    if (P.NO_COLOR.includes(mode)) side.push(help(t("led_no_color")));
    else side.push(sw(t("led_multi"), null, l.multi, (on) => set({ multi: on })), !l.multi && colorPick(t("led_color"), P.toHex(l.rgb), (h) => set({ rgb: P.fromHex(h) })));
  }
  if (mode) side.push(...options("led_bright", P.BRIGHT.map(([v, p]) => [v, p + "%"]), l.bright, "bright"));
  if (!P.STILL.includes(mode)) side.push(...options("led_speed", [1, 2, 3, 4, 5].map((v) => [v, String(v)]), l.speed, "speed"));
  if (P.DIRECTED.includes(mode)) side.push(...options("led_dir", [[0, t("led_dir_0")], [1, t("led_dir_1")]], l.dir, "dir"));
  if (mode === 16 && l.dir && !demo && info.fw !== "new") side.push(help(t("led_flow"), "warn"));       // tools/patch_light.py
  const effects = el("section", { className: "card" }, ...group("led_steady", [0, 1, P.CUSTOM]), ...group("led_moving", P.EFFECTS.filter((m) => m > 1 && !P.REACTIVE.includes(m))), ...group("led_reactive", P.REACTIVE), help(t("led_note")));
  return [el("section", { className: "card" }, ...(mode ? side.filter(Boolean) : [help(t("led_off"))]), ...(demo || colorSure || P.getLight(draft.light).multi || !P.equal(saved.light, draft.light) ? [] : [help(t("led_unsure"), "warn")])), effects];
}

// ---- device, backup ----------------------------------------------------------
const span = (m) => m === 0 ? t("never") : m % 60 ? t("minutes", { n: m }) : t("hours", { n: m / 60 });
function devicePage() {
  const g = draft.game, set = (i) => (v) => edit("g" + i, () => { g[i] = +v; }), sleeps = [...P.SLEEP]; if (!sleeps.includes(g[G.sleep])) sleeps.unshift(g[G.sleep]);
  const notice = store.get("battery-notice") === "1", blocked = "Notification" in window && Notification.permission === "denied";
  return [
    el("section", { className: "card" }, el("h2", {}, t("sleep")), el("div", { className: "row" }, ...sleeps.map((m) => toggleBtn(span(m), g[G.sleep] === m, () => set(G.sleep)(m)))), help(t("sleep_help")), help(t("sleep_link"))),
    el("section", { className: "card" }, el("h2", {}, t("batt_title")), sw(t("batt_notify"), t("batt_help"), notice, async (on) => {
      if (on && "Notification" in window && Notification.permission === "default") await Notification.requestPermission();
      store.set("battery-notice", on && "Notification" in window && Notification.permission === "granted" ? "1" : "0"); render();
    }), blocked && help(t("batt_denied"), "warn"), el("div", { className: "row" }, notice && btn(t("batt_test"), () => notify(info.battery ?? 20)), installer && btn(t("batt_install"), async () => { const i = installer; installer = null; await i.prompt(); render(); })),
      el("h3", {}, t("batt_light")), help(t("batt_light_help"))),
    el("section", { className: "card" }, el("h2", {}, t("perf")), el("h3", {}, t("rate")), el("div", { className: "row" }, ...P.RATES.map((r, i) => toggleBtn(r + " Hz", g[G.rate] === i, () => set(G.rate)(i)))),
      sw(t("stability"), t("stability_help"), !!g[G.stability], set(G.stability)), sw(t("autocal"), t("autocal_help"), !!g[G.autocal], set(G.autocal)), sw(t("nkro"), null, !!g[G.nkro], set(G.nkro)),
      slider(t("dead_top"), g[G.top], 0, 100, set(G.top)), slider(t("dead_bottom"), g[G.bottom], 0, 100, set(G.bottom)))];
}
function download(b) {
  const a = el("a", { href: URL.createObjectURL(new Blob([JSON.stringify(b)], { type: "application/json" })), download: `mini60he-max-${new Date().toISOString().slice(0, 10)}.json` });
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function backupPage() {
  const restore = (text) => { try { const b = P.fromBackup(typeof text === "string" ? JSON.parse(text) : text); edit("", () => { draft = { ...draft, ...b }; }); status("restored"); } catch (e) { status(e.code || "err_backup", e.vars); } };
  const file = el("input", { type: "file", accept: ".json", hidden: true, onchange: async () => file.files[0] && restore(await file.files[0].text()) });
  return [el("section", { className: "card" }, el("h2", {}, t("nav_backup")), help(t("backup_help")), el("div", { className: "row" }, btn(t("download"), () => download(P.toBackup(saved)), { className: "main" }), btn(t("restore"), () => file.click()), btn(t("restore_last"), () => restore(before), { disabled: !before }), file))];
}

// ---- firmware ----------------------------------------------------------------
let latest = null, latestError = "", fetching = false;                   // latest: { revision, base, image }, checked against its hash
let job = null, carry = null;                                          // job: the update going on or just finished; carry: settings to write back after it
const flashing = () => !!job && !["done", "failed"].includes(job.phase);
async function getLatest() {
  if (latest || fetching) return; fetching = true; latestError = "";
  try {
    const get = async (f) => { const r = await fetch("firmware/" + f, { cache: "no-cache" }); if (!r.ok) throw new P.KbError("fw_fetch"); return r; };
    const info = await (await get("latest.json")).json(), image = new Uint8Array(await (await get(info.file)).arrayBuffer());
    if (!F.isImage(image) || await F.hash(image) !== info.sha256) throw new P.KbError("fw_fetch");
    latest = { ...info, image };
  } catch { latestError = "fw_fetch"; } finally { fetching = false; if (page === "fw") render(); }
}
function phase(name, at = 0) {
  if (job.phase !== name) { job = { ...job, phase: name, at }; if (name !== "done") status("fw_p_" + name); render(); }
  else { job.at = at; const p = $("panel").querySelector("progress"); if (p) { p.value = at; $("percent").textContent = Math.floor(at * 100) + "%"; } }
}
/** From the running firmware: checks the keyboard, keeps its settings, then asks for update mode. */
async function install(image) {
  if (busy || dirty().length) return;
  const from = kb;
  try {
    const port = (await navigator.hid.getDevices()).find(F.isPort) || (await navigator.hid.requestDevice({ filters: P.FILTERS })).find(F.isPort); if (!port) return;
    busy = true; job = { image }; phase("prepare");
    await quiet();
    if (!await kb.isModel()) throw new P.KbError("fw_model");
    const now = {}; for (const n of P.EDITABLE) now[n] = await load(n);
    carry = P.toBackup(now); download(carry); await kb.close();
    const device = await F.enter(navigator.hid, port);
    saved = draft = info = kb = null; past = []; future = [];
    if (device) await write(device); else phase("pick");
  } catch (e) { failed(e); if (from && kb === from && saved) { carry = null; await connect(from.device); } }
}
/** The usual way, on whatever link is open: the keyboard receives the new version while it runs, then restarts into it. Settings stay where they are. */
async function update(image) {
  if (busy || dirty().length) return;
  const on = kb; let sent = false, awake;
  try {
    busy = true; job = { image, air: true }; phase("prepare"); try { awake = await navigator.wakeLock?.request("screen"); } catch { /* the user keeps the computer awake */ }
    await quiet();
    if (await A.send(kb, image, phase)) {
      sent = true; phase("start"); await A.restart(kb);
      if (pushes(on)) { await kb.close().catch(() => {}); saved = draft = info = kb = null; past = []; future = []; }              // over USB it comes back as a new connection
      else await A.check(kb, image);
    }
    phase("done", 1); busy = false; status("fw_done"); render(); if (kb) await connect(kb.device); else later();
  } catch (e) { failed(e); if (sent) { job.restarted = true; render(); } else if (kb?.device.opened) ready(); }
  finally { awake?.release().catch(() => {}); }
}
async function pickBoot() {
  try { const [device] = await navigator.hid.requestDevice({ filters: [F.BOOT, P.PORT] }); if (!device) return; if (!device.opened) await device.open(); return device; }
  catch (e) { failed(e); }
}
async function write(device) {
  let awake; try { awake = await navigator.wakeLock?.request("screen"); } catch { /* the user keeps the computer awake */ }
  try { await F.flash(device, job.image, phase); phase("done", 1); busy = false; status("fw_done"); render(); later(); }
  catch (e) { failed(e, true); } finally { awake?.release().catch(() => {}); }
}
function failed(e, erased = false) { job = { ...job, phase: "failed", erased, why: e.code || e.message }; busy = false; status("fw_failed"); render(); }
/** The keyboard starts again after an update. If the browser still allows it, connect by itself. */
async function later() { for (let n = 0; n < 10 && !saved && !busy; n++) { await new Promise((r) => setTimeout(r, 1000)); if (hasProgram() && !program) program = await B.running(500); const d = (await navigator.hid.getDevices()).find((x) => P.linkFor(x)?.live); if (d && !saved && !busy) await connect(d); } }
async function putBack() {
  if (!carry) return;
  const b = P.fromBackup(carry); carry = null; edit("", () => { draft = { ...draft, ...b }; });
  if (!dirty().length) return; await save(); if (!dirty().length) { job = { ...job, restored: true }; render(); }
}
function fwPage() {
  getLatest();
  const card = (...kids) => el("section", { className: "card" }, ...kids.filter(Boolean)), line = (key, value) => el("div", { className: "now" }, el("span", { className: "help" }, t(key)), el("b", {}, value));
  if (flashing()) {
    const pick = job.phase === "pick", bar = el("progress", { max: 1 }); if (job.phase === "write") bar.value = job.at;
    return [card(el("h2", {}, t("fw_p_" + job.phase)), !pick && el("div", { className: "row" }, bar, el("span", { id: "percent" }, job.phase === "write" ? Math.floor(job.at * 100) + "%" : "")),
      help(t(pick ? "fw_pick_help" : "fw_wait"), pick ? "" : "warn"), pick && el("div", { className: "row" }, btn(t("fw_pick"), async () => { const d = await pickBoot(); if (d) write(d); }, { className: "main" }), btn(t("fw_stop"), () => { job = null; busy = false; status("idle"); render(); })))];
  }
  const open = !demo && !!kb?.device.opened, usb = open && kb.link.live, wait = !open || !!dirty().length || busy, file = el("input", { type: "file", accept: ".bin,.exe", hidden: true, onchange: async () => {
    if (!file.files[0]) return; const image = F.findImage(new Uint8Array(await file.files[0].arrayBuffer())); if (!image) return status("fw_file");
    chosen = { name: file.files[0].name, image }; render();
  } });
  const result = job?.phase === "done" ? card(el("h2", {}, t("fw_done")), help(t(saved ? (job.restored ? "fw_restored" : "fw_running") : carry ? "fw_reconnect_restore" : "fw_reconnect")), !saved && el("div", { className: "row" }, btn(t("connect"), () => search(), { className: "main" })))
    : job?.phase === "failed" ? card(el("h2", {}, t("fw_failed")), help(LANGS.en[job.why] ? t(job.why) : job.why, "warn"), help(t(job.restarted ? "fw_failed_restarted" : job.erased ? "fw_failed_erased" : "fw_failed_safe"))) : null;
  const why = demo ? "fw_need_real" : !open ? "fw_need_connect" : dirty().length ? "fw_need_save" : "";
  const main = card(el("h2", {}, t("nav_fw")),
    el("div", { className: "stats" }, line("fw_now", info?.fw ? running() : t("fw_unknown")), line("fw_latest", latest ? t("fw_name", { base: latest.base, n: latest.revision }) : latestError ? "–" : "…")),
    latestError && el("div", { className: "row" }, help(t(latestError), "warn"), btn(t("retry"), () => { latestError = ""; render(); })),
    why && help(t(why), "warn"), info?.fw === "new" && help(t("fw_up_to_date")),
    el("div", { className: "row" }, btn(t(info?.fw === "new" ? "fw_again" : info?.fw === "old" ? "fw_update" : "fw_install"), () => update(latest.image), { className: info?.fw === "new" ? "" : "main", disabled: wait || !latest }), !saved && btn(t("connect"), () => search(), { disabled: busy || !canConnect })),
    help(t("fw_keeps")), help(t("fw_risk"), "warn"));
  const own = card(el("h2", {}, t("fw_own")), help(t("fw_own_help")), el("div", { className: "row" }, btn(t("fw_choose"), () => file.click()), file, chosen && btn(t("fw_write_file", { name: chosen.name }), () => A.fits(chosen.image) ? update(chosen.image) : install(chosen.image), { disabled: wait || (!usb && !A.fits(chosen.image)) })), chosen && !usb && !A.fits(chosen.image) && help(t("fw_need_usb"), "warn"));
  const stuck = card(el("h2", {}, t("fw_stuck")), help(t("fw_stuck_help")), el("div", { className: "row" },
    btn(t("fw_rescue"), async () => { const image = chosen?.image || latest.image, d = await pickBoot(); if (d) { if (kb) await kb.close().catch(() => {}); saved = draft = info = kb = null; busy = true; job = { image, phase: "prepare" }; write(d); } }, { disabled: busy || !navigator.hid || !(chosen || latest) }),
    btn(t("fw_cable"), () => install(chosen?.image || latest.image), { disabled: wait || !usb || !(chosen || latest) }),
    btn(t("fw_leave"), async () => { const d = await pickBoot(); if (d) { await F.run(d); status("fw_left"); } }, { disabled: busy || !navigator.hid })));
  const erased = job?.phase === "failed" && job.erased;                  // then the way out comes first
  return [result, erased && stuck, main, card(el("h2", {}, t("fw_what")), el("ul", {}, ...t("fw_fixes").split("|").map((x) => el("li", {}, x)))), own, !erased && stuck, !saved && card(el("a", { href: "#/keys" }, t("fw_back")))].filter(Boolean);
}
let chosen = null;                                                       // a file of the user's own: { name, image }

// ---- drawing -----------------------------------------------------------------
function top() {
  const kids = [];
  if (page === "keys") {
    const s = el("div", { className: "seg" }, ...["base", "fn"].map((l) => toggleBtn(t("layer_" + l), layer === l, () => go({ layer: l }), "")));
    kids.push(s, btn(t("reset_layer"), () => edit("", () => { for (const k of P.KEYS) P.setEntry(draft[layer], k.id, [0, 0, 0, 0]); }), { className: "push", disabled: P.KEYS.every((k) => P.isDefault(layer, k.id, P.entry(draft[layer], k.id))) }));
  }
  if (page === "rt") for (const [name, ids] of [[t("all"), P.KEYS.map((k) => k.id)], ["WASD", [0x22, 0x31, 0x32, 0x33]], [t("letters"), P.KEYS.filter((k) => k.usage >= 4 && k.usage <= 0x1d).map((k) => k.id)], [t("none"), []]])
    kids.push(btn(name, () => { picked = new Set(ids); render(); }));
  $("top").className = "row"; $("top").hidden = !kids.length; $("top").replaceChildren(...kids);
}
function panel() {
  const f = document.activeElement?.dataset?.f; drawGauge = null;
  $("panel").className = ["device", "rt", "adv", "fw"].includes(page) ? "even" : "";
  $("panel").replaceChildren(...({ keys: keysPage, adv: advPage, rt: rtPage, live: livePage, led: ledPage, device: devicePage, backup: backupPage, fw: fwPage })[page]());
  if (f) { const n = $("panel").querySelector(`[data-f="${CSS.escape(f)}"]`); n?.focus(); }
}
/** Which of the three links the page is on. The state is also in words, not only in the colour of the dot. */
function drawVia() {
  if (!$("via")) return;                                                 // the browser still has an older index.html
  const now = (saved || reading) && !demo && kb ? kb.link.name : "", state = reading ? "read" : !now ? "" : lost ? "gone" : "on";
  const outdated = state && program > 0 && program < B.NEWEST;                // then the page cannot follow the keyboard
  const key = state && { on: "via_on", read: "via_read", gone: "via_gone" }[state];
  $("via").hidden = demo; $("via").className = state;
  $("via").replaceChildren(...[el("div", { className: "ways" }, ...P.LINKS.map((l) => el("span", { className: l.name === now && state !== "gone" ? "here" : "" }, l.name))), key && el("p", {}, t(key, { link: now })), outdated && el("a", { href: "m60-bluetooth.cmd", download: "", className: "warn", onclick: () => setUp() }, t("via_old"))].filter(Boolean));
}
function bar() {
  drawVia();
  $("savebar").hidden = !dirty().length && !future.length; $("save").disabled = busy || !dirty().length; $("discard").disabled = busy || !dirty().length;
  $("connect").textContent = t(saved && !demo && !lost ? "reload" : "connect");
  $("undo").disabled = busy || !past.length; $("redo").disabled = busy || !future.length; $("off").disabled = busy; $("connect").disabled = $("connect2").disabled = busy || !canConnect;
}
function render() {
  document.documentElement.lang = lang;
  for (const n of document.querySelectorAll("[data-t]")) n.textContent = t(n.dataset.t);
  $("connect").hidden = !saved || demo; $("undo").textContent = t("undo"); $("redo").textContent = t("redo"); $("lang").setAttribute("aria-label", t("language"));
  const alone = !saved && page === "fw";                                // the firmware page also works without a keyboard to read
  document.title = saved || alone ? `${t("nav_" + page)} – MINI60HE MAX` : "MINI60HE MAX";
  if (!saved) { pictures = []; $("board").replaceChildren(); $("stage").classList.remove("stick"); $("kb").classList.add("lit"); move(); }
  $("model").textContent = saved ? "MINI60HE MAX" : t("not_connected"); if (!saved) $("link").textContent = ""; $("off").hidden = !saved; $("off").textContent = t(demo ? "off_demo" : "disconnect");
  if (!!saved !== shown) { shown = !!saved; if (shown) { $("stage").classList.add("fresh"); setTimeout(() => $("stage").classList.remove("fresh"), 700); } }
  $("welcome").hidden = !!saved || alone; $("app").hidden = !saved && !alone; battery();
  if (alone) { $("nav").replaceChildren(); $("top").hidden = true; panel(); }
  else if (!saved) $("nav").replaceChildren();
  if (saved) {
    $("nav").replaceChildren(...["keys", "adv", "rt", "live", "led", "device", "backup", "fw"].map((p) => { const a = el("a", { href: address({ page: p, layer: "base" }) }, t("nav_" + p), p === "fw" && !demo && info.fw !== "new" && el("span", { className: "tag" }, t("fw_tag"))); if (p === page) a.setAttribute("aria-current", "page"); return a; }));
    const key = document.activeElement?.dataset?.key; top(); drawBoard(); panel(); if (key) $("board").querySelector(`[data-key="${key}"]`)?.focus();
  }
  bar(); syncStream();
}

const langs = () => $("lang").replaceChildren(...Object.entries(LANGS).map(([k, v]) => toggleBtn({ vi: "VI", en: "EN", zh: "中文" }[k], k === lang, () => { lang = k; store.set("lang", lang); langs(); render(); say[0] ? status(...say) : 0; if (saved && !say[0]) ready(); }, ""))); langs();
$("off").onclick = disconnect;
$("connect").onclick = $("connect2").onclick = () => search(); $("demo").onclick = () => { location.hash = format({ ...parse(location.hash), demo: true }); };
$("save").onclick = save; $("undo").onclick = () => step(past, future); $("redo").onclick = () => step(future, past);
$("discard").onclick = () => edit("", () => { draft = copy(saved); });
addEventListener("keydown", (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && saved && e.target.type !== "search") { e.preventDefault(); e.shiftKey ? step(future, past) : step(past, future); } });
addEventListener("beforeunload", (e) => { if (flashing() || (!demo && dirty().length)) e.preventDefault(); });
addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installer = e; if (page === "device" && saved) render(); });

/** Connects a keyboard that needs no question to the user. */
let probing = false, again = false;                                      // again: something was plugged in meanwhile
async function known() {
  if (probing) again = true; if (busy || demo || off || saved) return;
  probing = busy = true; again = false; bar(); let device = null;
  try {
    if (hasProgram()) program = await B.running(500);
    if (program < B.ALL) device = await allowed();
    if (!device && program) device = (await throughProgram(false)).device; else if (program) setUp();
  } finally { probing = busy = false; bar(); }
  if (demo || off || saved) return;
  wake(); if (device) return connect(device); if (say[0] === "looking") status("idle"); if (page === "fw") render(); if (again) known();
}
status(navigator.hid ? "idle" : "unsupported"); loadEffects().catch(() => { /* the pictures stay still, everything else works */ }); route();
if (navigator.hid) {
  navigator.hid.addEventListener("disconnect", (e) => { if (kb?.device === e.device && !flashing()) { if (saved && !demo) lost = true; status("unplugged"); bar(); check(); } });
  navigator.hid.addEventListener("connect", (e) => { if (P.linkFor(e.device) && !demo && !off) saved ? (wayNow() === "air" && P.linkFor(e.device).live && !busy ? connect(e.device) : check()) : known(); });
  known();
}
