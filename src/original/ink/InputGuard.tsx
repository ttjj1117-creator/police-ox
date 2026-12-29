import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { InkFingerPan, InkInputCoordinator, type InkMode } from "./model";
import { InkMomentum } from "./momentum";

const Policy = createContext<{
  mode: InkMode;
  setMode: (mode: InkMode) => void;
  input: InkInputCoordinator;
} | null>(null);
export const useQuizInput = () => useContext(Policy);

/** Resolve the original scroll chain once, when the finger locks its axis. */
function inkScrollRoute(origin: Element, axis: "x" | "y") {
  const root = document.scrollingElement ?? document.documentElement;
  const nodes: HTMLElement[] = [];
  const vertical = axis === "y";
  for (let node: Element | null = origin; node; node = node.parentElement) {
    if (!(node instanceof HTMLElement)) continue;
    const style = getComputedStyle(node);
    if (node === root) {
      if (
        vertical &&
        !/hidden|clip/.test(style.overflowY) &&
        !/hidden|clip/.test(getComputedStyle(document.body).overflowY)
      )
        nodes.push(node);
      break;
    }
    const scrollable = /auto|scroll|overlay/.test(
      vertical ? style.overflowY : style.overflowX,
    );
    if (scrollable) nodes.push(node);
    const boundary = vertical
      ? style.overscrollBehaviorY
      : style.overscrollBehaviorX;
    // Keep a table's horizontal gesture local and never leak through an overlay.
    if (
      (!vertical && scrollable) ||
      (scrollable && /contain|none/.test(boundary)) ||
      style.position === "fixed" ||
      node.matches("dialog, [aria-modal=true]")
    )
      break;
  }
  const offset = vertical ? "scrollTop" : "scrollLeft";
  return (distance: number): number => {
    if (!origin.isConnected || nodes.some((node) => !node.isConnected))
      return 0;
    let remaining = distance;
    for (const node of nodes) {
      const before = node[offset];
      node[offset] += remaining;
      remaining -= node[offset] - before;
      if (Math.abs(remaining) < 0.5) break;
    }
    return distance - remaining;
  };
}
interface Contact {
  id: number;
  type: string;
  control: Element | null;
  origin: Element;
  x: number;
  y: number;
  moved: boolean;
  blocked: boolean;
  cancelled: boolean;
  ended: boolean;
  trusted?: boolean;
  primary?: boolean;
  validPenUp?: boolean;
  activated?: boolean;
  fallbackTimer?: ReturnType<typeof setTimeout>;
}
const controlOf = (target: EventTarget | null) =>
  target instanceof Element
    ? target.closest("button,a,input,select,textarea,summary")
    : null;

