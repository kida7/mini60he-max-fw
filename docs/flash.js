// Writes firmware over USB. No DOM here, so Node can test it.
// The keyboard's boot ROM does the work: 64-byte feature reports without a report id. The order, sizes and pauses are those of the vendor's
// updater for this chip (SONiX SN34F280).
import { KbError, PORT } from "./protocol.js";
export const SIZE = 0x7e000, PAGE = 64;
export const BOOT = { vendorId: 0x0c45, productId: 0x7210 };                                   // the boot ROM, when it shows up as a device of its own
export const isPort = (d) => d.vendorId === PORT.vendorId && d.productId === PORT.productId && d.collections.some((c) => c.usagePage === PORT.usagePage && c.usage === PORT.usage);
export const isBoot = (d) => d.vendorId === BOOT.vendorId && d.productId === BOOT.productId;

const ENTER = [0xaa, 0x55, 0xa5, 0x5a, 0xff, 0x00, 0x33, 0xcc], ACK = 0xfafafafa;
const VERSION = 1, UNLOCK = 2, SECURITY = 3, ERASE = 4, PROGRAM = 5, SUM = 6, RUN = 7;
export const pace = { scale: 1 };                                                             // the tests run without the pauses
const sleep = (ms) => new Promise((r) => setTimeout(r, ms * pace.scale));
// Short pauses must stay short in a tab in the background, where timers are slowed down to one a second.
const channel = globalThis.MessageChannel && new MessageChannel(); let turn = null;
if (channel) { channel.port1.onmessage = () => turn?.(); channel.port1.unref?.(); }
async function pause(ms) { const end = performance.now() + ms * pace.scale; channel.port1.ref?.(); while (performance.now() < end) await new Promise((r) => { turn = r; channel.port2.postMessage(0); }); channel.port1.unref?.(); }

const u32 = (b, a) => (b[a] | b[a + 1] << 8 | b[a + 2] << 16 | b[a + 3] << 24) >>> 0;
/** Sum of all 16-bit words, as the boot ROM counts it. */
export function sum(b) { let s = 0; for (let i = 0; i < b.length; i += 2) s = s + (b[i] | b[i + 1] << 8) & 0xffff; return s; }
export const hash = async (b) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", b))].map((x) => x.toString(16).padStart(2, "0")).join("");

const NAME = [...new TextEncoder().encode("MINI60HE MAX")];
const has = (b, text) => { for (let i = b.indexOf(text[0]); i >= 0; i = b.indexOf(text[0], i + 1)) if (text.every((c, n) => b[i + n] === c)) return true; return false; };
/** A whole image for this keyboard: size, start of the vector table, the marker at the end, and the model's name. */
export function isImage(b) {
  if (b.length !== SIZE) return false;
  const stack = u32(b, 0), reset = u32(b, 4);
  return stack > 0x20000000 && stack <= 0x20020000 && stack % 4 === 0 && reset % 2 === 1 && reset < SIZE && u32(b, SIZE - 4) === 0xaaaa5555 && has(b, NAME);
}
/** The image in a file: the file itself, or the one inside the vendor's updater. */
export function findImage(b) {
  if (isImage(b)) return b;
  for (let i = b.indexOf(0x55); i >= 0; i = b.indexOf(0x55, i + 1))
    if (b[i + 1] === 0x55 && b[i + 2] === 0xaa && b[i + 3] === 0xaa && i + 4 >= SIZE) { const c = b.slice(i + 4 - SIZE, i + 4); if (isImage(c)) return c; }
  return null;
}

async function send(device, bytes) { const r = new Uint8Array(PAGE); r.set(bytes); await device.sendFeatureReport(0, r); }
/** The reply to a command, or null. The browser may put the (zero) report id in front. */
async function reply(device, cmd) {
  const v = await device.receiveFeatureReport(0), b = new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
  for (const at of [0, 1]) if (b.length >= at + 16 && b[at] === cmd && b[at + 1] === 0xaa && b[at + 2] === 0x55 && !b[at + 3]) return b.slice(at);
  return null;
}
/** Waits for the reply to a command, for one that says "done" if `ack`. */
async function wait(device, cmd, ms, ack = false, every = 200) {
  const end = performance.now() + ms * pace.scale;
  for (;;) {
    const r = await reply(device, cmd).catch(() => null); if (r && (!ack || u32(r, 4) === ACK)) return r;
    if (!device.opened) throw new KbError("fw_lost"); if (performance.now() >= end) return null; await sleep(every);
  }
}
const command = (cmd, ...rest) => [cmd, 0xaa, 0x55, 0, ...rest], u16 = (v) => [v & 255, v >> 8];

