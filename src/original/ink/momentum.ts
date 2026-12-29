const sampleWindow = 100;
const releaseTimeout = 65;
const minimumSpeed = 0.25; // CSS pixels per millisecond.
const maximumSpeed = 2.8;
const decayTime = 215;
const maximumDuration = 1000;
const maximumFrameGap = 80;

type Move = (distance: number) => number;

/** Only tracks distance actually scrolled by a manual finger drag. */
export class InkMomentum {
  private samples: { at: number; distance: number }[] = [];
  private distance = 0;
  private frame: number | undefined;

  start(at: number): void {
    this.cancel();
    this.samples.push({ at, distance: 0 });
  }

  record(at: number, consumed: number): void {
    if (!this.samples.length) return;
    if (!consumed) {
      // A move against the boundary cannot seed a later fling.
      this.samples = [{ at, distance: this.distance }];
      return;
    }
    const last = this.samples.at(-1)!;
    const preceding = this.samples.at(-2);
    if (at < last.at || at - last.at > sampleWindow) {
      this.samples = [{ at, distance: this.distance }];
      return;
    }
    if (preceding && (last.distance - preceding.distance) * consumed < 0)
      this.samples = [last];
    this.distance += consumed;
    if (at === last.at) last.distance = this.distance;
    else this.samples.push({ at, distance: this.distance });
    while (this.samples.length > 1 && this.samples[0].at < at - sampleWindow)
      this.samples.shift();
  }

  release(at: number, scroll: Move): void {
    const first = this.samples[0],
      last = this.samples.at(-1);
    this.samples = [];
    if (
      !first ||
      !last ||
      first === last ||
      at < last.at ||
      at - last.at > releaseTimeout
    )
      return;

    const speed =
      (last.distance - first.distance) / Math.max(16, at - first.at);
    if (Math.abs(speed) < minimumSpeed) return;
    let velocity = Math.max(-maximumSpeed, Math.min(maximumSpeed, speed));
    const began = performance.now();
    let previous = began,
      residual = 0;
    const tick = (now: number) => {
      this.frame = undefined;
      const dt = now - previous;
      if (now - began >= maximumDuration || dt > maximumFrameGap) return;
      if (dt > 0) {
        previous = now;
        const decay = Math.exp(-dt / decayTime);
        residual += velocity * decayTime * (1 - decay);
        velocity *= decay;
        const pixels = Math.trunc(residual);
        if (pixels) {
          const consumed = scroll(pixels);
          if (Math.abs(consumed - pixels) >= 1) return;
          residual -= consumed;
        }
      }
      if (Math.abs(velocity) >= 0.045) this.frame = requestAnimationFrame(tick);
    };
    this.frame = requestAnimationFrame(tick);
  }

  cancel(): void {
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.frame = undefined;
    this.samples = [];
    this.distance = 0;
  }
}
