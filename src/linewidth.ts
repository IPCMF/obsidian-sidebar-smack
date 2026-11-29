// Sidebar-aware, animated readable line length.
//
// Obsidian centres the text column (max-width: --file-line-width, margins auto)
// and snaps whenever a sidebar or the setting toggles. Here every markdown view
// in the main area gets an explicit pixel width + left margin instead, so:
//   • the column can be placed anywhere, not just centred
//   • changes animate (px → px interpolates; "auto"/"none" can't)
//
// The four lines from Lukas's screenshots, worked out from live geometry:
//   red   = the column centred with BOTH sidebars open (the "home" position)
//   green = its left edge when centred with only the LEFT sidebar closed
//   blue  = its right edge when centred with only the RIGHT sidebar closed
// "Freed" mode: a closed sidebar's side of the column moves out to green/blue,
// the other edge stays on red. "Opposite" mode swaps which closed sidebar moves
// which edge.

import { App, Platform } from "obsidian";

export type FlowMode = "freed" | "opposite";

export interface LineFlowOptions {
	smooth: boolean;
	durationMs: number;
	flow: boolean;
	mode: FlowMode;
	/** Remembered open widths of the sidebars (shared with the smack code). */
	width: { left: number; right: number };
}

interface Target {
	host: HTMLElement; // .markdown-source-view or .markdown-preview-view (carries the classes + vars)
	scroller: HTMLElement; // element whose content box the column sits in
	sizer: HTMLElement; // element we size and shift
}

interface Geometry {
	rootL: number;
	rootR: number;
	Lmin: number; // left limit with the left sidebar closed
	Rmax: number; // right limit with the right sidebar closed
	Lopen: number; // left limit with the left sidebar open
	Ropen: number; // right limit with the right sidebar open
	leftFreed: boolean; // the left sidebar isn't taking up space right now
	rightFreed: boolean;
}

const px = (v: string) => parseFloat(v) || 0;

export class LineFlow {
	private boxes = new WeakMap<HTMLElement, number>(); // sizer → last content-box left
	private rll = new WeakMap<HTMLElement, boolean>(); // host → had readable line width
	private observed = new WeakSet<Element>();
	private hosts = new Set<HTMLElement>();
	private ro: ResizeObserver;
	private mo: MutationObserver;
	private probe: HTMLElement | null = null;
	private windowResizeAt = 0;
	private pointerDown = false;
	private running = false;
	private cleanups: (() => void)[] = [];

	constructor(private app: App, private opts: () => LineFlowOptions, private rememberWidth: (side: "left" | "right", w: number) => void) {
		this.ro = new ResizeObserver(() => this.pass());
		this.mo = new MutationObserver((records) => {
			for (const r of records) {
				const host = r.target as HTMLElement;
				const now = host.classList.contains("is-readable-line-width");
				if (this.rll.get(host) !== now) return this.pass();
			}
		});
	}

	start() {
		if (this.running) return;
		this.running = true;
		const on = <K extends keyof WindowEventMap>(t: Window, ev: K, fn: (e: WindowEventMap[K]) => void) => {
			t.addEventListener(ev, fn as EventListener, true);
			this.cleanups.push(() => t.removeEventListener(ev, fn as EventListener, true));
		};
		on(window, "resize", () => (this.windowResizeAt = performance.now()));
		on(window, "pointerdown", () => (this.pointerDown = true));
		on(window, "pointerup", () => (this.pointerDown = false));
		on(window, "pointercancel", () => (this.pointerDown = false));
		const ws = this.app.workspace;
		const refs = [
			ws.on("layout-change", () => this.pass()),
			ws.on("active-leaf-change", () => this.pass()),
			ws.on("css-change", () => {
				this.probe?.remove();
				this.probe = null;
				this.pass();
			}),
			ws.on("resize", () => this.pass()),
		];
		this.cleanups.push(() => refs.forEach((r) => ws.offref(r)));
		const root = this.rootEl();
		if (root) this.ro.observe(root);
		this.pass(true);
	}

	stop() {
		if (!this.running) return;
		this.running = false;
		this.cleanups.forEach((f) => f());
		this.cleanups = [];
		this.ro.disconnect();
		this.mo.disconnect();
		this.observed = new WeakSet();
		this.boxes = new WeakMap();
		this.probe?.remove();
		this.probe = null;
		for (const host of this.hosts) {
			host.removeClass("ss-flow", "ss-instant");
			host.style.removeProperty("--ss-w");
			host.style.removeProperty("--ss-ml");
			host.style.removeProperty("--ss-dur");
		}
		this.hosts.clear();
	}

	/** Re-read settings (e.g. after the settings tab changes them). */
	refresh() {
		if (this.running) this.pass(true);
	}

	// ── Layout pass ─────────────────────────────────────────────────────

