// Transport and data formats for the MINI60HE MAX. No DOM here, so Node can test it.
/** Where the running firmware listens for "enter update mode" (docs/flash.js). Asked for together with the settings, so one permission covers both. */
export const PORT = { vendorId: 0x0c45, productId: 0x80a1, usagePage: 0xff67, usage: 0x61 };
export const LINKS = [
  { name: "USB", vendorId: 0x0c45, productId: 0x80a1, usagePage: 0xff68, usage: 0x61, report: 64, gap: 0, timeout: 600, live: true },
  { name: "2.4G", vendorId: 0x0c45, productId: 0xfefc, usagePage: 0xff80, usage: 0x01, report: 32, gap: 28, timeout: 900 },
  { name: "Bluetooth", vendorId: 0x0c45, productId: 0xfefe, usagePage: 0xffe0, usage: 0xffe4, report: 32, gap: 0, timeout: 60000, tries: 1 },   // docs/bluetooth.js; the program there repeats by itself
];
export const FILTERS = [...LINKS.filter((l) => l.name !== "Bluetooth"), PORT].map(({ vendorId, productId, usagePage, usage }) => ({ vendorId, productId, usagePage, usage }));
export const BLOCKS = {
  info: { read: 0x10, size: 56 },
  game: { read: 0x11, write: 0x21, size: 56 },
  base: { read: 0x12, write: 0x22, size: 512 },
  dks: { read: 0x18, write: 0x28, size: 512 },
  fn: { read: 0x16, write: 0x26, size: 512 },
  rt: { read: 0x17, write: 0x27, size: 1024 },
  colors: { read: 0x14, write: 0x24, size: 512 },
  light: { read: 0x13, write: 0x23, size: 16 },
};
export const EDITABLE = ["game", "dks", "base", "fn", "rt", "colors", "light"];

