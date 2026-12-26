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
/** The version that knows all three links. */
export const NEWEST = 4;
/** The link the keyboard answers on: "usb", "air", "bt" or "" for none. */
export const where = (fetcher = get) => fetcher(BASE + "where", { cache: "no-store", signal: AbortSignal.timeout(3000) }).then((r) => r.ok ? r.text() : "");
/** where(), but Bluetooth is believed only while the keyboard answers: when it is switched off or moved, Windows holds the last message back for up to a
 *  minute, and the program says "bt" until then. The other two links are asked directly meanwhile. null: nothing answered within the patience. */
export function locator({ fetcher = get, patience = 2000, head = 600, fresh = 1200 } = {}) {
  const waiting = {}; let heard = -Infinity;
  const question = "aa10180000000100" + "0".repeat(48);                         // does not keep the keyboard awake
  const answers = (way) => waiting[way] ??= fetcher(BASE + "ask/" + way, { method: "POST", body: question, cache: "no-store" }).then((r) => r.ok, () => false).finally(() => { delete waiting[way]; });
  const yes = (way) => answers(way).then((ok) => ok ? way : new Promise(() => {}));
  return async () => {
    const way = await where(fetcher); if (way !== "bt" || Date.now() - heard < fresh) return way;
    const bt = yes("bt"), late = sleep(patience).then(() => null);
    const found = await Promise.race([bt, sleep(head).then(() => Promise.race([bt, yes("usb"), yes("air"), late]))]);
    if (found === "bt") heard = Date.now();
    return found;
  };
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
