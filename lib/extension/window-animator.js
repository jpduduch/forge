/*
 * This file is part of the Forge extension for GNOME
 *
 * Slides and scales a tiled window from where it was on screen to its new tile.
 * Mutter applies the new frame at once; the window actor is transformed back over
 * its old rect and the transform is eased away. See docs/dev/rendering.md.
 */

import Clutter from "gi://Clutter";
import GObject from "gi://GObject";

import * as Compat from "./compat.js";
import * as Utils from "./utils.js";

/** @typedef {{ x: number, y: number, width: number, height: number }} Rect */
/**
 * @typedef {object} WindowAnimation
 * @property {{ x: number, y: number }} origin - the actor's untransformed position
 * @property {number[]} signals - notify handlers on the window actor
 * @property {any} con - tabbed/stacked container whose bar follows the window
 */
/** @typedef {import('./window.js').ForgeActor} ForgeActor */

const PROPERTIES = ["translation-x", "translation-y", "scale-x", "scale-y"];

/** @param {Clutter.Actor} actor */
function resetTransform(actor) {
  actor.translation_x = 0;
  actor.translation_y = 0;
  actor.scale_x = 1;
  actor.scale_y = 1;
}

export class WindowAnimator extends GObject.Object {
  static {
    GObject.registerClass(this);
  }

  /** @type {import('./window.js').WindowManager} */
  _extWm;

  /** @param {import('./window.js').WindowManager} extWm */
  constructor(extWm) {
    super();
    this._extWm = extWm;
  }

  /** @param {ForgeActor} [actor] */
  isAnimating(actor) {
    return !!actor?._forgeAnimation;
  }

  /**
   * Don't animate the window's next frame change: its first placement, where the
   * open effect plays, or a frame the shell animates (maximize, fullscreen).
   * @param {import('./window.js').ForgeMetaWindow} metaWindow
   */
  forget(metaWindow) {
    metaWindow._forgeLastFrame = undefined;
  }

  /**
   * The window's frame may have changed (position-changed/size-changed). Animates
   * from here rather than from move(), because on Wayland the frame changes only
   * once the app has drawn the new size.
   * @param {import('./window.js').ForgeMetaWindow} metaWindow
   */
  frameChanged(metaWindow) {
    const actor = /** @type {ForgeActor} */ (metaWindow.get_compositor_private());
    if (!actor) return;

    if (Compat.getMaximizeFlags(metaWindow) !== 0 || metaWindow.is_fullscreen()) {
      this.forget(metaWindow);
      this.stop(actor);
      return;
    }

    const { x, y, width, height } = metaWindow.get_frame_rect();
    const frame = { x, y, width, height };
    const last = metaWindow._forgeLastFrame;
    if (last && last.x === x && last.y === y && last.width === width && last.height === height)
      return;
    metaWindow._forgeLastFrame = frame;

    const from =
      last && this._shouldAnimate(metaWindow, actor) ? this._shownRect(actor, last) : null;
    this.stop(actor);
    if (from && width > 0 && height > 0) this._start(metaWindow, actor, from, frame);
  }

  /**
   * @param {import('./window.js').ForgeMetaWindow} metaWindow
   * @param {ForgeActor} actor
   */
  _shouldAnimate(metaWindow, actor) {
    // During a grab the layout follows the pointer or a held key: no lag
    if (this._extWm.grabOp) return false;
    if (!this._extWm.ext.settings?.get_boolean("window-animations-enabled")) return false;
    if (!Compat.motionEnabled()) return false;
    if (!actor.mapped) return false;
    if (!this._extWm.findNodeWindow(metaWindow)?.isTile()) return false;
    // Someone else (the shell, an effects extension) is transforming the actor
    return this.isAnimating(actor) || !PROPERTIES.some((p) => actor.get_transition(p));
  }

  /**
   * Where `frame` is drawn now, so a layout change mid-animation continues from there.
   * @param {ForgeActor} actor
   * @param {Rect} frame
   * @returns {Rect}
   */
  _shownRect(actor, frame) {
    const animation = actor._forgeAnimation;
    if (!animation) return frame;
    const { origin } = animation;
    return {
      x: origin.x + actor.translation_x + (frame.x - origin.x) * actor.scale_x,
      y: origin.y + actor.translation_y + (frame.y - origin.y) * actor.scale_y,
      width: frame.width * actor.scale_x,
      height: frame.height * actor.scale_y,
    };
  }

