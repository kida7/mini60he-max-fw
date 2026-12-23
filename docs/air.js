// Updates over the settings link: USB, 2.4G or Bluetooth. No DOM here, so Node can test it.
// The new version is received into empty flash while the keyboard keeps working, checked there, and put in place by the keyboard itself when it
// restarts. Only sectors that differ are sent. Settings, macros and calibration stay. The keyboard's side is tools/patch_receiver.py; a firmware
// without it (stock, or an older patch) gets it first, through settings commands that do not check the address.
import { KbError } from "./protocol.js";
const SECTOR = 512, LAST = 0xd0, RECEIVED = 0x100, CODE = 0x1a000, CODE_END = 0x1a800, VECTOR = 0x1a001;
const own = (s) => (s >= 0x40 && s < 0x43) || (s >= 0x48 && s < 0x5d);                            // calibration, settings, macros
const HOOKS = {                                                                                  // where an unknown command ends up, and what must be around it
  live: { at: 0xf22c, stock: [0xc2, 0x43, 0x12, 0x07], same: [[0xf1f0, 0xf22c], [0xf230, 0xf238]] },
  radio: { at: 0x103c0, stock: [0xd0, 0x43, 0x00, 0x07], same: [[0x10380, 0x103c0], [0x103c4, 0x10410]] },
};
const INFO = 0x40, CRC = 0x41, DATA = 0x42, STORE = 0x43, ACCEPT = 0x44, RESTART = 0x45;
export const pace = { scale: 1 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms * pace.scale));
const u32 = (b, a = 0) => (b[a] | b[a + 1] << 8 | b[a + 2] << 16 | b[a + 3] << 24) >>> 0, le = (v) => [v & 255, v >>> 8 & 255, v >>> 16 & 255, v >>> 24];
const equal = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]), text = (b) => String.fromCharCode(...b);
export function crc(b, c = 0xffffffff) { for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = c >>> 1 ^ (c & 1 ? 0xedb88320 : 0); } return c >>> 0; }
const sector = (image, s) => image.subarray(s * SECTOR, s * SECTOR + SECTOR);

/** Can this image go this way? It has to hold the receiver, or the next update would need the cable. */
export const fits = (image) => u32(image, 4) === VECTOR && text(image.subarray(0x195f8, 0x195fc)) === "M60E" && image.subarray(CODE, CODE + 8).some(Boolean);

const hasReceiver = async (kb) => text((await kb.command(INFO, 0, 16)).slice(0, 4)) === "OTA1";
/** Reads or writes flash with settings commands: the base of the command plus a 16-bit offset, as far as 0x1B1FF. */
const peek = async (kb, at, size) => {
  const [cmd, base] = at >= 0x19000 ? [0x18, 0xb200] : [0x12, 0x9600], out = new Uint8Array(size);
  for (let a = 0; a < size; a += kb.step) { const n = Math.min(kb.step, size - a); out.set(await kb.command(cmd, at - base + a, n), a); }
  return out;
};
const poke = (kb, at, bytes) => at >= 0x19000 ? kb.command(0x28, at - 0xb200, bytes.length, bytes) : kb.command(0x24, at - 0x9a00, bytes.length, bytes);

/** Puts the receiver into a firmware that has none. Its code goes into empty flash; the last step, four bytes, makes it reachable. */
async function addReceiver(kb, image, progress) {
  const hook = HOOKS[kb.link.live ? "live" : "radio"];
  if (text(await peek(kb, 0x16f8a, 12)) !== "MINI60HE MAX") throw new KbError("fw_base");
  for (const [a, b] of hook.same) if (!equal(await peek(kb, a, b - a), image.slice(a, b))) throw new KbError("fw_base");
  const goal = image.slice(hook.at, hook.at + 4), now = await peek(kb, hook.at, 4);
  if (!equal(now, hook.stock) && !equal(now, goal)) throw new KbError("fw_base");
  let end = CODE_END; while (!image[end - 1]) end--;
  const code = image.slice(CODE, end + 15 & ~15);
  for (let round = 0; ; round++) {
    const has = await peek(kb, CODE, code.length); if (equal(has, code)) break;
    if (round === 4 || equal(now, goal)) throw new KbError("fw_verify");
    for (let a = 0; a < code.length; a += 16) { const part = code.slice(a, a + 16); if (!equal(part, has.slice(a, a + 16))) await poke(kb, CODE + a, part); progress("prepare", a / code.length); }
  }
  for (let n = 0; !equal(await peek(kb, hook.at, 4), goal); n++) { if (n === 4) throw new KbError("fw_verify"); await poke(kb, hook.at, goal); }
  if (!await hasReceiver(kb)) throw new KbError("fw_verify");
}