	pass(forceInstant = false) {
		if (!this.running) return;
		const o = this.opts();
		const root = this.rootEl();
		if (!root) return;
		const rootRect = root.getBoundingClientRect();
		if (rootRect.width < 50) return;
		const W = this.lineWidth();
		const g = this.geometry(rootRect);
		const instant =
			forceInstant ||
			!o.smooth ||
			this.pointerDown || // dragging a sidebar divider: follow the mouse
			performance.now() - this.windowResizeAt < 250; // resizing the window

		for (const t of this.targets()) {
			const { host, scroller, sizer } = t;
			if (!this.observed.has(scroller)) {
				this.observed.add(scroller);
				this.ro.observe(scroller);
				this.mo.observe(host, { attributes: true, attributeFilter: ["class"] });
			}
			this.hosts.add(host);
			const rll = host.classList.contains("is-readable-line-width");
			this.rll.set(host, rll);

			const r = scroller.getBoundingClientRect();
			if (r.width < 50 || scroller.offsetParent === null) {
				this.boxes.delete(sizer); // hidden: next time it shows, place it without animating
				continue;
			}
			const cs = getComputedStyle(scroller);
			const boxL = r.left + scroller.clientLeft + px(cs.paddingLeft);
			const boxR = r.left + scroller.clientLeft + scroller.clientWidth - px(cs.paddingRight);
			const avail = boxR - boxL;
			if (avail < 50) continue;

			let a: number;
			let b: number;
			const centred = () => {
				const w = Math.min(W, avail);
				a = boxL + (avail - w) / 2;
				b = a + w;
			};
			if (!rll) {
				a = boxL;
				b = boxR;
			} else {
				centred();
				// only a note that fills the main area's width (not one of several side-by-side panes)
				const leafRect = t.host.closest(".workspace-leaf")?.getBoundingClientRect() ?? r;
				const spansRoot = leafRect.width >= rootRect.width - 8 && Math.abs(leafRect.left - rootRect.left) < 8;
				if (o.flow && spansRoot) {
					const [fa, fb] = this.flowEdges(g, boxL - rootRect.left, rootRect.right - boxR, W, o.mode);
					const ca = Math.max(fa, boxL);
					const cb = Math.min(fb, boxR);
					if (cb - ca >= Math.min(W, avail) - 1) {
						a = ca;
						b = cb;
					}
				}
			}
			this.apply(host, sizer, boxL, b! - a!, a! - boxL, instant, o.durationMs);
		}
	}

	private flowEdges(g: Geometry, offL: number, offR: number, W: number, mode: FlowMode): [number, number] {
		const centre = (x0: number, x1: number): [number, number] => {
			const L = x0 + offL;
			const R = x1 - offR;
			const w = Math.min(W, Math.max(0, R - L));
			const c = (L + R) / 2;
			return [c - w / 2, c + w / 2];
		};
		const red = centre(g.Lopen, g.Ropen);
		const green = centre(g.Lmin, g.Ropen)[0];
		const blue = centre(g.Lopen, g.Rmax)[1];
		const [movesLeft, movesRight] = mode === "freed" ? [g.leftFreed, g.rightFreed] : [g.rightFreed, g.leftFreed];
		return [movesLeft ? green : red[0], movesRight ? blue : red[1]];
	}

	private apply(host: HTMLElement, sizer: HTMLElement, boxL: number, w: number, ml: number, instant: boolean, dur: number) {
		const set = (width: number, margin: number) => {
			host.style.setProperty("--ss-w", `${width.toFixed(1)}px`);
			host.style.setProperty("--ss-ml", `${margin.toFixed(1)}px`);
		};
		const snap = (width: number, margin: number) => {
			host.addClass("ss-instant");
			set(width, margin);
			void sizer.offsetWidth; // commit before transitions come back on
			host.removeClass("ss-instant");
		};

		host.style.setProperty("--ss-dur", `${dur}ms`);
		const prevBoxL = this.boxes.get(sizer);
		this.boxes.set(sizer, boxL);
		const fresh = !host.hasClass("ss-flow");
		host.addClass("ss-flow");

		if (fresh || instant || prevBoxL === undefined) {
			snap(w, ml);
			return;
		}
		// The area around the text just jumped (a sidebar snapped open/shut).
		// Pin the text where it was on screen this frame, then glide to the target.
		const shift = prevBoxL - boxL;
		if (Math.abs(shift) > 0.5) {
			const cur = getComputedStyle(sizer);
			snap(sizer.getBoundingClientRect().width, px(cur.marginLeft) + shift);
		}
		set(w, ml);
	}

	// ── Helpers ─────────────────────────────────────────────────────────

	private rootEl(): HTMLElement | null {
		const el = (this.app.workspace.rootSplit as unknown as { containerEl?: HTMLElement }).containerEl;
		return el instanceof HTMLElement ? el : document.body.querySelector<HTMLElement>(".workspace-split.mod-root");
	}