  /**
   * @param {import('./window.js').ForgeMetaWindow} metaWindow
   * @param {ForgeActor} actor
   * @param {Rect} from
   * @param {Rect} to
   */
  _start(metaWindow, actor, from, to) {
    const { settings } = this._extWm.ext;
    if (!settings) return;
    // The actor covers the buffer, which includes the shadow around the frame
    const buffer = metaWindow.get_buffer_rect();
    const parent = this._extWm.findNodeWindow(metaWindow)?.parentNode;
    /** @type {WindowAnimation} */
    const animation = {
      origin: { x: buffer.x, y: buffer.y },
      signals: [],
      con: parent?.isStackedOrTabbed() ? parent : null,
    };
    actor._forgeAnimation = animation;

    // The setting's values are Clutter.AnimationMode names: ease-out-quint
    const easing = (settings.get_string("window-animation-easing") ?? "")
      .toUpperCase()
      .replaceAll("-", "_");

    const scaleX = from.width / to.width;
    const scaleY = from.height / to.height;
    actor.set_pivot_point(0, 0);
    actor.scale_x = scaleX;
    actor.scale_y = scaleY;
    actor.translation_x = from.x - buffer.x - (to.x - buffer.x) * scaleX;
    actor.translation_y = from.y - buffer.y - (to.y - buffer.y) * scaleY;

    PROPERTIES.forEach((p) => {
      animation.signals.push(actor.connect(`notify::${p}`, () => this.syncFollowers(actor)));
    });
    this.syncFollowers(actor);

    /** @type {ForgeActor & { ease(params: object): void }} */ (actor).ease({
      translation_x: 0,
      translation_y: 0,
      scale_x: 1,
      scale_y: 1,
      duration: settings.get_uint("window-animation-duration"),
      mode: Clutter.AnimationMode[easing],
      onStopped: () => {
        if (actor._forgeAnimation !== animation) return;
        // A closing window's actor belongs to the shell's close effect
        this._finish(actor, Utils.isWindowManaged(metaWindow));
      },
    });
  }

  /**
   * End the window's animation, if any, with the window at its real frame.
   * @param {ForgeActor} actor
   */
  stop(actor) {
    if (this.isAnimating(actor)) this._finish(actor, true);
  }

  /**
   * @param {ForgeActor} actor
   * @param {boolean} reset
   */
  _finish(actor, reset) {
    const animation = actor._forgeAnimation;
    if (!animation) return;
    // Cleared first: removing the transitions runs onStopped
    actor._forgeAnimation = undefined;
    animation.signals.forEach((id) => actor.disconnect(id));
    this._followers(actor, animation).forEach(resetTransform);
    if (!reset) return;
    PROPERTIES.forEach((p) => actor.remove_transition(p));
    resetTransform(actor);
  }

  /**
   * The actors drawn around the window. The bar is read from its container each
   * time, which drops it when it is destroyed.
   * @param {ForgeActor} actor
   * @param {WindowAnimation} animation
   * @returns {Clutter.Actor[]}
   */
  _followers(actor, animation) {
    return [actor.border, actor.splitBorder, animation.con?.decoration].filter((a) => !!a);
  }

  /**
   * Transform the window's borders and tab bar as the window is, so they stay on it.
   * @param {ForgeActor} actor
   */
  syncFollowers(actor) {
    const animation = actor._forgeAnimation;
    if (!animation) return;
    const { origin } = animation;
    const { scale_x, scale_y, translation_x, translation_y } = actor;
    this._followers(actor, animation).forEach((follower) => {
      follower.scale_x = scale_x;
      follower.scale_y = scale_y;
      follower.translation_x = translation_x + (origin.x - follower.x) * (1 - scale_x);
      follower.translation_y = translation_y + (origin.y - follower.y) * (1 - scale_y);
    });
  }
}