const crcs = async (kb, first, count) => {
  const out = [], step = kb.step >> 2;
  for (let s = 0; s < count; s += step) { const n = Math.min(step, count - s), r = await kb.command(CRC, first + s, n * 4); for (let i = 0; i < n; i++) out.push(u32(r, i * 4)); }
  return out;
};
/** The sectors in which the keyboard differs from the image. */
export async function differing(kb, image) { return (await crcs(kb, 0, LAST)).map((c, s) => [c, s]).filter(([c, s]) => !own(s) && c !== crc(sector(image, s))).map(([, s]) => s); }

async function store(kb, bytes, cmd, addr, done) {                                                 // 512 bytes into the buffer, then what to do with them
  const want = cmd === STORE ? crc(bytes) : u32(bytes, 40);
  for (let round = 0; round < 4; round++) {
    for (let a = 0; a < SECTOR; a += kb.step) { const part = bytes.slice(a, a + kb.step); await kb.command(DATA, a, part.length, part); }
    if (done(u32(await kb.command(cmd, addr, 4, le(want))), want)) return;
  }
  throw new KbError("fw_verify");
}
/** Sends the update and has it accepted. The keyboard goes on running the old version until restart(). Returns the number of sectors sent. */
export async function send(kb, image, progress = () => {}) {
  if (!fits(image)) throw new KbError("fw_file");
  progress("prepare", 0);
  if (!await hasReceiver(kb)) await addReceiver(kb, image, progress);
  else { let end = CODE_END; while (!image[end - 1]) end--; if (!equal(await peek(kb, CODE, end - CODE), image.slice(CODE, end))) throw new KbError("fw_base"); }
  const list = await differing(kb, image); if (!list.length) return 0;
  const there = await crcs(kb, RECEIVED, LAST); let n = 0;                                          // left from an attempt that was cut off
  for (const s of list) { progress("write", n++ / list.length); if (there[s] !== crc(sector(image, s))) await store(kb, sector(image, s), STORE, s, (got, want) => got === want); }
  progress("check", 1);
  const manifest = new Uint8Array(SECTOR); manifest.set([..."OTAM"].map((c) => c.charCodeAt(0)));
  let all = 0xffffffff; for (const s of list) { manifest[4 + (s >> 3)] |= 1 << (s & 7); all = crc(sector(image, s), all); }
  manifest.set(le(all), 36); manifest.set(le(crc(manifest.subarray(0, 40))), 40);
  await store(kb, manifest, ACCEPT, 0, (ok) => ok === 1);
  return list.length;
}
/** The keyboard restarts and puts the received version in place. It does not answer that any more. */
export async function restart(kb) { await kb.command(RESTART, 0, 4, [..."BOOT"].map((c) => c.charCodeAt(0)), 1).catch(() => {}); }
/** After the restart, on the same link: does it run the new version, all of it? */
export async function check(kb, image, seconds = 40) {
  const end = performance.now() + seconds * 1000 * pace.scale; await sleep(1500);
  for (;;) {
    try { if (await hasReceiver(kb)) break; } catch (e) { if (!kb.device.opened && !kb.device.reopen) throw e; }
    if (performance.now() > end) throw new KbError("fw_silent_after");
    if (!kb.device.opened) await kb.device.reopen?.().catch(() => {});
    await sleep(1000);
  }
  if ((await differing(kb, image)).length) throw new KbError("fw_verify");
}
