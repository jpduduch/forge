import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Clutter from "gi://Clutter";
import St from "gi://St";
import { NODE_TYPES } from "../../../lib/extension/tree.js";
import { WINDOW_MODES } from "../../../lib/extension/window.js";
import {
  createMockWindow,
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
} from "../../mocks/helpers/index.js";
import { Rectangle } from "../../mocks/gnome/Meta.js";

const LEFT = { x: 0, y: 0, width: 960, height: 1080 };
const RIGHT = { x: 960, y: 0, width: 960, height: 1080 };
const RIGHT_TOP = { x: 960, y: 0, width: 960, height: 540 };
const SHADOW = 20;

const identity = { translation_x: 0, translation_y: 0, scale_x: 1, scale_y: 1 };

/** A Clutter actor as far as the animator uses one: ease() stays in flight. */
function makeActor(extra = {}) {
  let nextId = 1;
  const handlers = new Map();
  const values = { ...identity };
  const actor = {
    mapped: true,
    transitions: {},
    eased: null,
    strips: 0,
    border: { x: 0, y: 0, hide() {}, ...identity },
    splitBorder: null,
    actorSignals: null,
    connect(signal, callback) {
      handlers.set(nextId, { signal, callback });
      return nextId++;
    },
    disconnect: (id) => handlers.delete(id),
    handlerCount: () => handlers.size,
    set_pivot_point() {},
    get_transition: (name) => actor.transitions[name] ?? null,
    remove_transition(name) {
      delete actor.transitions[name];
    },
    remove_all_transitions() {
      actor.strips++;
      actor.interrupt();
    },
    ease(params) {
      actor.eased = params;
      for (const p of ["translation-x", "translation-y", "scale-x", "scale-y"])
        actor.transitions[p] = {};
    },
    /** Stop the running transitions where they are, as another effect would. */
    interrupt() {
      actor.transitions = {};
      const eased = actor.eased;
      actor.eased = null;
      eased?.onStopped(false);
    },
    finish() {
      Object.assign(actor, identity);
      actor.interrupt();
    },
    ...extra,
  };
  for (const prop of Object.keys(identity)) {
    Object.defineProperty(actor, prop, {
      get: () => values[prop],
      set(value) {
        values[prop] = value;
        const signal = `notify::${prop.replace("_", "-")}`;
        [...handlers.values()].filter((h) => h.signal === signal).forEach((h) => h.callback());
      },
    });
  }
  return actor;
}

/** Where `rect`, inside an actor at (originX, originY), is drawn. */
function shown(actor, rect, originX, originY) {
  return {
    x: originX + actor.translation_x + (rect.x - originX) * actor.scale_x,
    y: originY + actor.translation_y + (rect.y - originY) * actor.scale_y,
    width: rect.width * actor.scale_x,
    height: rect.height * actor.scale_y,
  };
}

function expectRect(actual, expected) {
  for (const key of ["x", "y", "width", "height"]) expect(actual[key]).toBeCloseTo(expected[key]);
}