/** Is the boot ROM for our chip on the other end? null: no answer, so not in update mode. */
export async function chip(device) {
  try { await send(device, command(VERSION)); await pause(10); const r = await reply(device, VERSION); return r && { ours: r[8] === 0x20 && r[9] === 8, option: [r[12], r[13]] }; }
  catch { return null; }
}
/** Asks the running firmware for update mode. Returns the device to go on with, or null if it came back as a new device this page may not open yet. */
export async function enter(hid, port, { tries = 12, every = 250 } = {}) {
  if (!port.opened) await port.open();
  if (await chip(port)) return port;
  await send(port, ENTER);
  for (let n = 0; n < tries; n++) {
    await sleep(every);
    const boot = (await hid.getDevices()).find(isBoot);
    for (const d of [boot, port]) if (d) { try { if (!d.opened) await d.open(); if (await chip(d)) return d; } catch { /* still coming up */ } }
  }
  if (port.opened && await hid.getDevices().then((l) => l.includes(port)) && await answers(port)) throw new KbError("fw_refused");
  return null;
}
/** Does the running firmware still answer here? Then it did not leave for update mode. */
const answers = (port) => port.receiveFeatureReport(0).then(() => true, () => false);

async function once(device, image, progress) {
  const who = await chip(device);
  if (!who) throw new KbError("fw_silent"); if (!who.ours) throw new KbError("fw_chip");
  progress("erase", 0);
  await pause(20); await send(device, command(UNLOCK));
  await pause(20); await send(device, command(SECURITY, ...who.option, 0, 0));
  await pause(20); await send(device, command(ERASE, 0, 0, 0, 0, ...u16(SIZE / 1024)));
  await sleep(1000);
  const erased = await wait(device, ERASE, 20000, true); if (!erased || erased[8] || erased[9]) throw new KbError("fw_erase");
  const count = SIZE / PAGE;
  await send(device, command(PROGRAM, 0, 0, 0, 0, ...u16(count))); await pause(10);
  const ready = await wait(device, PROGRAM, 2000, true); if (!ready) throw new KbError("fw_write");
  for (let n = 0; n < count; n++) {
    // The boot ROM only counts blocks. A block that failed is sent again, so that it always gets enough of them and listens to commands afterwards;
    // if it had arrived after all, the checksum is wrong and the round is repeated.
    for (let k = 0; ; k++) try { await device.sendFeatureReport(0, image.slice(n * PAGE, n * PAGE + PAGE)); break; } catch (e) { if (k > 3 || !device.opened) throw e; await sleep(50); }
    await pause(n % 8 === 7 ? 10 : 2);
    if (n % 64 === 0) progress("write", n / count);
  }
  progress("check", 1); await sleep(150);
  const want = sum(image), good = (r) => r && (r[8] | r[9] << 8) === want;
  if (good(await wait(device, PROGRAM, 2000))) return;
  await send(device, command(SUM)); await sleep(150);
  if (!good(await wait(device, SUM, 2000))) throw new KbError("fw_verify");
}
/** Erases and writes the whole image, then has the keyboard's own checksum compared. A failed round starts again from the erase. */
export async function flash(device, image, progress = () => {}, rounds = 3) {
  if (!isImage(image)) throw new KbError("fw_file");
  for (let n = 1; ; n++) {
    try { await once(device, image, progress); break; }
    catch (e) { if (n >= rounds || !device.opened || e.code === "fw_chip") throw e.code ? e : new KbError(device.opened ? "fw_write" : "fw_lost"); await sleep(500); }
  }
  progress("start", 1); await run(device);
}
/** Leaves update mode and starts the firmware. The keyboard disconnects right away, so an error here means nothing. */
export async function run(device) { await send(device, command(RUN)).catch(() => {}); await device.close().catch(() => {}); }
