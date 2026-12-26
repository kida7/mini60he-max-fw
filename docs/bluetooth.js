// The keyboard over Bluetooth, reached through a small program on this computer (m60-bluetooth.cmd installs it): it talks to the GATT service FFE0 of the
// keyboard, or, with patch 5 to 7, through the lock LEDs and consumer usages. The keyboard's side is tools/patch_bluetooth.py. It looks like a WebHID
// device to protocol.js. No DOM is needed to load this.
import { KbError } from "./protocol.js";
const BASE = "http://127.0.0.1:18088/", SCHEME = "m60-bluetooth:start";
/** The program is made for Windows. */
export const supported = () => /Windows/.test(globalThis.navigator?.userAgent ?? "");
const get = (...a) => fetch(...a), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Its version if it runs, otherwise 0. Version 3 passes live key travel on. */
export const running = (ms, fetcher = get) => fetcher(BASE + "hello", { cache: "no-store", signal: AbortSignal.timeout(ms) }).then(async (r) => r.ok ? +(await r.text()).split(" ")[1] || 1 : 0).catch(() => 0);
/** Waits for the program. One attempt may take long: Chrome could be asking for permission. */
export async function arrives(ms, { each = 3000, pause = 300, stop = () => false, fetcher } = {}) {
  for (const end = Date.now() + ms; Date.now() < end && !stop();) { if (await running(each, fetcher)) return true; await sleep(pause); }
  return false;
}
/** Asks the browser to start the program. Nothing happens if it is not installed, and the page is not told. A frame, so the page itself does not navigate. */
export function launch() { const f = document.createElement("iframe"); f.hidden = true; f.src = SCHEME; document.body.append(f); setTimeout(() => f.remove(), 30000); }

export class BluetoothKeyboard extends EventTarget {
  vendorId = 0x0c45; productId = 0xfefe; collections = [{ usagePage: 0xffe0, usage: 0xffe4 }]; opened = false;
  constructor(fetcher = get) { super(); this.fetcher = fetcher; }
  async open() { this.version = await running(3000, this.fetcher); if (!this.version) throw new KbError("bt_helper"); this.opened = true; }
  async close() { this.opened = false; }
  async sendReport(_, data) {
    let r, text; const body = [...data].map((v) => v.toString(16).padStart(2, "0")).join("");
    try { r = await this.fetcher(BASE + "ask", { method: "POST", body, cache: "no-store" }); text = await r.text(); } catch { throw new KbError("bt_helper"); }
    if (!r.ok) throw new KbError({ none: "bt_none", old: "bt_old", silent: "bt_silent" }[text] ?? "err_lost");
    const d = Uint8Array.from(text.match(/../g), (h) => parseInt(h, 16));
    this.dispatchEvent(Object.assign(new Event("inputreport"), { data: new DataView(d.buffer) }));
  }
}