describe("WindowAnimator", () => {
  let ctx, meta, node, actor;

  beforeEach(() => {
    ctx = createWindowManagerFixture();
    const { monitor } = getWorkspaceAndMonitor(ctx);
    meta = createMockWindow({ rect: new Rectangle(LEFT), workspace: ctx.workspaces[0] });
    actor = makeActor();
    meta._actor = actor;
    meta.get_buffer_rect = () => ({
      x: meta._rect.x - SHADOW,
      y: meta._rect.y - SHADOW,
      width: meta._rect.width + 2 * SHADOW,
      height: meta._rect.height + 2 * SHADOW,
    });
    node = ctx.tree.createNode(monitor.nodeValue, NODE_TYPES.WINDOW, meta);
    node.mode = WINDOW_MODES.TILE;
    land(LEFT);
  });

  afterEach(() => {
    St.Settings.get().enable_animations = true;
    delete St.Settings.get().reducedMotion;
    delete St.ReducedMotion;
  });

  const wm = () => ctx.windowManager;
  /** The new frame lands and Mutter reports it. */
  function land(rect) {
    meta._rect = new Rectangle(rect);
    wm().updateMetaPositionSize(meta, "position-changed");
    wm().updateMetaPositionSize(meta, "size-changed");
  }
  const drawn = () => shown(actor, meta._rect, meta._rect.x - SHADOW, meta._rect.y - SHADOW);

  it("starts from the old rect and eases to the new one", () => {
    land(RIGHT_TOP);
    expectRect(drawn(), LEFT);
    expect(actor.eased).toMatchObject(identity);
  });

  it("reads the duration and easing for each animation", () => {
    land(RIGHT);
    expect(actor.eased).toMatchObject({
      duration: 400,
      mode: Clutter.AnimationMode.EASE_OUT_QUINT,
    });
    ctx.settings.set_uint("window-animation-duration", 250);
    ctx.settings.set_string("window-animation-easing", "ease-out-back");
    land(LEFT);
    expect(actor.eased).toMatchObject({
      duration: 250,
      mode: Clutter.AnimationMode.EASE_OUT_BACK,
    });
  });

  it("animates a move that keeps the size (a swap)", () => {
    land(RIGHT);
    expectRect(drawn(), LEFT);
  });

  it("continues from the shown rect when the layout changes mid-animation", () => {
    land(RIGHT);
    actor.translation_x = -480; // halfway
    const before = drawn();
    land(RIGHT_TOP);
    expectRect(drawn(), before);
  });

  it("keeps the border on the window", () => {
    actor.border.x = RIGHT_TOP.x - 3;
    actor.border.y = RIGHT_TOP.y - 3;
    land(RIGHT_TOP);
    actor.scale_y = 1.5;
    actor.translation_x = -100;
    expectRect(shown(actor.border, meta._rect, actor.border.x, actor.border.y), drawn());

    actor.finish();
    expect(actor.border).toMatchObject(identity);
  });

  it("moves the tab bar with its window and puts it back at the end", () => {
    const bar = { x: 960, y: 0, ...identity };
    node.parentNode.isStackedOrTabbed = () => true;
    node.parentNode.decoration = bar;
    land(RIGHT);
    expect(bar.translation_x).toBe(-960);
    actor.finish();
    expect(bar).toMatchObject(identity);
  });

  it("move() leaves a running animation alone but still strips other effects", () => {
    land(RIGHT);
    wm().move(meta, LEFT);
    expect(actor.strips).toBe(0);

    actor.finish();
    wm().move(meta, RIGHT_TOP);
    expect(actor.strips).toBe(1);
  });

  it("does not animate a first placement", () => {
    meta.firstRender = true;
    wm().move(meta, RIGHT);
    land(RIGHT);
    expect(actor.eased).toBeNull();
    land(LEFT);
    expect(actor.eased).not.toBeNull();
  });

  it("resets the transform when another effect interrupts it", () => {
    land(RIGHT_TOP);
    actor.interrupt();
    expect(actor).toMatchObject(identity);
    expect(wm().windowAnimator.isAnimating(actor)).toBe(false);
    expect(actor.handlerCount()).toBe(0);
  });

  it.each([
    ["during a grab", () => (wm().grabOp = 1)],
    ["when turned off", () => ctx.settings.set_boolean("window-animations-enabled", false)],
    ["when GNOME animations are off", () => (St.Settings.get().enable_animations = false)],
    [
      "with reduced motion",
      () => {
        St.ReducedMotion = { NO_PREFERENCE: 0, REDUCE: 1 };
        St.Settings.get().reducedMotion = 1;
      },
    ],
    ["for a float", () => (node.mode = WINDOW_MODES.FLOAT)],
    ["on a hidden workspace", () => (actor.mapped = false)],
    ["while another effect transforms the window", () => (actor.transitions["scale-x"] = {})],
  ])("does not animate %s", (_name, arrange) => {
    arrange();
    land(RIGHT);
    expect(actor.eased).toBeNull();
    expect(actor).toMatchObject(identity);
  });

  it("leaves maximize and the way back to the shell, ending its own animation", () => {
    land(RIGHT);
    meta.maximized_horizontally = meta.maximized_vertically = true;
    land({ x: 0, y: 0, width: 1920, height: 1080 });
    expect(actor).toMatchObject(identity);
    actor.eased = null;
    meta.maximized_horizontally = meta.maximized_vertically = false;
    land(LEFT);
    expect(actor.eased).toBeNull();
  });

  it("ends the animation when the window is released", () => {
    land(RIGHT);
    wm()._releaseWindow(meta);
    expect(actor).toMatchObject(identity);
    expect(actor.transitions).toEqual({});
    expect(actor.handlerCount()).toBe(0);
  });
});
