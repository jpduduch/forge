import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import { NODE_TYPES, LAYOUT_TYPES } from "../../lib/extension/tree.js";
import {
  createMockWindow,
  createWindowManagerFixture,
  getWorkspaceAndMonitor,
} from "../mocks/helpers/index.js";

/**
 * Quarter tiling split "the focused window" when a window opened. On GNOME 51 a
 * click on a dock icon leaves no window focused, so nothing was split and every
 * app launched from the dock became one more column. With the focused window on
 * another monitor than the pointer, that window was split instead of one on the
 * monitor the new window opened on, with the same result there.
 *
 * Fix: split the window the new one attaches beside.
 */
describe("auto-split does not depend on the focused window", () => {
  let ctx;
  let monitor;
  const wm = () => ctx.windowManager;
  const wide = { x: 0, y: 0, width: 960, height: 540 };
  const tall = { x: 960, y: 0, width: 960, height: 1080 };

  beforeEach(() => {
    ctx = createWindowManagerFixture({
      settings: { "auto-split-enabled": true },
      globals: { display: { monitorCount: 2 } },
    });
    wm().renderTree = vi.fn();
    wm().queueEvent = vi.fn();
    wm().postProcessWindow = vi.fn();
    ({ monitor } = getWorkspaceAndMonitor(ctx));
    monitor.layout = LAYOUT_TYPES.HSPLIT;
    ctx.display.get_focus_window.mockReturnValue(null);
  });

  afterEach(() => ctx.cleanup());

  const tile = (parent, id, rect, mode = WINDOW_MODES.TILE) => {
    const meta = createMockWindow({ id, rect, workspace: ctx.workspaces[0] });
    ctx.tree.createNode(parent.nodeValue, NODE_TYPES.WINDOW, meta).mode = mode;
    return meta;
  };
  const open = (id) => {
    const meta = createMockWindow({ id, rect: wide, workspace: ctx.workspaces[0] });
    wm().trackWindow(ctx.display, meta);
    return meta;
  };
  const parentOf = (meta) => ctx.tree.findNode(meta).parentNode;

  it("splits the last focused window when nothing has focus (dock click)", () => {
    const a = tile(monitor, 1, tall);
    const b = tile(monitor, 2, tall);
    ctx.tree.attachNode = ctx.tree.findNode(a); // as its focus handler left it

    const c = open(3);

    expect(parentOf(c)).toBe(parentOf(a));
    expect(parentOf(c).layout).toBe(LAYOUT_TYPES.VSPLIT);
    expect(parentOf(b)).toBe(monitor);
  });

  it("splits the last tiled window when nothing was focused yet", () => {
    const a = tile(monitor, 1, tall);
    const b = tile(monitor, 2, tall);
    ctx.tree.attachNode = null;

    const c = open(3);

    expect(parentOf(a)).toBe(monitor);
    expect(parentOf(c)).toBe(parentOf(b));
    expect(parentOf(c).layout).toBe(LAYOUT_TYPES.VSPLIT);
  });

  it("splits a tiled window, not the float that was focused last", () => {
    tile(monitor, 1, tall);
    const b = tile(monitor, 2, tall);
    const float = tile(monitor, 3, wide, WINDOW_MODES.FLOAT);
    ctx.tree.attachNode = ctx.tree.findNode(float);

    expect(parentOf(open(4))).toBe(parentOf(b));
    expect(parentOf(b)).not.toBe(monitor);
  });

  it("leaves the focused window on another monitor alone", () => {
    const other = ctx.tree.findNode("mo1ws0");
    other.layout = LAYOUT_TYPES.HSPLIT;
    const far = tile(other, 1, tall);
    tile(other, 2, tall);
    const near = tile(monitor, 3, tall);
    tile(monitor, 4, tall);
    ctx.display.get_focus_window.mockReturnValue(far);
    ctx.tree.attachNode = ctx.tree.findNode(far);

    const opened = open(5);

    expect(parentOf(far)).toBe(other);
    expect(parentOf(opened)).toBe(parentOf(near));
    expect(parentOf(opened).layout).toBe(LAYOUT_TYPES.VSPLIT);
  });

  it("joins a tabbed container instead of splitting inside it", () => {
    monitor.layout = LAYOUT_TYPES.TABBED;
    const a = tile(monitor, 1, tall);
    ctx.tree.attachNode = ctx.tree.findNode(a);

    expect(parentOf(open(2))).toBe(monitor);
  });
});
