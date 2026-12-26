// The keyboard through a small program on this computer (m60-bluetooth.cmd installs it). Over Bluetooth there is no other way: it talks to the GATT service
// FFE0 of the keyboard, or, with patch 5 to 7, through the lock LEDs and consumer usages; the keyboard's side is tools/patch_bluetooth.py. From version 4 on
// it does the cable and the dongle too, and knows at once where the keyboard is: the browser forgets those two whenever they are unplugged, as they have no
// serial number. It looks like a WebHID device to protocol.js. No DOM is needed to load this.
import { KbError, LINKS } from "./protocol.js";
const BASE = "http://127.0.0.1:18088/", SCHEME = "m60-bluetooth:start";
/** The program is made for Windows. */
export const supported = () => /Windows/.test(globalThis.navigator?.userAgent ?? "");
const get = (...a) => fetch(...a), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Its version if it runs, otherwise 0. Version 3 passes live key travel on. */
export const running = (ms, fetcher = get) => fetcher(BASE + "hello", { cache: "no-store", signal: AbortSignal.timeout(ms) }).then(async (r) => r.ok ? +(await r.text()).split(" ")[1] || 1 : 0).catch(() => 0);
/** From ALL on it does all three links, from NEWEST on it also tells the page when the keyboard moves to another one.
 *  Version 5 did too, but said Bluetooth while only the radio chip was still connected there, so it is asked like version 4. */
export const ALL = 4, NEWEST = 6;
/** The link the keyboard answers on: "usb", "air", "bt" or "" for none. */
export const where = (fetcher = get) => fetcher(BASE + "where", { cache: "no-store", signal: AbortSignal.timeout(3000) }).then((r) => r.ok ? r.text() : "");
/** Tells moved() where the keyboard is ("usb", "air", "bt" or "") now and each time that changes, at once: the program holds the question until there is
 *  news. Ends when the program does. */
export async function listen(moved, fetcher = get) {
  try { for (let seen = 0; ;) {
    const r = await fetcher(BASE + "next/" + seen, { cache: "no-store", signal: AbortSignal.timeout(40000) }); if (!r.ok) return;
    const [n, way] = (await r.text()).split(" "); if (n && +n !== seen) { seen = +n; moved(way); }
  } } catch { /* it ended */ }
}
/** Asks the program to look for the keyboard on the dongle now; the news comes through listen(). */
export const look = (fetcher = get) => fetcher(BASE + "look", { cache: "no-store" }).catch(() => {});
/** For version 4. Which of these links does the keyboard answer on? null: none. The page asks itself instead of using where(), because the program then keeps asking on
 *  all three links, and steady questions are bad for 2.4G. One question per link at a time: when Bluetooth is off, Windows holds it for up to a minute. */
export function finder({ fetcher = get, patience = 2000 } = {}) {
  const waiting = {}, question = "aa10180000000100" + "0".repeat(48);           // does not keep the keyboard awake
  const answers = (way) => waiting[way] ??= fetcher(BASE + "ask/" + way, { method: "POST", body: question, cache: "no-store" }).then((r) => r.ok, () => false).finally(() => { delete waiting[way]; });
  return (ways) => new Promise((done) => {
    let left = ways.length; setTimeout(done, patience, null);
    for (const way of ways) answers(way).then((ok) => { left--; if (ok) done(way); else if (!left) done(null); });
  });
}
/** asks: travel is fetched, not sent by itself. The program repeats lost messages. */
const WAYS = { usb: { ...LINKS[0], report: 32, timeout: 60000, tries: 1, asks: true }, air: { ...LINKS[1], gap: 1, timeout: 60000, tries: 1 }, bt: LINKS[2] };
export const wayOf = (link) => Object.keys(WAYS).find((w) => WAYS[w].name === link.name);
/** Waits for the program. One attempt may take long: Chrome could be asking for permission. */
export async function arrives(ms, { each = 3000, pause = 300, stop = () => false, fetcher, least = 1 } = {}) {
  for (const end = Date.now() + ms; Date.now() < end && !stop();) { if (await running(each, fetcher) >= least) return true; await sleep(pause); }
  return false;
}
/** Asks the browser to start the program. Nothing happens if it is not installed, and the page is not told. A frame, so the page itself does not navigate. */
export function launch() { const f = document.createElement("iframe"); f.hidden = true; f.src = SCHEME; document.body.append(f); setTimeout(() => f.remove(), 30000); }

export class BluetoothKeyboard extends EventTarget {
  vendorId = 0x0c45; productId = 0xfefe; collections = [{ usagePage: 0xffe0, usage: 0xffe4 }]; opened = false;
  constructor(fetcher = get, way = "") { super(); this.fetcher = fetcher; this.way = way; if (way) this.link = WAYS[way]; }
  async open() { this.version = await running(3000, this.fetcher); if (!this.version) throw new KbError("bt_helper"); this.opened = true; }
  async close() { this.opened = false; }
  async sendReport(_, data) {
    let r, text; const body = [...data].map((v) => v.toString(16).padStart(2, "0")).join("");
    try { r = await this.fetcher(BASE + (this.way ? "ask/" + this.way : "ask"), { method: "POST", body, cache: "no-store" }); text = await r.text(); } catch { throw new KbError("bt_helper"); }
    if (!r.ok) throw new KbError((this.way && this.way !== "bt" ? { silent: "err_silent" } : { none: "bt_none", old: "bt_old", silent: "bt_silent" })[text] ?? "err_lost");
    const d = Uint8Array.from(text.match(/../g), (h) => parseInt(h, 16));
    this.dispatchEvent(Object.assign(new Event("inputreport"), { data: new DataView(d.buffer) }));
  }
}
