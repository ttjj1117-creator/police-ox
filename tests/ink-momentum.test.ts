import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InkMomentum } from "../src/original/ink/momentum";

describe("풀이 지면의 손가락 이동", () => {
  let pending: Map<number, FrameRequestCallback>;
  let frameId = 0;

  beforeEach(() => {
    pending = new Map();
    vi.spyOn(performance, "now").mockReturnValue(0);
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      pending.set(++frameId, cb);
      return frameId;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => pending.delete(id));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function step(now: number) {
    expect(pending.size).toBe(1);
    const [id, callback] = [...pending][0];
    pending.delete(id);
    callback(now);
  }

  function travel(pixels: number, interval: number) {
    const motion = new InkMomentum();
    let offset = 0;
    motion.start(0);
    motion.record(20, pixels);
    motion.record(40, pixels);
    motion.release(40, (dx) => {
      offset += dx;
      return dx;
    });
    const distances: number[] = [];
    for (let now = interval; pending.size && now <= 1200; now += interval) {
      const start = offset;
      step(now);
      distances.push(offset - start);
    }
    expect(pending.size).toBe(0);
    return { offset, distances };
  }

  it("실제 경과 시간으로 감속하며 속도와 총 이동량을 제한한다", () => {
    const fast = travel(45, 16);
    expect(fast.distances[0]).toBeGreaterThan(fast.distances[10]);
    expect(fast.distances.every((d) => d >= 0)).toBe(true);
    expect(fast.offset).toBeGreaterThan(travel(16, 16).offset);
    expect(Math.abs(fast.offset - travel(45, 8).offset)).toBeLessThan(3);
    expect(travel(-45, 16).offset).toBe(-fast.offset);
    expect(travel(10000, 16).offset).toBeLessThan(610);
  });

  it("탭·저속·멈춘 손·시간 역전·경계·취소에서는 시작하지 않는다", () => {
    const motion = new InkMomentum();
    const scroll = vi.fn((dx: number) => dx);
    for (const move of [
      () => {},
      () => motion.record(90, 10),
      () => motion.record(20, 100),
      () => motion.record(120, 140),
      () => {
        motion.record(50, 60);
        motion.record(40, 60);
      },
      () => {
        motion.record(50, 60);
        motion.record(90, 0);
      },
      () => {
        motion.record(80, 60);
        motion.cancel();
      },
    ]) {
      motion.start(0);
      move();
      motion.release(90, scroll);
      expect(pending.size).toBe(0);
    }
    expect(scroll).not.toHaveBeenCalled();
  });

  it("반전·동일 시각의 이동을 반영하고 경계, 긴 프레임, 재접촉에서 멈춘다", () => {
    const motion = new InkMomentum();
    const scroll = vi.fn((_pixels: number) => 0);
    motion.start(0);
    motion.record(20, 100);
    motion.record(40, -10);
    motion.record(40, -15);
    motion.release(40, scroll);
    step(16);
    expect(scroll.mock.calls[0][0]).toBeLessThan(0);
    expect(pending.size).toBe(0);
    motion.start(50);
    motion.record(70, 70);
    motion.release(70, scroll);
    step(200);
    expect(scroll).toHaveBeenCalledTimes(1);
    motion.start(90);
    motion.record(110, 70);
    motion.release(110, scroll);
    motion.start(120);
    expect(pending.size).toBe(0);
  });
});