	private splitEl(side: "left" | "right"): HTMLElement | null {
		const split = side === "left" ? this.app.workspace.leftSplit : this.app.workspace.rightSplit;
		const el = (split as unknown as { containerEl?: HTMLElement }).containerEl;
		return el instanceof HTMLElement ? el : null;
	}

	/** Inner edge of a visible ribbon, or null. */
	private ribbonEdge(side: "left" | "right"): number | null {
		const el = document.body.querySelector<HTMLElement>(`.workspace-ribbon.mod-${side}`);
		if (!el || el.offsetParent === null) return null;
		const r = el.getBoundingClientRect();
		if (r.width <= 0) return null;
		return side === "left" ? r.right : r.left;
	}

	/**
	 * Obsidian's own record of a sidebar's width. Unlike the element's measured
	 * width it stays put while the sidebar animates open/shut (140 ms) and while
	 * it's hidden, so it's the only trustworthy source.
	 */
	private sizeOf(side: "left" | "right"): number | null {
		const split = side === "left" ? this.app.workspace.leftSplit : this.app.workspace.rightSplit;
		const v = (split as unknown as { size?: unknown }).size;
		return typeof v === "number" && v > 50 ? v : null;
	}

	private geometry(root: DOMRect): Geometry {
		const o = this.opts();
		const ws = this.app.workspace;
		const area = ws.containerEl.getBoundingClientRect();
		const fallback = (w: number) => (w >= 150 ? w : 300);

		if (!Platform.isMobile) {
			// Desktop: sidebars sit between the ribbons and the main area.
			const Lmin = Math.min(root.left, this.ribbonEdge("left") ?? area.left);
			const Rmax = Math.max(root.right, this.ribbonEdge("right") ?? area.right);
			const sl = this.sizeOf("left");
			const sr = this.sizeOf("right");
			if (sl) this.rememberWidth("left", sl);
			if (sr) this.rememberWidth("right", sr);
			const wl = sl ?? fallback(o.width.left);
			const wr = sr ?? fallback(o.width.right);
			return {
				rootL: root.left,
				rootR: root.right,
				Lmin,
				Rmax,
				Lopen: Lmin + wl,
				Ropen: Rmax - wr,
				// The flag flips the moment a toggle starts, so the target is fixed
				// for the whole animation instead of jumping halfway through.
				leftFreed: ws.leftSplit.collapsed,
				rightFreed: ws.rightSplit.collapsed,
			};
		}

		// iPad: unpinned drawers float over the note and never take space, so
		// look at how much room each side is actually using.
		const Lmin = Math.min(root.left, area.left);
		const Rmax = Math.max(root.right, area.right);
		const leftUsed = root.left - Lmin;
		const rightUsed = Rmax - root.right;
		if (leftUsed >= 150) this.rememberWidth("left", leftUsed);
		if (rightUsed >= 150) this.rememberWidth("right", rightUsed);
		const wl = leftUsed > 80 ? leftUsed : this.sizeOf("left") ?? fallback(o.width.left);
		const wr = rightUsed > 80 ? rightUsed : this.sizeOf("right") ?? fallback(o.width.right);
		return {
			rootL: root.left,
			rootR: root.right,
			Lmin,
			Rmax,
			Lopen: Lmin + wl,
			Ropen: Rmax - wr,
			leftFreed: leftUsed <= 80,
			rightFreed: rightUsed <= 80,
		};
	}

	private *targets(): Generator<Target> {
		const ws = this.app.workspace;
		for (const leaf of ws.getLeavesOfType("markdown")) {
			if (leaf.getRoot() !== ws.rootSplit) continue;
			const el = leaf.view.containerEl;
			if (el.ownerDocument !== document) continue;
			const src = el.querySelector<HTMLElement>(".markdown-source-view.mod-cm6");
			const srcScroller = src?.querySelector<HTMLElement>(":scope > .cm-editor > .cm-scroller");
			const srcSizer = srcScroller?.querySelector<HTMLElement>(":scope > .cm-sizer");
			if (src && srcScroller && srcSizer) yield { host: src, scroller: srcScroller, sizer: srcSizer };
			const pre = el.querySelector<HTMLElement>(".markdown-reading-view > .markdown-preview-view");
			const preSizer = pre?.querySelector<HTMLElement>(":scope > .markdown-preview-sizer");
			if (pre && preSizer) yield { host: pre, scroller: pre, sizer: preSizer };
		}
	}

	/** The theme's readable line width in px (it may be set in rem, ch, etc.). */
	private lineWidth(): number {
		if (!this.probe) {
			this.probe = document.body.createDiv();
			this.probe.setAttr("aria-hidden", "true");
			this.probe.style.cssText = "position:absolute;visibility:hidden;pointer-events:none;height:0;width:var(--file-line-width, 700px)";
		}
		return this.probe.getBoundingClientRect().width || 700;
	}
}