// Errors carry a code; the page turns it into the user's language.
export class KbError extends Error { constructor(code, vars = {}) { super(code); this.code = code; this.vars = vars; } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function linkFor(device) {
  if (device.link) return device.link;                                       // docs/bluetooth.js
  return LINKS.find((l) => l.vendorId === device.vendorId && l.productId === device.productId &&
    device.collections.some((c) => c.usagePage === l.usagePage && c.usage === l.usage)) || null;
}

export class Keyboard {
  constructor(device, { log = () => {}, tries = 5 } = {}) {
    this.device = device; this.link = linkFor(device); this.log = log; this.tries = this.link?.tries ?? tries;
    if (!this.link) throw new KbError("err_device");
    this.waiting = null; this.queue = Promise.resolve(); this.last = 0; this.retries = 0;
    this.onReport = (e) => this.#receive(new Uint8Array(e.data.buffer, e.data.byteOffset, e.data.byteLength));
  }
  async open() {
    if (!this.device.opened) await this.device.open();
    this.device.addEventListener("inputreport", this.onReport);
  }
  async close() {
    this.device.removeEventListener("inputreport", this.onReport);
    const w = this.waiting; if (this.device.opened) await this.device.close(); w?.fail(new KbError("err_lost"));     // nobody listens for that answer any more
  }
  // Only a reply with the same command and address counts. FA notifications and late replies are ignored.
  #receive(d) {
    if (d[0] === 0x55 && d[1] === 0xfb) { const p = parseTravel(d); if (p) this.onTravel?.(p); return; }
    const w = this.waiting;
    if (!w || d[0] !== 0x55 || d[1] !== w.cmd || d[2] !== w.len || (d[3] | d[4] << 8) !== w.addr) return;
    this.waiting = null; w.done(w.len ? d.slice(8, 8 + w.len) : d.slice(8));
  }
  async #exchange(cmd, addr, len, last, payload, tries = this.tries, hurry = 0) {
    const { report, gap } = this.link, timeout = hurry && gap > 1 ? hurry : this.link.timeout;        // hurry: a lost answer is not worth waiting for
    const out = new Uint8Array(report);
    out.set([0xaa, cmd, len, addr & 255, addr >> 8, 0, last ? 1 : 0, 0]);
    if (payload) out.set(payload, 8);
    let error;
    for (let n = 0; n < tries; n++) {
      if (!this.device.opened) throw new KbError("err_lost");
      const wait = this.last + gap * (n + 1) - Date.now();
      if (wait > 0) await sleep(wait);
      let timer;
      const reply = new Promise((done, fail) => {
        this.waiting = { cmd, addr, len, done, fail };
        timer = setTimeout(() => fail(new KbError("err_silent")), timeout);
      });
      reply.catch(() => {});
      try {
        await this.device.sendReport(0, out);
        return await reply;
      } catch (e) {
        error = e; this.retries++;
        this.log("log_retry", { cmd: cmd.toString(16), addr });
      } finally { clearTimeout(timer); this.waiting = null; this.last = Date.now(); }
    }
    throw error;
  }
  #serial(job) { const p = this.queue.then(job, job); this.queue = p.catch(() => {}); return p; }

  /** Can this link and this firmware measure? Over USB always, otherwise from patch 9 on. */
  get measures() { return !!this.link.live || this.device.version >= 4 && this.revision >= 9 || (this.revision >= 9 && (this.device.version ?? 3) >= 3); }                  // version: docs/bluetooth.js
  /** Live key travel over 2.4G and Bluetooth: what the keys did since the last question, oldest first. ago: ms. It stops by itself 2 s after the
   *  last question (tools/patch_travel.py). */
  travel() { return this.#serial(async () => parseSamples(await this.#exchange(0x19, 0, this.link.gap ? 24 : 0, true, null, this.link.gap && this.tries > 1 ? 4 : 2, 80))); }
  /** The same over USB: only flips a flag in RAM (checked in tests/emulate_travel.py); keys report while they are pressed. */
  stream(on) { return this.#serial(() => this.#exchange(on ? 0x66 : 0x67, 0, 0, false, null, 2)); }

  /** One command as it is, for updates (docs/air.js). step: payload bytes per message. */
  command(cmd, addr, len, payload, tries) { return this.#serial(() => this.#exchange(cmd, addr, len, true, payload, tries)); }
  get step() { return this.link.report - 8; }

  read(name, tries) { return this.#serial(() => this.#read(name, tries)); }
  async #read(name, tries) {
    const { read, size } = BLOCKS[name], step = this.link.report - 8, out = new Uint8Array(size);
    for (let a = 0; a < size; a += step) {
      const len = Math.min(step, size - a);
      out.set(await this.#exchange(read, a, len, a + len >= size, null, tries), a);
    }
    return out;
  }
  // Writes only the chunks that differ, then reads the block back and repairs it if needed.
  write(name, before, after, same = equal) { return this.#serial(async () => {
    const { write, size } = BLOCKS[name], step = this.link.report - 8;
    let now = before, sent = 0;
    for (let round = 0; round < 3; round++) {
      for (let a = 0; a < size; a += step) {
        const part = after.slice(a, Math.min(a + step, size));
        if (equal(part, now.slice(a, a + part.length))) continue;
        await this.#exchange(write, a, part.length, a + part.length >= size, part); sent++;
      }
      if (this.link.gap) await sleep(120);
      now = await this.#read(name);
      if (same(now, after)) return { data: now, sent };
      this.log("log_repair", { name });
    }
    throw new KbError("err_verify");
  }); }
  /** The read commands add any 16-bit offset to their block without a check, which reaches settings that have no command of their own. */
  async #peek(cmd, addr, size) {
    const step = this.link.report - 8, out = new Uint8Array(size);
    for (let a = 0; a < size; a += step) { const len = Math.min(step, size - a); out.set(await this.#exchange(cmd, addr + a, len, a + len >= size), a); }
    return out;
  }
  /** Which firmware runs: "stock", "old" (patched, before 0x195F8 held a sign and a revision) or "new". Reads its code, offsets from flash 0x9600. */
  firmware() { return this.#serial(async () => {
    const sign = await this.#peek(BLOCKS.base.read, 0xfff8, 8);
    this.revision = String.fromCharCode(...sign.slice(0, 4)) === "M60E" ? sign[4] : null;              // null: stock, or a patch without a number
    if (this.revision >= FW_REVISION) return "new";
    return equal(await this.#peek(BLOCKS.base.read, 0x3a44, 4), [0x17, 0x28, 0x2b, 0xd1]) ? "stock" : "old";                // 0xD044: the Bluetooth lights
  }); }
  /** Is this really a MINI60HE MAX? The name sits in the firmware at 0x16F8A (V1.53, also patched) or 0x16F7E (V1.52); other models may share the USB id. */
  isModel() { return this.#serial(async () => /^(.{12})?MINI60HE MAX/s.test(String.fromCharCode(...await this.#peek(BLOCKS.base.read, 0xd97e, 24)))); }
  #storedLight() { return this.#peek(BLOCKS.base.read, 0x200, 16); }                        // flash 0x9800, right after the base layer
  /** The light setting in use. Stock firmware answers "white, several colours" for most colours; then the stored colour is read, and over USB
   *  compared with what the lights show, because the colour key does not store its choice there. sure: false = that could not be compared. */
  readLight() { return this.#serial(async () => {
    const raw = await this.#read("light"), l = getLight(raw), data = new Uint8Array(16); setLight(data, l);
    if (tellsColor(raw) || !l.multi) return { data, sure: true };
    const own = getLight(await this.#storedLight());
    if (own.multi) return { data, sure: true };
    let sure = NO_COLOR.includes(l.mode);
    if (!sure && !this.link.gap) {
      const c = await this.#peek(BLOCKS.fn.read, 0x2522, 126 * 3);                          // RAM 0x20004BD0: R, G, B of 126 lights, before dimming
      const lit = Array.from({ length: 61 }, (_, i) => [c[i], c[126 + i], c[252 + i]]).filter((p) => p.some(Boolean));
      if (lit.filter((p) => toHex(p) !== toHex(own.rgb)).length * 4 > lit.length) return { data, sure: true };
      sure = lit.length > 0;
    }
    setLight(data, { ...l, rgb: own.rgb, multi: false }); return { data, sure };
  }); }
  /** The light command also makes the firmware load the per-key colours, so it is always sent, after them. */
  writeLight(want) { return this.#serial(async () => {
    for (let round = 0; round < 3; round++) {
      await this.#exchange(BLOCKS.light.write, 0, 16, true, want);
      await sleep(120);
      const data = await this.#storedLight();
      if (equal(data, want) && lightRuns(await this.#read("light"), want)) return { data, sent: 1 };
      this.log("log_repair", { name: "light" });
    }
    throw new KbError("err_verify");
  }); }
}

export const equal = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

// ---- keys -------------------------------------------------------------------
const row = (y, list) => { let x = 0; return list.map(([id, label, usage, w = 1]) => { const k = { id, label, usage, w, x, y }; x += w; return k; }); };
const run = (first, labels, usages) => [...labels].map((l, i) => [first + i, l, usages[i]]);
export const KEYS = [
  ...row(0, [[0, "Esc", 0x29], ...run(0x11, "1234567890-=", [0x1e, 0x1f, 0x20, 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x2d, 0x2e]), [0x5c, "Bksp", 0x2a, 2]]),
  ...row(1, [[0x20, "Tab", 0x2b, 1.5], ...run(0x21, "QWERTYUIOP[]", [0x14, 0x1a, 0x08, 0x15, 0x17, 0x1c, 0x18, 0x0c, 0x12, 0x13, 0x2f, 0x30]), [0x3c, "\\", 0x31, 1.5]]),
  ...row(2, [[0x30, "Caps", 0x39, 1.75], ...run(0x31, "ASDFGHJKL;'", [0x04, 0x16, 0x07, 0x09, 0x0a, 0x0b, 0x0d, 0x0e, 0x0f, 0x33, 0x34]), [0x4c, "Enter", 0x28, 2.25]]),
  ...row(3, [[0x40, "Shift", 0xe1, 2.25], ...run(0x41, "ZXCVBNM,./", [0x1d, 0x1b, 0x06, 0x19, 0x05, 0x11, 0x10, 0x36, 0x37, 0x38]), [0x4b, "R Shift", 0xe5, 2.75]]),
  ...row(4, [[0x50, "Ctrl", 0xe0, 1.25], [0x51, "Win", 0xe3, 1.25], [0x52, "Alt", 0xe2, 1.25], [0x53, "Space", 0x2c, 6.25],
    [0x54, "R Alt", 0xe6, 1.25], [0x56, "Menu", 0x65, 1.25], [0x57, "R Ctrl", 0xe4, 1.25], [0x55, "Fn", 0xaf, 1.25]]),
];
export const keyById = new Map(KEYS.map((k) => [k.id, k]));

// What the firmware puts in an empty Fn slot (read from its own table at 0x16C4A).
export const FW_REVISION = 13;                                     // REVISION in tools/patch_unique.py
const F = (code) => [13, 0, 0, code], K = (u, m = 0) => [2, m, u, 0], C = (v) => [3, v & 255, v >> 8, 0];
export const FN_DEFAULT = new Map([
  [0, F(1)], ...Array.from({ length: 12 }, (_, i) => [0x11 + i, K(0x3a + i)]), [0x20, K(0x35)],
  [0x21, F(2)], [0x22, F(3)], [0x23, F(4)], [0x24, F(5)], [0x25, K(0x17)], [0x26, K(0x1c)], [0x27, K(0x46)], [0x28, K(0x47)],
  [0x29, K(0x48)], [0x2a, K(0x13)], [0x2b, K(0x2f)], [0x2c, K(0x30)], [0x30, K(0x39)], [0x31, F(10)], [0x32, F(8)], [0x33, F(9)],
  [0x34, K(9)], [0x35, K(10)], [0x36, K(11)], [0x37, K(13)], [0x38, K(0x4a)], [0x39, K(0x4d)], [0x3a, K(0x4b)], [0x3b, K(0x4e)],
  [0x3c, F(11)], [0x40, K(0, 2)], [0x41, K(0x1d)], [0x42, K(0x1b)], [0x43, K(6)], [0x44, K(0x19)], [0x45, F(7)], [0x46, K(0x11)],
  [0x47, K(0x10)], [0x48, F(16)], [0x49, F(15)], [0x4a, K(0x49)], [0x4b, K(0x4c)], [0x4c, F(12)], [0x50, F(6)], [0x51, F(22)],
  [0x52, K(0, 4)], [0x53, K(0x2c)], [0x54, K(0, 0x40)], [0x55, K(0xaf)], [0x56, K(0x65)], [0x57, K(0, 0x10)], [0x5c, F(17)],
]);
export const entry = (map, id) => [...map.slice(id * 4, id * 4 + 4)];
export const setEntry = (map, id, e) => map.set(e, id * 4);
/** Does nothing on either firmware (an empty media report). [2,0,0,0] is not that: the key then types its own character.
 *  MOVED does nothing too, and marks a Fn key whose factory function now lives on another key. (tests/emulate_keys.py) */
export const NOTHING = [3, 0, 0, 0], MOVED = [3, 0, 0, 1], TAKEN = [3, 0, 0, 2];   // TAKEN: the same, set by the patched firmware itself (tools/patch_unique.py)
export const isNothing = (e) => e[0] === 3 && !e[1] && !e[2];
const isBare = (e) => e[0] === 2 && !e[1] && !e[2] && !e[3], eq = (a, b) => a.every((v, i) => v === b[i]);
/** Priority key (firmware patch 12, tools/patch_priority.py): an ordinary key or modifier whose last byte is 1, or 2 to leave the modifiers alone.
 *  While it is held the computer sees only this key. Older firmware takes it for an ordinary key. */
export const PRIORITY_FROM = 12, isPriority = (e) => e[0] === 2 && e[3] > 0;
export const canPriority = (e) => e[0] === 2 && (e[2] ? !e[1] && e[2] >= 4 && (e[2] < 0x78 || (e[2] >= 0xe0 && e[2] < 0xe8)) : !!e[1] && !(e[1] & e[1] - 1));
export const isEmpty = (e) => e.every((v) => v === 0);
export const isFnDefault = (id, e) => isEmpty(e) || (FN_DEFAULT.has(id) && FN_DEFAULT.get(id).every((v, i) => v === e[i]));
// The Fn block is read from RAM with defaults filled in, so "empty" and "default" are the same thing.
export function sameFn(a, b) {
  for (let id = 0; id < 128; id++) {
    const x = entry(a, id), y = entry(b, id);
    if (x.some((v, i) => v !== y[i]) && !(isFnDefault(id, x) && isFnDefault(id, y)) && keyById.has(id)) return false;
  }
  return true;
}

// Text the page shows for a usage. Words come from the language file (key "k_<hex>").
export const HID = { 0x2d: "-", 0x2e: "=", 0x2f: "[", 0x30: "]", 0x31: "\\", 0x33: ";", 0x34: "'", 0x35: "`", 0x36: ",", 0x37: ".", 0x38: "/",
  0x28: "Enter", 0x29: "Esc", 0x2a: "Backspace", 0x2b: "Tab", 0x39: "Caps Lock", 0x46: "Print Screen", 0x47: "Scroll Lock", 0x48: "Pause",
  0x49: "Insert", 0x4a: "Home", 0x4b: "Page Up", 0x4c: "Delete", 0x4d: "End", 0x4e: "Page Down", 0x4f: "→", 0x50: "←", 0x51: "↓", 0x52: "↑", 0x65: "Menu", 0xaf: "Fn" };
for (let i = 0; i < 26; i++) HID[4 + i] = String.fromCharCode(65 + i);
for (let i = 0; i < 10; i++) HID[0x1e + i] = "1234567890"[i];
for (let i = 0; i < 12; i++) HID[0x3a + i] = "F" + (i + 1);
const span = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
export const CHARS = [...span(0x04, 0x27), 0x2d, 0x2e, 0x2f, 0x30, 0x31, 0x33, 0x34, 0x35, 0x36, 0x37, 0x38];
export const CONTROL = [0x29, 0x2b, 0x39, 0x28, 0x2a, 0x2c, 0x49, 0x4c, 0x4a, 0x4d, 0x4b, 0x4e, 0x50, 0x51, 0x52, 0x4f, ...span(0x3a, 0x45), 0x46, 0x47, 0x48, 0x65, 0xaf];
export const MEDIA = [0xe9, 0xea, 0xe2, 0xcd, 0xb5, 0xb6, 0xb7, 0x223, 0x18a, 0x192, 0x194];
// Function codes, named after what the firmware's handler (0x2AE4) does with them. 1 = factory reset, shown but not offered.
export const FUNCS = [2, 3, 4, 5, 8, 9, 10, 22, 6, 7, 17, 11, 12, 15, 16];
export const MODS = [1, 2, 4, 8, 16, 32, 64, 128];
export const SOCD = [3, 1, 2, 4];

export const defaultEntry = (layer, id) => layer === "fn" ? FN_DEFAULT.get(id) || [0, 0, 0, 0]
  : (([u]) => u >= 0xe0 ? [2, 1 << (u - 0xe0), 0, 0] : [2, 0, u, 0])([keyById.get(id).usage]);
/** The base layer has three ways to say "factory": empty, a modifier bit, or the plain usage (what a real keyboard returns, also for Ctrl or Shift). */
export const isDefault = (layer, id, e) => layer === "fn" ? isFnDefault(id, e)
  : isEmpty(e) || isBare(e) || defaultEntry(layer, id).every((v, i) => v === e[i]) || (e[0] === 2 && !e[1] && !e[3] && e[2] === keyById.get(id).usage);
/** What the key does right now, factory assignment included. */
export const effective = (layer, map, id) => { const e = entry(map, id); return isDefault(layer, id, e) ? defaultEntry(layer, id) : isBare(e) ? defaultEntry("base", id) : e; };
export function sameBase(a, b) {
  for (let id = 0; id < 128; id++) {
    const x = entry(a, id), y = entry(b, id);
    if (x.some((v, i) => v !== y[i]) && !(keyById.has(id) && isDefault("base", id, x) && isDefault("base", id, y))) return false;
  }
  return true;
}

export const usageName = (u, t) => HID[u] || (u >= 0xe0 && u < 0xe8 ? t("mod_" + (1 << (u - 0xe0))) : u === 0x2c ? t("space") : "0x" + u.toString(16));
export function describe(e, t) {
  const [k, a, b, c] = e, u = (v) => usageName(v, t);
  if (k === 1) return t("mouse");
  if (isPriority(e)) return "★ " + describe([k, a, b, 0], t);
  if (k === 2) return [...MODS.filter((m) => a & m).map((m) => t("mod_" + m)), ...(b ? [u(b)] : [])].join(" + ") || t("nothing");
  if (isNothing(e)) return t("nothing");
  if (k === 3) { const v = a | b << 8; return MEDIA.includes(v) ? t("media_" + v.toString(16)) : t("media_other", { code: v.toString(16) }); }
  if (k === 6) return t("macro", { n: a + 1 });
  if (k === 8) return "DKS";
  if (k === 9) return `${u(b)} / ${u(a)}`;
  if (k === 10) return t("toggle_of", { key: u(a) });
  if (k === 11) return `${u(b)} ↔ ${u(c)}`;
  if (k === 12) return `${u(b)} ↕ ${u(c)}`;
  if (k === 13) return c === 1 || FUNCS.includes(c) ? t("func_" + c) : t("func_other", { code: c });
  return k ? t("other_kind", { code: k }) : t("nothing");
}

/** 55 FB, key id, calibrated, rest, bottom, raw, depth in 0.01 mm. The firmware sends nothing for a released key. */
export function parseTravel(d) {
  const depth = d[10] | d[11] << 8;
  return keyById.has(d[2]) && depth <= 400 ? { id: d[2], depth } : null;
}

/** count, now, then 3 bytes each: key id (bit 7 = bit 8 of the depth), depth in 0.01 mm, time; times in 4 ms, modulo 256. Depth 0: released. */
export function parseSamples(d) {
  const list = Array.from({ length: Math.min(d[0], Math.floor((d.length - 2) / 3)) }, (_, i) => { const [a, b, at] = d.slice(2 + 3 * i, 5 + 3 * i); return { id: a & 127, depth: b | a >> 7 << 8, ago: (d[1] - at & 255) * 4 }; })
    .filter((s) => keyById.has(s.id) && s.depth <= 500);
  return Object.assign(list, { clock: d[1] * 4 });                         // the keyboard's time, modulo 1024 ms
}

// ---- moving functions between keys ------------------------------------------
const put = (layer, map, id, e) => setEntry(map, id, isBare(e) ? NOTHING : isDefault(layer, id, e) ? [0, 0, 0, 0] : e);
const isPair = (e) => e[0] === 11 || e[0] === 12;                       // SOCD, Rappy Snappy
const pairOf = (map, e) => KEYS.filter((k) => { const o = entry(map, k.id); return o[0] === e[0] && o[2] === e[2] && o[3] === e[3]; });
/** A pair is stored on both keys, so changing one key ends it on both. */
export function unpair(map, id) {
  const old = entry(map, id); if (isPair(old)) for (const k of pairOf(map, old)) setEntry(map, k.id, [0, 0, 0, 0]);
}
export function assignKey(layer, map, id, e, also) {
  for (const x of [id, also]) if (x !== undefined && layer === "base") unpair(map, x);
  for (const x of [id, also]) if (x !== undefined) put(layer, map, x, e);
}
export function swapKeys(layer, map, a, b) {
  if (a === b) return;
  if (layer === "base") { unpair(map, a); unpair(map, b); }
  const x = effective(layer, map, a), y = effective(layer, map, b); put(layer, map, a, y); put(layer, map, b, x);
}
/** The other places that do e. Keyboard functions and media count on both layers, shortcuts such as F1 only within the Fn layer.
 *  Ordinary keys may be anywhere more than once, so they are not listed. */
export function holders(maps, layer, id, e) {
  const own = (x) => eq(e, defaultEntry("base", x)), solo = e[0] === 13 || (e[0] === 3 && !isNothing(e));
  if (!solo && (layer !== "fn" || e[0] !== 2 || own(id))) return [];
  return (solo ? ["base", "fn"] : ["fn"]).flatMap((l) => KEYS.filter((k) => (l !== layer || k.id !== id) && (solo || !own(k.id)) && eq(e, effective(l, maps[l], k.id)))
    .map((k) => ({ layer: l, id: k.id, was: entry(maps[l], k.id) })));
}
/** Puts e on a key and takes it off the places that had it. An all-zero e brings the factory function back. Returns the places it left. */
export function place(maps, layer, id, e) {
  const what = isEmpty(e) ? defaultEntry(layer, id) : e, left = holders(maps, layer, id, what);
  assignKey(layer, maps[layer], id, e);
  for (const h of left) {
    const def = defaultEntry(h.layer, h.id);
    setEntry(maps[h.layer], h.id, h.layer === "fn" && holders(maps, "fn", h.id, def).length ? MOVED : [0, 0, 0, 0]);
  }
  return left;
}
/** Keyboard functions that more than one key has. The page never makes these; the vendor's page and old backups do. */
export const twins = (maps) => FUNCS.map(F).map((e) => ({ e, at: ["base", "fn"].flatMap((l) => KEYS.filter((k) => eq(e, effective(l, maps[l], k.id))).map((k) => ({ layer: l, id: k.id }))) })).filter((x) => x.at.length > 1);
/** A factory function whose new key was given something else goes back home, so it can not get lost. */
export function settle(maps) {
  for (const k of KEYS) if ([MOVED, TAKEN].some((m) => eq(m, entry(maps.fn, k.id))) && !holders(maps, "fn", k.id, defaultEntry("fn", k.id)).length) setEntry(maps.fn, k.id, [0, 0, 0, 0]);
}
/** Keys with priority, DKS, tap/hold, toggle, SOCD or Rappy Snappy. A pair is one item with both key ids, in the stored order. */
export function advanced(map) {
  const out = [], done = new Set();
  for (const k of KEYS) {
    const e = entry(map, k.id); if (!([8, 9, 10, 11, 12].includes(e[0]) || isPriority(e)) || done.has(k.id)) continue;
    const ids = isPair(e) ? pairOf(map, e).sort((x, y) => (y.usage === e[2]) - (x.usage === e[2])).map((x) => x.id) : [k.id];
    ids.forEach((i) => done.add(i)); out.push({ ids, e });
  }
  return out;
}

// ---- Dynamic Key Travel (DKS) -----------------------------------------------
// The key holds [8, n]; record n has 4 depths in 0.1 mm (down, down, up, up), 4 keys as modifier + usage, and one byte per depth:
// bit 0-3 = tap key 1-4, bit 4-7 = hold it until the next depth. The last depth can only tap (checked in tests/emulate_pairs.py).
export const DKS_MAX = 32;
export const dksUsed = (map) => KEYS.map((k) => entry(map, k.id)).filter((e) => e[0] === 8).map((e) => e[1]);
export const dksFree = (map) => { const used = dksUsed(map); for (let n = 0; n < DKS_MAX; n++) if (!used.includes(n)) return n; return null; };
export function getDks(block, n) {
  const r = block.slice(n * 16, n * 16 + 16);
  return { points: [...r.slice(0, 4)], keys: [0, 1, 2, 3].map((i) => [r[4 + 2 * i], r[5 + 2 * i]]),
    acts: [0, 1, 2, 3].map((k) => [0, 1, 2, 3].map((p) => r[12 + p] >> k & 1 ? 1 : p < 3 && r[12 + p] >> (k + 4) & 1 ? 2 : 0)) };   // acts[key][depth]: 0 nothing, 1 tap, 2 hold
}
export function setDks(block, n, { points, keys, acts }) {
  block.set([...points, ...keys.flat(), ...[0, 1, 2, 3].map((p) => acts.reduce((b, a, k) => b | (a[p] === 1 ? 1 << k : a[p] === 2 && p < 3 ? 16 << k : 0), 0))], n * 16);
}
/** A new DKS key starts out as a normal key: key 1 is held from the first depth until it comes back up. */
export const newDks = (usage) => ({ points: [16, 30, 30, 16], keys: [[0, usage], [0, 0], [0, 0], [0, 0]], acts: [[2, 2, 2, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]] });
/** Moves one depth and pushes the others, so that up2 <= down1 < down2 and up2 < up1 <= down2. Otherwise the key would fire again and again. */
export function movePoint(points, i, v) {
  const p = [...points], low = [1, 2, 2, 1][i]; p[i] = Math.max(low, Math.min(low + 31, v));
  if (i === 3) { p[0] = Math.max(p[0], p[3]); p[2] = Math.max(p[2], p[3] + 1); }
  if (i === 1) { p[0] = Math.min(p[0], p[1] - 1); p[2] = Math.min(p[2], p[1]); } else p[1] = Math.max(p[1], p[0] + 1, p[2]);
  p[3] = Math.min(p[3], p[0], p[2] - 1); return p;
}

// ---- Rapid Trigger ----------------------------------------------------------
const u16 = (d, i) => d[i] | d[i + 1] << 8;
export function getRt(block, id) {
  const o = id * 8;
  return { continuous: !!(block[o + 1] & 1), act: u16(block, o + 2) || 150, press: u16(block, o + 4), release: u16(block, o + 6) };
}
export function checkRt({ act, press, release }) {
  if (![act, press, release].every(Number.isInteger)) return "rt_bad";
  if (act < 10 || act > 380) return "rt_act";
  if (!press !== !release) return "rt_pair";
  if (press && (press < 2 || press > 200 || release < 2 || release > 200)) return "rt_range";
  return null;
}
export function setRt(block, id, v) {
  const bad = checkRt(v); if (bad) throw new RangeError(bad);
  const o = id * 8;                                    // byte 0 (switch type) and the other flags stay as they are
  block[o + 1] = block[o + 1] & ~1 | (v.press && v.continuous ? 1 : 0);
  [v.act, v.press, v.release].forEach((n, i) => { block[o + 2 + 2 * i] = n & 255; block[o + 3 + 2 * i] = n >> 8; });
}

// ---- general settings -------------------------------------------------------
export const RATES = [125, 250, 500, 1000, 2000, 4000, 8000];
/** known: false for the cable with firmware before patch 11. Its answer has other bytes where the battery is over 2.4G. Level 255: not measured yet. */
export function parseInfo(d, known = true) {
  const bcd = (v) => (v >> 4) * 10 + (v & 15);
  return { version: `${d[9]}.${String(bcd(d[8])).padStart(2, "0")}`, mode: ["USB", "Bluetooth", "2.4G"][d[16]] || "?", battery: known && d[17] !== 255 ? Math.min(100, d[17]) : null, charging: known && !!d[18] };
}
export const SLEEP = [1, 2, 3, 5, 10, 15, 30, 60, 120, 240, 0];   // minutes, one byte; 0 = never (checked in tests/emulate_power.py)
export const GAME = { sleep: 3, rate: 5, top: 8, bottom: 9, stability: 11, autocal: 14, nkro: 17 };

// ---- lights -----------------------------------------------------------------
// 16 bytes: mode, R, G, B, 4 unused, several colours, brightness, speed, direction, 4 unused. Mode 1-19 = built-in effect, 0 = off, 0x80 = per-key colours.
// Which effect uses what comes from running them all (tests/emulate_light.py).
export const CUSTOM = 0x80, EFFECTS = Array.from({ length: 19 }, (_, i) => i + 1);
export const REACTIVE = [2, 3, 13, 14, 15], NO_COLOR = [0, 6, 8, CUSTOM], DIRECTED = [6, 9, 10, 11, 12, 16, 18, 19], STILL = [0, 1, CUSTOM];
export const BRIGHT = [[2, 25], [3, 40], [4, 63], [5, 100]];           // level, percent (table 0x17833; level 1 is dark)
/** The keyboard reports per-key colours as mode 20 and off as mode 21. */
const modeOf = (v) => v === 20 ? CUSTOM : v === 21 ? 0 : v;
export const getLight = (d) => ({ mode: modeOf(d[0]), rgb: [d[1], d[2], d[3]], multi: !!d[8], bright: d[9], speed: d[10], dir: d[11] ? 1 : 0 });
export function setLight(d, { mode, rgb, multi, bright, speed, dir }) { d.set([mode, ...rgb], 0); d.set([multi ? 1 : 0, bright, speed, dir], 8); }
/** The patched firmware marks its reply: the colour in it is the one in use. */
export const tellsColor = (d) => d[7] === 1;
/** Is the keyboard running this setting? Colours are compared through the stored copy. */
export function lightRuns(got, want) {
  const a = getLight(got), b = getLight(want); return a.mode === b.mode && a.bright === b.bright && a.speed === b.speed && a.dir === b.dir;
}
/** Per-key colours: key id, R, G, B at id * 4. A record with another id leaves the key dark. */
export const getColor = (d, id) => d[id * 4] === id ? [...d.slice(id * 4 + 1, id * 4 + 4)] : [0, 0, 0];
export const setColor = (d, id, rgb) => d.set([id, ...rgb], id * 4);
export const toHex = (rgb) => "#" + rgb.map((v) => v.toString(16).padStart(2, "0")).join("");
export const fromHex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

// ---- battery ----------------------------------------------------------------
/** Decides when to warn: once per step on the way down, again only after charging. */
export class BatteryWatch {
  constructor(steps = [20, 10, 5]) { this.steps = steps; this.reached = Infinity; }
  update({ battery, charging }) {
    if (battery === null) return null;
    if (charging || battery > this.steps[0] + 2) { this.reached = Infinity; return null; }
    const step = this.steps.filter((s) => battery <= s).pop();
    if (step === undefined || step >= this.reached || battery === 0) return null;
    this.reached = step; return step;
  }
}

// ---- backup -----------------------------------------------------------------
export function toBackup(blocks) {
  return { device: "MINI60HE MAX", format: 1, ...Object.fromEntries(EDITABLE.map((n) => [n, [...blocks[n]]])) };
}
export function fromBackup(o) {
  if (!o || o.device !== "MINI60HE MAX" || o.format !== 1) throw new KbError("err_backup");
  return Object.fromEntries(EDITABLE.filter((n) => !["dks", "colors", "light"].includes(n) || o[n]).map((n) => {          // older backups lack these
    if (!Array.isArray(o[n]) || o[n].length !== BLOCKS[n].size || !o[n].every((v) => Number.isInteger(v) && v >= 0 && v < 256)) throw new KbError("err_backup_part", { name: n });
    return [n, Uint8Array.from(o[n])];
  }));
}