/** Session-owned physical contacts, independent of the pencil/eraser tool. */
export function QuizInputGuard({
  scrollContext,
  children,
}: {
  scrollContext: string;
  children: ReactNode;
}) {
  const [mode, setMode] = useState<InkMode>("pen");
  const input = useRef(new InkInputCoordinator()).current;
  const scope = useRef<HTMLDivElement>(null);
  const [supported, setSupported] = useState(true);
  const cancelContextPan = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    cancelContextPan.current();
  }, [scrollContext]);
  useLayoutEffect(() => {
    const pointerSupported = typeof PointerEvent !== "undefined";
    setSupported(pointerSupported);
    const contacts = new Map<number, Contact>();
    // Native Touch identifiers and PointerEvent IDs occupy different namespaces.
    const nativeContacts = new Map<number, Contact>();
    let last: Contact | null = null;
    let lastPen: Contact | null = null;
    let activating: Contact | null = null;
    const fallbackTimers = new Set<ReturnType<typeof setTimeout>>();
    const pan = new InkFingerPan();
    const momentum = new InkMomentum();
    let scrollRoute: ReturnType<typeof inkScrollRoute> | undefined;
    const cancelPan = () => {
      pan.cancel();
      momentum.cancel();
      scrollRoute = undefined;
    };
    // A queued resize can arrive after a fresh contact in the new viewport.
    // Drop the old velocity while keeping that finger available for dragging.
    const resize = () => {
      momentum.cancel();
      scrollRoute = undefined;
    };
    const interrupt = () => {
      const id = pan.pointerId;
      if (id !== undefined) {
        input.invalidateTouch(id);
        const contact = contacts.get(id);
        if (contact) contact.blocked = true;
      }
      cancelPan();
    };
    cancelContextPan.current = interrupt;
    const inside = (target: EventTarget | null) =>
      target instanceof Node && !!scope.current?.contains(target);
    const stop = (e: Event) => {
      if (e.cancelable) e.preventDefault();
      e.stopImmediatePropagation();
    };
    const distance = (c: Contact, x: number, y: number) => {
      if (Math.hypot(x - c.x, y - c.y) >= 8) c.moved = true;
    };
    const endsOnControl = (c: Contact, e: PointerEvent) => {
      if (!c.control || c.control.matches(":disabled")) return false;
      const rect = c.control.getBoundingClientRect();
      if (
        e.clientX < rect.left ||
        e.clientX >= rect.right ||
        e.clientY < rect.top ||
        e.clientY >= rect.bottom
      )
        return false;
      // Pointer capture retargets up/click even after the tip leaves a button.
      // For browser input also test the actual hit, including an overlaid dialog.
      return (
        !e.isTrusted ||
        controlOf(document.elementFromPoint(e.clientX, e.clientY)) === c.control
      );
    };
    const queuePenFallback = (c: Contact) => {
      if (
        !c.trusted ||
        !c.validPenUp ||
        !(c.control instanceof HTMLButtonElement)
      )
        return;
      const button = c.control;
      const timer = setTimeout(() => {
        fallbackTimers.delete(timer);
        if (
          contacts.get(c.id) !== c ||
          c.activated ||
          c.cancelled ||
          !c.validPenUp ||
          !button.isConnected ||
          button.matches(":disabled") ||
          !inside(button)
        )
          return;
        // Native click gets the first opportunity. Only this verified contact
        // can supply a missing UA click; its later compatibility click is deduped.
        activating = c;
        try {
          button.click();
        } finally {
          activating = null;
        }
      }, 40);
      c.fallbackTimer = timer;
      fallbackTimers.add(timer);
    };
    const remember = (c: Contact) => {
      last = c;
      // Keep contact-specific trailing-click decisions, with bounded metadata.
      if (contacts.size > 128)
        for (const [id, old] of contacts) {
          if (old.ended && old !== c) contacts.delete(id);
          if (contacts.size <= 96) break;
        }
    };
    const pointer = (event: Event) => {
      const e = event as PointerEvent,
        scoped = inside(e.target);
      let c = contacts.get(e.pointerId);
      if (e.type === "pointerdown") {
        if (e.pointerType !== "touch" || !scoped) interrupt();
        if (!scoped || !(e.target instanceof Element)) return;
        const control = controlOf(e.target);
        c = {
          id: e.pointerId,
          type: e.pointerType,
          control,
          origin: e.target,
          x: e.clientX,
          y: e.clientY,
          moved: false,
          blocked: false,
          cancelled: false,
          ended: false,
          trusted: e.isTrusted,
          primary: e.button === 0 && !control?.matches(":disabled"),
          activated: false,
        };
        contacts.set(e.pointerId, c);
        if (e.pointerType === "pen") {
          lastPen = c;
          input.penDown(e.pointerId);
          for (const old of contacts.values())
            if (old.type === "touch" && !old.ended) old.blocked = true;
          for (const old of nativeContacts.values()) old.blocked = true;
        } else if (e.pointerType === "touch") {
          input.touchDown(e.pointerId);
          c.blocked = input.touchBlocked(e.pointerId);
          if (input.canPan(e.pointerId)) {
            pan.start(e.pointerId, e.clientX, e.clientY);
            scrollRoute = undefined;
            momentum.start(e.timeStamp);
          } else cancelPan();
          // Multiple fingers are neither scroll nor button taps in this scope.
          for (const old of contacts.values())
            if (
              old.type === "touch" &&
              !old.ended &&
              input.touchBlocked(old.id)
            )
              old.blocked = true;
        }
        remember(c);
      }
      if (!c || c.ended) return;
      distance(c, e.clientX, e.clientY);
      if (c.type === "pen") {
        if (e.type === "lostpointercapture") {
          // A tool/navigation change may detach or release the captured paper
          // while the tip still touches the screen. Cancel activation, but keep
          // palms blocked until a physical up/cancel or the normal blur reset.
          c.cancelled = true;
          c.validPenUp = false;
          remember(c);
          return;
        }
        if (e.type === "pointerup" || e.type === "pointercancel") {
          c.ended = true;
          c.cancelled ||= e.type !== "pointerup";
          if (e.type === "pointerup") {
            c.validPenUp = !!(
              c.primary &&
              !c.moved &&
              !c.cancelled &&
              endsOnControl(c, e)
            );
            // A paper stroke has no starting control and is never an activation.
            if (c.control && !c.validPenUp) c.cancelled = true;
          }
          input.penUp(e.pointerId);
          remember(c);
          if (c.validPenUp) queuePenFallback(c);
        }
        return;
      }
      if (c.type !== "touch") {
        if (e.type === "pointerup" || e.type === "pointercancel") {
          c.ended = true;
          c.cancelled = e.type === "pointercancel";
          remember(c);
        }
        return;
      }
      c.blocked ||= input.touchBlocked(e.pointerId);
      if (e.type === "pointermove") {
        const delta = pan.move(
          e.pointerId,
          e.clientX,
          e.clientY,
          input.canPan(e.pointerId),
        );
        if (delta.x || delta.y) {
          scrollRoute ??= inkScrollRoute(c.origin, delta.x ? "x" : "y");
          momentum.record(e.timeStamp, scrollRoute(delta.x || delta.y));
          if (e.cancelable) e.preventDefault();
        }
      }
      if (e.type === "lostpointercapture") {
        if (pan.pointerId === e.pointerId) cancelPan();
        c.cancelled = true;
        c.blocked = true;
        input.invalidateTouch(e.pointerId);
      }
      if (e.type === "pointerup" || e.type === "pointercancel") {
        c.cancelled ||= e.type === "pointercancel";
        c.ended = true;
        if (pan.pointerId === e.pointerId) {
          if (!c.cancelled && !c.blocked && !input.hasPalmTouch && scrollRoute)
            momentum.release(e.timeStamp, scrollRoute);
          else momentum.cancel();
          scrollRoute = undefined;
          pan.end(e.pointerId);
        }
        input.touchUp(e.pointerId);
        remember(c);
      }
      if (c.blocked && scoped) stop(e);
    };
    const touch = (event: Event) => {
      if (!inside(event.target) || !(event.target instanceof Element)) return;
      const e = event as TouchEvent,
        target = event.target;
      let changedBlocked = false;
      let dragged = false;
      for (const t of Array.from(e.changedTouches)) {
        let c = nativeContacts.get(t.identifier);
        if (e.type === "touchstart") {
          c = {
            id: t.identifier,
            type: "touch",
            control: controlOf(t.target),
            origin: target,
            x: t.clientX,
            y: t.clientY,
            moved: false,
            blocked: input.penActive,
            cancelled: false,
            ended: false,
          };
          nativeContacts.set(t.identifier, c);
          const valid = [...nativeContacts.values()].filter(
            (old) => !old.blocked && !old.ended,
          );
          if (valid.length > 1) for (const old of valid) old.blocked = true;
        }
        if (!c) continue;
        c.blocked ||= input.penActive;
        distance(c, t.clientX, t.clientY);
        changedBlocked ||= c.blocked;
        dragged ||= c.moved;
        if (e.type === "touchend" || e.type === "touchcancel") {
          c.ended = true;
          c.cancelled = e.type === "touchcancel";
          nativeContacts.delete(t.identifier);
        }
        // Native-only palms can later generate a MouseEvent with no pointer ID.
        if (c.blocked || !pointerSupported) last = c;
      }
      // Cancel the browser's compatibility gesture only after drag slop. Leaving
      // it pending can swallow the next genuine tap after a fast manual pan.
      if (
        input.penActive ||
        changedBlocked ||
        (e.type === "touchmove" &&
          ((pointerSupported && dragged) ||
            [...nativeContacts.values()].some((c) => c.blocked)))
      )
        if (e.cancelable) e.preventDefault();
    };
    const click = (event: Event) => {
      if (!inside(event.target)) return;
      const e = event as MouseEvent & {
        pointerType?: string;
        pointerId?: number;
        sourceCapabilities?: { firesTouchEvents?: boolean };
      };
      if (activating) {
        const c = activating;
        if (
          !c.validPenUp ||
          c.activated ||
          c.cancelled ||
          c.control !== controlOf(e.target)
        ) {
          stop(e);
          return;
        }
        c.activated = true;
        return;
      }
      if (e.detail === 0 && !e.pointerType) return;
      const typed = e.pointerType;
      let c = e.pointerId !== undefined ? contacts.get(e.pointerId) : undefined;
      if (c && typed && c.type !== typed) c = undefined;
      // A real contact ID must have a matching down in this session. Fallback
      // applies only to legacy MouseEvent/default-ID compatibility clicks.
      const identified = e.pointerId !== undefined && e.pointerId > 0;
      // A native palm may finish after pen-up and overwrite `last`. Keep the
      // verified pen contact separate for metadata-poor compatibility clicks.
      if (
        !c &&
        !identified &&
        lastPen &&
        (typed === "pen" ||
          (!typed &&
            !e.sourceCapabilities?.firesTouchEvents &&
            (last === lastPen || last?.blocked || last?.cancelled)))
      )
        c = lastPen;
      if (!c && !identified && (!typed || typed === last?.type))
        c = last ?? undefined;
      const type =
        typed || (e.sourceCapabilities?.firesTouchEvents ? "touch" : c?.type);
      if (type === "mouse" && typed === "mouse") return;
      if (
        type === "touch" &&
        (!c ||
          !c.ended ||
          c.control !== controlOf(e.target) ||
          input.penActive ||
          c?.blocked ||
          c?.cancelled ||
          c?.moved ||
          (c && input.touchBlocked(c.id)))
      ) {
        stop(e);
        return;
      }
      if (type === "pen") {
        if (
          !c ||
          !c.ended ||
          !c.validPenUp ||
          c.activated ||
          c.cancelled ||
          c.moved ||
          c.control !== controlOf(e.target)
        ) {
          stop(e);
          return;
        }
        c.activated = true;
        if (c.fallbackTimer) {
          clearTimeout(c.fallbackTimer);
          fallbackTimers.delete(c.fallbackTimer);
        }
      }
    };
    const mouse = (event: Event) => {
      if (!inside(event.target) || !(event.target instanceof Element)) return;
      const e = event as MouseEvent & {
        sourceCapabilities?: { firesTouchEvents?: boolean };
      };
      if (e.sourceCapabilities?.firesTouchEvents) return;
      // A pointer-capable browser supplies a fresh mouse pointerdown first.
      // Do not recategorize a touch compatibility mousedown as real mouse input.
      if (pointerSupported && last?.type !== "mouse") return;
      if (!pointerSupported || e.sourceCapabilities?.firesTouchEvents === false)
        last = {
          id: -1,
          type: "mouse",
          control: controlOf(e.target),
          origin: event.target,
          x: e.clientX,
          y: e.clientY,
          moved: false,
          blocked: false,
          cancelled: false,
          ended: true,
        };
    };
    const context = (e: Event) => {
      if (
        inside(e.target) &&
        (input.penActive ||
          (last?.type === "touch" &&
            (last.blocked || last.moved || last.cancelled)))
      )
        stop(e);
    };
    const reset = () => {
      for (const timer of fallbackTimers) clearTimeout(timer);
      fallbackTimers.clear();
      cancelPan();
      for (const c of contacts.values())
        if (c.type === "pen" && !c.activated) {
          c.validPenUp = false;
          c.cancelled = true;
        }
      for (const c of contacts.values())
        if (!c.ended) {
          c.cancelled = true;
          c.blocked ||= c.type === "touch";
          c.ended = true;
        }
      for (const c of nativeContacts.values()) {
        c.cancelled = true;
        c.ended = true;
        c.blocked = true;
      }
      nativeContacts.clear();
      input.reset();
    };
    const hide = () => {
      if (document.visibilityState === "hidden") reset();
    };
    const pointerTypes = [
        "pointerdown",
        "pointermove",
        "pointerup",
        "pointercancel",
        "lostpointercapture",
      ],
      touchTypes = ["touchstart", "touchmove", "touchend", "touchcancel"];
    pointerTypes.forEach((t) =>
      document.addEventListener(t, pointer, { capture: true, passive: false }),
    );
    touchTypes.forEach((t) =>
      document.addEventListener(t, touch, { capture: true, passive: false }),
    );
    ["click", "auxclick", "dblclick"].forEach((t) =>
      document.addEventListener(t, click, true),
    );
    document.addEventListener("mousedown", mouse, true);
    document.addEventListener("contextmenu", context, true);
    document.addEventListener("selectstart", context, true);
    document.addEventListener("wheel", interrupt, {
      capture: true,
      passive: true,
    });
    document.addEventListener("keydown", interrupt, true);
    window.addEventListener("resize", resize);
    window.addEventListener("blur", reset);
    window.addEventListener("pagehide", reset);
    document.addEventListener("visibilitychange", hide);
    return () => {
      pointerTypes.forEach((t) =>
        document.removeEventListener(t, pointer, true),
      );
      touchTypes.forEach((t) => document.removeEventListener(t, touch, true));
      ["click", "auxclick", "dblclick"].forEach((t) =>
        document.removeEventListener(t, click, true),
      );
      document.removeEventListener("mousedown", mouse, true);
      document.removeEventListener("contextmenu", context, true);
      document.removeEventListener("selectstart", context, true);
      document.removeEventListener("wheel", interrupt, true);
      document.removeEventListener("keydown", interrupt, true);
      window.removeEventListener("resize", resize);
      window.removeEventListener("blur", reset);
      window.removeEventListener("pagehide", reset);
      document.removeEventListener("visibilitychange", hide);
      cancelContextPan.current = () => {};
      reset();
    };
  }, [input]);
  return (
    <Policy.Provider value={{ mode, setMode, input }}>
      <div
        ref={scope}
        className="quiz-input-scope"
        data-pointer-supported={supported ? "true" : "false"}
      >
        {!supported && (
          <p role="status" className="original-notice">
            이 브라우저는 펜 종류를 구분하지 못해 필기를 지원하지 않습니다.
            손가락 이동과 일반 조작은 사용할 수 있습니다.
          </p>
        )}
        {children}
      </div>
    </Policy.Provider>
  );
}
