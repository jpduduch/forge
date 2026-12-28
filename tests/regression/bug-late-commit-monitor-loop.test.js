import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NODE_TYPES, LAYOUT_TYPES } from "../../lib/extension/tree.js";
import { WINDOW_MODES } from "../../lib/extension/window.js";
import { createMockWindow, createWindowManagerFixture } from "../mocks/helpers/index.js";

/**
 * After the displays woke up, tiled windows kept swapping monitors for good. On
 * Wayland a window moves when its app commits, and Chromium commits every
 * request in turn. With requests for two monitors under way, the older commit
 * put the window on the other monitor, Forge re-homed it there and requested a
 * tile there, and the next commit did the same the other way round.
 */
describe("a late commit of a replaced request does not re-home the window", () => {
  let ctx;
  let win;
  let node;
  let requests;

  const wm = () => ctx.windowManager;
  const monitorOf = (n) => ctx.tree.findAncestorMonitor(n).nodeValue;
  const TILE_0 = { x: 0, y: 0, width: 1920, height: 1080 };
  const TILE_1 = { x: 1920, y: 0, width: 1920, height: 1080 };

  function land(rect) {
    const monitor = rect.x >= 1920 ? 1 : 0;
    const entered = monitor !== win._monitor;
    win._rect = { ...rect };
    win._monitor = monitor;
    wm().updateMetaPositionSize(win, "position-changed");
    if (entered) wm().updateMetaWorkspaceMonitor("window-entered-monitor", monitor, win);
  }

  beforeEach(() => {
    ctx = createWindowManagerFixture({ globals: { display: { monitorCount: 2 } } });
    ctx.display.get_monitor_index_for_rect = vi.fn((r) => (r.x >= 1920 ? 1 : 0));
    vi.spyOn(wm(), "renderTree").mockImplementation(() => {});
    vi.spyOn(wm(), "updateBorderLayout").mockImplementation(() => {});
    vi.spyOn(wm(), "updateDecorationLayout").mockImplementation(() => {});
    if (!ctx.tree.findNode("mo1ws0")) {
      ctx.tree.createNode("ws0", NODE_TYPES.MONITOR, "mo1ws0").layout = LAYOUT_TYPES.HSPLIT;
    }
    win = createMockWindow({ id: "W", workspace: ctx.workspaces[0], rect: { ...TILE_0 } });
    node = ctx.tree.createNode("mo0ws0", NODE_TYPES.WINDOW, win);
    node.mode = WINDOW_MODES.TILE;
    // The app commits later: a request leaves the frame alone
    requests = [];
    win.move_resize_frame = (_user, x, y, width, height) => requests.push({ x, y, width, height });
    win.move_to_monitor = () => {};
  });

  afterEach(() => {
    ctx.cleanup();
    vi.restoreAllMocks();
  });

  it("keeps the window on the monitor of the latest request", () => {
    wm().move(win, { ...TILE_1, width: 960 });
    wm().move(win, { ...TILE_0, width: 960 });
    expect(requests).toHaveLength(2);

    land(requests[0]);

    expect(monitorOf(node)).toBe("mo0ws0");
    expect(wm().renderTree).toHaveBeenCalled();
  });

  it("knows a request made twice may still be committed a second time", () => {
    const a = { ...TILE_1, width: 960 };
    const b = { ...TILE_0, width: 960 };
    wm().move(win, a);
    wm().move(win, b);
    wm().move(win, a);
    ctx.tree.findNode("mo1ws0").appendChild(node);
    land(requests[0]); // looks like the last request, which is still to come
    wm().move(win, b);
    ctx.tree.findNode("mo0ws0").appendChild(node);
    land(requests[1]);

    land(requests[2]);

    expect(monitorOf(node)).toBe("mo0ws0");
  });

  it("keeps it too when the commit changes the window's workspace", () => {
    // Entering or leaving the primary monitor makes a window sticky or not
    wm().move(win, { ...TILE_1, width: 960 });
    wm().move(win, { ...TILE_0, width: 960 });
    win._rect = { ...requests[0] };
    win._monitor = 1;

    wm()._reconcileWindowHomes();

    expect(monitorOf(node)).toBe("mo0ws0");
  });

  it("still follows a window moved to another monitor", () => {
    wm().move(win, { ...TILE_1, width: 960 });
    wm().move(win, { ...TILE_0, width: 960 });
    land(requests[1]);

    land({ ...TILE_1, x: 2000, width: 700 });

    expect(monitorOf(node)).toBe("mo1ws0");
  });

  it("follows a move back to a tile whose request was committed", () => {
    wm().move(win, TILE_1);
    ctx.tree.findNode("mo1ws0").appendChild(node);
    land(TILE_1);
    wm().move(win, TILE_0);
    ctx.tree.findNode("mo0ws0").appendChild(node);
    land(TILE_0);

    land(TILE_1);

    expect(monitorOf(node)).toBe("mo1ws0");
  });

  it("follows the window once its requested tile's monitor is gone", () => {
    wm().move(win, { ...TILE_1, width: 960 });
    wm().move(win, { ...TILE_0, width: 960 });
    ctx.display.get_monitor_index_for_rect.mockReturnValue(1);

    land(requests[0]);

    expect(monitorOf(node)).toBe("mo1ws0");
  });
});
