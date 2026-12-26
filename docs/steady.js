// Live travel over 2.4G and Bluetooth comes in bunches, some of them late. Shown as they come, the picture jerks. Here each sample gets its time on the
// clock of the computer, and is shown a fixed moment after it: as late as the late ones need, about a tenth of a second. No DOM is needed to load this.
const LEAST = 40, MOST = 300;
export class Steady {
  constructor() { this.waiting = []; this.offset = null; this.delay = 80; this.shown = -Infinity; }
  /** samples: [{ id, depth, ago }] oldest first, clock: the keyboard's time of the answer in ms, modulo 1024; now: when it arrived. */
  add(samples, clock, now) {
    // The keyboard's clock without the modulo: what is nearest to the time that went by here.
    const guess = this.offset === null ? clock : this.board + now - this.at, board = clock + Math.round((guess - clock) / 1024) * 1024;
    // The quickest answers show the difference between the clocks. It creeps up a little, as the clocks do not run at the same speed.
    this.offset = this.offset === null ? now - board : Math.min(this.offset + (now - this.at) / 2000, now - board); this.board = board; this.at = now;
    let late = 0;
    for (const s of samples) { const at = board - s.ago + this.offset; late = Math.max(late, now - at); this.waiting.push({ id: s.id, depth: s.depth, at }); }
    if (samples.length) this.delay = Math.min(MOST, Math.max(LEAST, late + 15, this.delay - 0.5));
  }
  /** What is to be shown by now, with the time it belongs to. */
  due(now) {
    const out = [];
    while (this.waiting.length && this.waiting[0].at + this.delay <= now) { const s = this.waiting.shift(); this.shown = Math.max(this.shown, s.at + this.delay); out.push({ id: s.id, depth: s.depth, at: this.shown }); }
    return out;
  }
}
