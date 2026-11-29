import { App, Notice, Platform, Plugin, PluginSettingTab, Setting } from "obsidian";
import { PushMeter, Side, Strength, VelocityTracker, classify } from "./gesture";
import { RawMouse } from "./rawinput";
import { FlowMode, LineFlow } from "./linewidth";

type Hardness = "push" | "speed";

interface SmackSettings {
	enableLeft: boolean;
	enableRight: boolean;
	enableDesktop: boolean;
	enableMobile: boolean;
	hardness: Hardness; // "push" = how hard you keep pushing (Windows); "speed" = how fast you hit the edge
	// push mode (raw mouse counts)
	pushLight: number; // pressure below this shows nothing
	pushOpen: number; // pressure that opens / closes
	springMs: number; // half-life of the pressure: how quickly it slides back when you ease off
	pushReveal: number; // % of the sidebar shown just before it snaps open
	// speed mode (px/s)
	lightMax: number;
	hardMin: number;
	peekPercent: number;
	dwellMs: number;
	secondSmackMs: number;
	// readable line length
	lineSmooth: boolean; // animate readable line length instead of snapping
	lineSmoothMs: number;
	lineFlow: boolean; // let the text column grow into space a closed sidebar frees up
	lineFlowModeDesktop: FlowMode; // which edge moves, per device
	lineFlowModeMobile: FlowMode;
	// shared
	edgePx: number;
	debug: boolean;
	width: Record<Side, number>;
}

// Defaults = Lukas's tuned settings from his PC (Nov 2026), so a fresh install
// (e.g. via BRAT on the iPad) starts out feeling the same.
const DEFAULTS: SmackSettings = {
	enableLeft: true,
	enableRight: true,
	enableDesktop: true,
	enableMobile: true,
	hardness: "speed",
	pushLight: 60,
	pushOpen: 400,
	springMs: 120,
	pushReveal: 55,
	lightMax: 1200,
	hardMin: 4250,
	peekPercent: 45,
	dwellMs: 450,
	secondSmackMs: 900,
	lineSmooth: true,
	lineSmoothMs: 250,
	lineFlow: true,
	lineFlowModeDesktop: "opposite",
	lineFlowModeMobile: "freed",
	edgePx: 0,
	debug: false,
	width: { left: 526, right: 448 },
};

const REARM_PX = 30;
const PEEK_SLACK_PX = 24;
const NO_PEEK_HOLD_MS = 1500;
const SIDES: Side[] = ["left", "right"];

type Mode =
	| { kind: "idle" }
	| { kind: "peek"; side: Side; ghost: HTMLElement; zoneEdge: number; timer: number }
	| { kind: "tug"; side: Side; until: number };

export type Reading = { side: Side; value: number; unit: "pressure" | "px/s"; strength: Strength };

export default class SidebarSmackPlugin extends Plugin {
	settings!: SmackSettings;
	calibration: ((r: Reading) => void) | null = null;
	pushStatus: "off" | "starting" | "on" | "failed" = "off";

	// speed mode
	private tracker = new VelocityTracker();
	private mode: Mode = { kind: "idle" };
	// push mode
	private raw: RawMouse | null = null;
	private meters: Record<Side, PushMeter> = { left: new PushMeter(), right: new PushMeter() };
	private ghosts: Record<Side, HTMLElement | null> = { left: null, right: null };
	private pulled: Record<Side, boolean> = { left: false, right: false }; // open sidebar is being tugged
	private loop = 0;
	private buttons = 0;
	// shared
	private armed: Record<Side, boolean> = { left: true, right: true };
	private lastX = -1;
	private enabled = true;
	private saveTimer: number | null = null;
	private lineFlow: LineFlow | null = null;

	async onload() {
		await this.loadSettings();
		console.log(`[Sidebar Smack] v${this.manifest?.version ?? "?"} loaded`);
		this.addSettingTab(new SmackSettingTab(this.app, this));

		this.registerDomEvent(window, "pointermove", (e) => this.onMove(e), { capture: true, passive: true });
		this.registerDomEvent(document, "pointerout", (e) => this.onOut(e), { capture: true, passive: true });
		this.registerDomEvent(window, "pointerdown", (e) => this.onDown(e), { capture: true });
		this.registerDomEvent(window, "blur", () => this.cancelAll());

		this.registerEvent(this.app.workspace.on("layout-change", () => this.rememberWidths()));
		this.registerEvent(this.app.workspace.on("resize", () => this.rememberWidths()));

		this.addCommand({
			id: "toggle",
			name: "Toggle edge smacking on/off",
			callback: () => {
				this.enabled = !this.enabled;
				if (!this.enabled) this.cancelAll();
				new Notice(`Sidebar Smack ${this.enabled ? "on" : "off"}`);
			},
		});

		this.app.workspace.onLayoutReady(() => {
			void this.syncHelper();
			this.syncLineFlow();
		});
	}

	onunload() {
		this.lineFlow?.stop();
		this.cancelAll();
		this.raw?.stop();
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
	}

	async loadSettings() {
		const data = (await this.loadData()) ?? {};
		delete data.lineFlowMode; // replaced by per-device settings in 1.2.2
		this.settings = { ...DEFAULTS, ...data, width: { ...DEFAULTS.width, ...(data.width ?? {}) } };
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}

	// ── Which hardness model is live ────────────────────────────────────

	get pushSupported(): boolean {
		return Platform.isDesktopApp && Platform.isWin;
	}

	private get pushLive(): boolean {
		return this.pushStatus === "on" && this.settings.hardness === "push";
	}

	/** Start or stop the raw-input helper to match the settings. */
	async syncHelper() {
		const want = this.pushSupported && this.settings.hardness === "push" && this.settings.enableDesktop;
		if (!want) {
			this.raw?.stop();
			this.raw = null;
			this.pushStatus = "off";
			return;
		}
		if (this.raw?.running || this.pushStatus === "starting") return;
		this.pushStatus = "starting";
		const raw = new RawMouse();
		raw.onDelta = (dx) => this.onRaw(dx);
		raw.onDead = (why) => {
			this.pushStatus = "failed";
			this.raw = null;
			new Notice(`Sidebar Smack: push detection stopped (${why}). Using smack speed instead.`);
		};
		const ok = await raw.start();
		if (ok && this.settings.hardness === "push") {
			this.raw = raw;
			this.pushStatus = "on";
		} else {
			raw.stop();
			this.pushStatus = ok ? "off" : "failed";
			if (!ok) new Notice("Sidebar Smack: couldn't start push detection. Using smack speed instead.");
		}
	}

	/** Start, stop or refresh the line-width controller to match the settings. */
	syncLineFlow() {
		const s = this.settings;
		const want = s.lineSmooth || s.lineFlow;
		if (!want) {
			this.lineFlow?.stop();
			this.lineFlow = null;
			return;
		}
		if (!this.lineFlow) {
			this.lineFlow = new LineFlow(
				this.app,
				() => ({
					smooth: this.settings.lineSmooth,
					durationMs: this.settings.lineSmoothMs,
					flow: this.settings.lineFlow,
					mode: Platform.isMobile ? this.settings.lineFlowModeMobile : this.settings.lineFlowModeDesktop,
					width: this.settings.width,
				}),
				(side, w) => this.noteWidth(side, w)
			);
			this.lineFlow.start();
		} else this.lineFlow.refresh();
	}

	private noteWidth(side: Side, width: number) {
		width = Math.round(width);
		if (Math.abs(width - this.settings.width[side]) <= 2) return;
		this.settings.width[side] = width;
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		this.saveTimer = window.setTimeout(() => {
			this.saveTimer = null;
			void this.saveSettings();
		}, 2000);
	}

	private active(): boolean {
		if (!this.enabled) return false;
		return Platform.isMobile ? this.settings.enableMobile : this.settings.enableDesktop;
	}

	private sideEnabled(side: Side) {
		return side === "left" ? this.settings.enableLeft : this.settings.enableRight;
	}

	// ── Pointer events (both modes) ─────────────────────────────────────

	private onMove(e: PointerEvent) {
		if (e.pointerType !== "mouse") return;
		this.buttons = e.buttons;
		if (!this.active() && !this.calibration) return;
		if (e.buttons !== 0) {
			this.tracker.clear();
			return;
		}

		const events = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
		if (events.length) for (const ce of events) this.tracker.push(ce.clientX, ce.timeStamp);
		else this.tracker.push(e.clientX, e.timeStamp);

		const x = e.clientX;
		const w = window.innerWidth;
		const edge = this.settings.edgePx;
		this.lastX = x;

		if (x > edge + REARM_PX) this.armed.left = true;
		if (x < w - 1 - edge - REARM_PX) this.armed.right = true;

		if (this.pushLive) return; // push mode reacts to raw input, not arrival speed

		if (this.mode.kind === "peek") {
			const away = this.mode.side === "left" ? x > this.mode.zoneEdge : x < this.mode.zoneEdge;
			if (away) this.retract();
		}
		if (x <= edge && this.armed.left) this.impact("left");
		else if (x >= w - 1 - edge && this.armed.right) this.impact("right");
	}

	private onOut(e: PointerEvent) {
		if (e.pointerType !== "mouse" || e.relatedTarget !== null) return;
		const lastX = this.lastX;
		this.lastX = -1; // pointer left the window: it isn't pinned against anything
		if (this.pushLive || e.buttons !== 0) return;
		if (!this.active() && !this.calibration) return;
		const last = this.tracker.last;
		if (!last || lastX < 0) return;
		const w = window.innerWidth;
		if (e.clientX <= 0 || (last.x < 80 && this.tracker.speedToward("left") > 0)) {
			if (this.armed.left) this.impact("left");
		} else if (e.clientX >= w - 1 || (last.x > w - 80 && this.tracker.speedToward("right") > 0)) {
			if (this.armed.right) this.impact("right");
		}
	}

	private onDown(e: PointerEvent) {
		const inside = (el: HTMLElement | null) => !!el && e.target instanceof Node && el.contains(e.target);
		if (this.mode.kind === "peek") {
			if (inside(this.mode.ghost)) {
				e.preventDefault();
				e.stopPropagation();
				this.commitPeek();
			} else this.retract();
		}
		for (const side of SIDES) {
			const g = this.ghosts[side];
			if (!g) continue;
			if (inside(g)) {
				e.preventDefault();
				e.stopPropagation();
				this.pushCommit(side);
			} else {
				this.meters[side].reset();
				this.renderPush(side, 0);
			}
		}
	}

	private blocked(): boolean {
		return !!document.body.querySelector(".modal-container, .menu, .suggestion-container, .prompt");
	}

	// ── Push mode ───────────────────────────────────────────────────────

	private pinnedSide(): Side | null {
		const x = this.lastX;
		if (x < 0) return null;
		const edge = this.settings.edgePx;
		if (x <= edge) return "left";
		if (x >= window.innerWidth - 1 - edge) return "right";
		return null;
	}

	private onRaw(dx: number) {
		if (!this.pushLive) return;
		if (!this.active() && !this.calibration) return;
		if (this.buttons !== 0 || !document.hasFocus()) return;
		const side = this.pinnedSide();
		if (!side) return;
		const into = side === "left" ? -dx : dx;
		if (into <= 0) return;
		if (!this.calibration && (!this.armed[side] || !this.sideEnabled(side) || this.blocked())) return;
		const m = this.meters[side];
		m.halfLifeMs = this.settings.springMs;
		m.add(into, performance.now());
		if (!this.loop) this.loop = requestAnimationFrame(this.tick);
	}

	private tick = () => {
		this.loop = 0;
		const now = performance.now();
		let busy = false;
		for (const side of SIDES) {
			const m = this.meters[side];
			const v = m.at(now);
			if (this.calibration) {
				if (v === 0 && m.peak > 5) {
					this.calibration(this.reading(side, m.peak));
					m.reset();
				}
				busy ||= v > 0;
				continue;
			}
			if (v >= Math.max(this.settings.pushOpen, this.settings.pushLight + 1)) {
				if (this.settings.debug) this.debugNotice(this.reading(side, v));
				this.pushCommit(side);
				continue;
			}
			if (v === 0 && m.peak > 5) {
				if (this.settings.debug) this.debugNotice(this.reading(side, m.peak));
				m.reset();
			}
			const span = Math.max(1, this.settings.pushOpen - this.settings.pushLight);
			const frac = v <= this.settings.pushLight ? 0 : Math.min(1, (v - this.settings.pushLight) / span);
			this.renderPush(side, frac);
			busy ||= v > 0;
		}
		if (busy) this.loop = requestAnimationFrame(this.tick);
	};

	private reading(side: Side, value: number): Reading {
		const s = this.settings;
		const strength: Strength = value >= s.pushOpen ? "hard" : value > s.pushLight ? "medium" : "light";
		return { side, value, unit: "pressure", strength };
	}

	/** frac 0..1 — how far toward opening (or closing) the current push has got. */
	private renderPush(side: Side, frac: number) {
		const split = this.split(side);
		const reveal = frac * (this.settings.pushReveal / 100);
		if (split.collapsed) {
			let g = this.ghosts[side];
			if (reveal <= 0) {
				if (g) {
					g.remove();
					this.ghosts[side] = null;
				}
				return;
			}
			if (!g) g = this.ghosts[side] = this.makeGhost(side, true);
			const panel = g.firstElementChild as HTMLElement;
			const off = (1 - reveal) * 100;
			panel.style.transform = `translateX(${side === "left" ? -off : off}%)`;
		} else {
			const el = this.splitEl(side);
			if (!el) return;
			if (reveal <= 0) {
				if (this.pulled[side]) el.style.removeProperty("translate");
				this.pulled[side] = false;
				return;
			}
			this.pulled[side] = true;
			const pct = reveal * 100;
			el.style.setProperty("translate", `${side === "left" ? -pct : pct}% 0`);
		}
	}

	private pushCommit(side: Side) {
		this.meters[side].reset();
		this.armed[side] = false; // move off the edge before the next push counts
		const split = this.split(side);
		if (split.collapsed) {
			const g = this.ghosts[side];
			this.ghosts[side] = null;
			if (g) {
				g.addClass("is-committing");
				window.setTimeout(() => {
					split.expand();
					g.addClass("is-fading");
					window.setTimeout(() => g.remove(), 200);
				}, 110);
			} else split.expand();
		} else {
			const el = this.splitEl(side);
			if (el && this.pulled[side]) el.style.removeProperty("translate");
			this.pulled[side] = false;
			split.collapse();
		}
	}

	// ── Speed mode ──────────────────────────────────────────────────────

	private impact(side: Side) {
		this.armed[side] = false;
		const speed = this.tracker.speedToward(side);
		const strength = classify(speed, this.settings.lightMax, this.settings.hardMin);
		const r: Reading = { side, value: speed, unit: "px/s", strength };

		if (this.calibration) {
			this.calibration(r);
			return;
		}
		if (this.settings.debug) this.debugNotice(r);
		if (!this.sideEnabled(side) || this.blocked()) return;

		const split = this.split(side);
		if (split.collapsed) {
			if (this.mode.kind === "peek" && this.mode.side === side) {
				if (strength !== "light") this.commitPeek();
				return;
			}
			if (strength === "hard") {
				this.cancelMode();
				split.expand();
			} else if (strength === "medium") this.startPeek(side);
		} else {
			const followUp = this.mode.kind === "tug" && this.mode.side === side && performance.now() < this.mode.until;
			if (strength === "hard" || (followUp && strength === "medium")) {
				this.cancelMode();
				split.collapse();
			} else if (strength === "medium") this.startTug(side);
		}
	}

	private startPeek(side: Side) {
		this.cancelMode();
		const peek = Math.round((this.fullWidth(side) * this.settings.peekPercent) / 100);
		const anchor = this.anchor(side);
		const clip = this.makeGhost(side, false);
		clip.style.setProperty("--smack-peek", `${peek}px`);
		requestAnimationFrame(() => clip.addClass("is-peeking"));

		const zoneEdge = side === "left" ? anchor + peek + PEEK_SLACK_PX : anchor - peek - PEEK_SLACK_PX;
		const dwell = this.settings.dwellMs;
		const timer = window.setTimeout(() => {
			if (this.mode.kind !== "peek" || this.mode.ghost !== clip) return;
			if (dwell <= 0) return this.retract();
			const inZone = side === "left" ? this.lastX <= zoneEdge : this.lastX >= zoneEdge;
			if (inZone) this.commitPeek();
			else this.retract();
		}, dwell > 0 ? dwell : NO_PEEK_HOLD_MS);

		this.mode = { kind: "peek", side, ghost: clip, zoneEdge, timer };
	}

	private commitPeek() {
		if (this.mode.kind !== "peek") return;
		const { side, ghost, timer } = this.mode;
		window.clearTimeout(timer);
		this.mode = { kind: "idle" };
		ghost.addClass("is-committing");
		window.setTimeout(() => {
			this.split(side).expand();
			ghost.addClass("is-fading");
			window.setTimeout(() => ghost.remove(), 200);
		}, 130);
	}

	private retract() {
		if (this.mode.kind !== "peek") return;
		const { ghost, timer } = this.mode;
		window.clearTimeout(timer);
		this.mode = { kind: "idle" };
		ghost.removeClass("is-peeking");
		window.setTimeout(() => ghost.remove(), 260);
	}

	private startTug(side: Side) {
		this.cancelMode();
		const el = this.splitEl(side);
		if (el) {
			el.removeClass("sidebar-smack-tug-left", "sidebar-smack-tug-right");
			void el.offsetWidth;
			el.addClass(`sidebar-smack-tug-${side}`);
			el.addEventListener("animationend", () => el.removeClass(`sidebar-smack-tug-${side}`), { once: true });
		}
		this.mode = { kind: "tug", side, until: performance.now() + this.settings.secondSmackMs };
	}

	private cancelMode() {
		if (this.mode.kind === "peek") {
			window.clearTimeout(this.mode.timer);
			this.mode.ghost.remove();
		}
		this.mode = { kind: "idle" };
	}

	private cancelAll() {
		this.cancelMode();
		for (const side of SIDES) {
			this.meters[side].reset();
			this.renderPush(side, 0);
		}
	}

	// ── Shared helpers ──────────────────────────────────────────────────

	private debugNotice(r: Reading) {
		new Notice(`${r.side}: ${Math.round(r.value)} ${r.unit} → ${r.strength}`, 1500);
	}

	private split(side: Side) {
		return side === "left" ? this.app.workspace.leftSplit : this.app.workspace.rightSplit;
	}

	private splitEl(side: Side): HTMLElement | null {
		const el = (this.split(side) as unknown as { containerEl?: HTMLElement }).containerEl;
		if (el instanceof HTMLElement) return el;
		return document.body.querySelector<HTMLElement>(
			side === "left" ? ".mod-left-split, .workspace-drawer.mod-left" : ".mod-right-split, .workspace-drawer.mod-right"
		);
	}

	private fullWidth(side: Side) {
		const size = (this.split(side) as unknown as { size?: unknown }).size;
		const w = typeof size === "number" && size > 50 ? size : this.settings.width[side] >= 150 ? this.settings.width[side] : 300;
		return Math.min(w, window.innerWidth * 0.85);
	}

	private rememberWidths() {
		for (const side of SIDES) {
			const split = this.split(side);
			const size = (split as unknown as { size?: unknown }).size;
			if (typeof size === "number" && size > 50) this.noteWidth(side, size);
			else if (!split.collapsed && Platform.isMobile) {
				const width = this.splitEl(side)?.getBoundingClientRect().width ?? 0;
				if (width >= 150) this.noteWidth(side, width);
			}
		}
	}

	private anchor(side: Side): number {
		const ribbon = document.body.querySelector<HTMLElement>(`.workspace-ribbon.mod-${side}`);
		const rect = ribbon && ribbon.offsetParent !== null ? ribbon.getBoundingClientRect() : null;
		const usable = rect && rect.width > 0 && rect.width < 120;
		if (side === "left") return usable ? rect!.right : 0;
		return usable ? rect!.left : window.innerWidth;
	}

	/** A sidebar-coloured panel clipped to where the real sidebar would appear. */
	private makeGhost(side: Side, live: boolean): HTMLElement {
		const full = this.fullWidth(side);
		const anchor = this.anchor(side);
		const ws = this.app.workspace.containerEl.getBoundingClientRect();
		const clip = document.body.createDiv({ cls: `sidebar-smack-clip mod-${side}${live ? " is-live" : ""}` });
		clip.style.top = `${ws.top}px`;
		clip.style.height = `${ws.height}px`;
		clip.style.width = `${full}px`;
		if (side === "left") clip.style.left = `${anchor}px`;
		else clip.style.right = `${window.innerWidth - anchor}px`;
		const panel = clip.createDiv({ cls: "sidebar-smack-panel" });
		panel.createDiv({ cls: "sidebar-smack-grip" });
		return clip;
	}
}

// ── Settings ────────────────────────────────────────────────────────────

class SmackSettingTab extends PluginSettingTab {
	constructor(app: App, private plugin: SidebarSmackPlugin) {
		super(app, plugin);
	}

	display(): void {
		const { containerEl } = this;
		const p = this.plugin;
		const s = p.settings;
		const save = () => void p.saveSettings();
		containerEl.empty();

		const usingPush = p.pushSupported && s.hardness === "push";

		// Live calibration: while this tab is open, gestures are measured but do nothing.
		const cal = containerEl.createDiv({ cls: "sidebar-smack-calibrate" });
		cal.createEl("strong", { text: "Calibrate" });
		const status =
			!usingPush ? "Measuring how fast you hit the edge." :
			p.pushStatus === "on" ? "Measuring how hard you keep pushing." :
			p.pushStatus === "starting" ? "Starting push detection… (a few seconds the first time)" :
			"Push detection isn't running, so smack speed is being used.";
		cal.createDiv({
			text: `${status} With this tab open, push or smack against either edge. Readings show here and nothing opens. Set the two limits below between your soft, medium and hard readings.`,
			cls: "setting-item-description",
		});
		const list = cal.createEl("ul");
		list.createEl("li", { text: "Waiting…", cls: "sidebar-smack-muted" });
		const readings: string[] = [];
		p.calibration = (r) => {
			const action = { light: "nothing", medium: "peek", hard: "open / close" }[r.strength];
			readings.unshift(`${r.side} · ${Math.round(r.value).toLocaleString()} ${r.unit} → ${r.strength} (${action})`);
			readings.length = Math.min(readings.length, 6);
			list.empty();
			readings.forEach((t, i) => list.createEl("li", { text: t, cls: i === 0 ? "is-latest" : "" }));
		};

		new Setting(containerEl).setName("Where").setHeading();
		new Setting(containerEl).setName("Left edge").addToggle((t) =>
			t.setValue(s.enableLeft).onChange((v) => ((s.enableLeft = v), save()))
		);
		new Setting(containerEl).setName("Right edge").addToggle((t) =>
			t.setValue(s.enableRight).onChange((v) => ((s.enableRight = v), save()))
		);
		new Setting(containerEl).setName("On desktop").addToggle((t) =>
			t.setValue(s.enableDesktop).onChange(async (v) => {
				s.enableDesktop = v;
				await p.saveSettings();
				await p.syncHelper();
			})
		);
		new Setting(containerEl)
			.setName("On iPad / mobile")
			.setDesc("Uses the trackpad or mouse pointer. Finger swipes are left to Obsidian.")
			.addToggle((t) => t.setValue(s.enableMobile).onChange((v) => ((s.enableMobile = v), save())));

		if (p.pushSupported) {
			new Setting(containerEl)
				.setName("Hardness")
				.setDesc("Push: how hard you keep pushing once the cursor is against the edge (Windows only; runs a tiny hidden helper). Speed: how fast the cursor hits the edge.")
				.addDropdown((d) =>
					d.addOption("push", "How hard I keep pushing")
						.addOption("speed", "How fast I hit the edge")
						.setValue(s.hardness)
						.onChange(async (v) => {
							s.hardness = v as Hardness;
							await p.saveSettings();
							await p.syncHelper();
							this.display();
						})
				);
		}

		if (usingPush) {
			new Setting(containerEl).setName("Push").setHeading();
			new Setting(containerEl)
				.setName("Light limit")
				.setDesc("Push pressure at or below this does nothing.")
				.addSlider((sl) =>
					sl.setLimits(0, 1000, 10).setValue(s.pushLight).setDynamicTooltip()
						.onChange((v) => ((s.pushLight = v), save()))
				);
			new Setting(containerEl)
				.setName("Open / close at")
				.setDesc("Push pressure that opens a closed sidebar or closes an open one. In between, the sidebar follows your push.")
				.addSlider((sl) =>
					sl.setLimits(50, 3000, 25).setValue(s.pushOpen).setDynamicTooltip()
						.onChange((v) => ((s.pushOpen = v), save()))
				);
			new Setting(containerEl)
				.setName("Spring back (ms)")
				.setDesc("How quickly pressure drains when you ease off. Lower = snappier slide back, but harder to build up.")
				.addSlider((sl) =>
					sl.setLimits(40, 400, 10).setValue(s.springMs).setDynamicTooltip()
						.onChange((v) => ((s.springMs = v), save()))
				);
			new Setting(containerEl)
				.setName("Furthest peek (%)")
				.setDesc("How far the sidebar slides out just before it snaps open.")
				.addSlider((sl) =>
					sl.setLimits(20, 90, 5).setValue(s.pushReveal).setDynamicTooltip()
						.onChange((v) => ((s.pushReveal = v), save()))
				);
		}

		new Setting(containerEl).setName(usingPush ? "Smack speed (iPad and fallback)" : "Smack speed").setHeading();
		new Setting(containerEl)
			.setName("Light limit (px/s)")
			.setDesc("Smacks at or below this speed do nothing.")
			.addSlider((sl) =>
				sl.setLimits(200, 6000, 100).setValue(s.lightMax).setDynamicTooltip()
					.onChange((v) => ((s.lightMax = v), save()))
			);
		new Setting(containerEl)
			.setName("Hard threshold (px/s)")
			.setDesc("At or above this, the sidebar opens or closes straight away. Anything between the two peeks.")
			.addSlider((sl) =>
				sl.setLimits(1000, 15000, 250).setValue(s.hardMin).setDynamicTooltip()
					.onChange((v) => ((s.hardMin = v), save()))
			);
		new Setting(containerEl)
			.setName("Peek size (%)")
			.addSlider((sl) =>
				sl.setLimits(15, 80, 5).setValue(s.peekPercent).setDynamicTooltip()
					.onChange((v) => ((s.peekPercent = v), save()))
			);
		new Setting(containerEl)
			.setName("Hold to open (ms)")
			.setDesc("Leave the pointer on a peek this long and it opens. 0 = never.")
			.addSlider((sl) =>
				sl.setLimits(0, 1500, 50).setValue(s.dwellMs).setDynamicTooltip()
					.onChange((v) => ((s.dwellMs = v), save()))
			);
		new Setting(containerEl)
			.setName("Follow-up window (ms)")
			.setDesc("After a medium smack on an open sidebar, a second smack within this time closes it.")
			.addSlider((sl) =>
				sl.setLimits(300, 2000, 50).setValue(s.secondSmackMs).setDynamicTooltip()
					.onChange((v) => ((s.secondSmackMs = v), save()))
			);

		new Setting(containerEl).setName("Readable line length").setHeading();
		const lineSave = async () => {
			await p.saveSettings();
			p.syncLineFlow();
		};
		new Setting(containerEl)
			.setName("Animate line length")
			.setDesc("Glide instead of snapping when readable line length is toggled or a sidebar opens or closes.")
			.addToggle((t) => t.setValue(s.lineSmooth).onChange(async (v) => ((s.lineSmooth = v), await lineSave())));
		new Setting(containerEl)
			.setName("Animation length (ms)")
			.addSlider((sl) =>
				sl.setLimits(80, 600, 10).setValue(s.lineSmoothMs).setDynamicTooltip()
					.onChange(async (v) => ((s.lineSmoothMs = v), await lineSave()))
			);
		new Setting(containerEl)
			.setName("Grow into closed sidebars")
			.setDesc("With readable line length on, the text column normally sits where it is with both sidebars open. Close a sidebar and the text widens into the space it frees, keeping the other edge still. Only for a note that fills the main area.")
			.addToggle((t) => t.setValue(s.lineFlow).onChange(async (v) => ((s.lineFlow = v), await lineSave())));
		const edgeSetting = (name: string, key: "lineFlowModeDesktop" | "lineFlowModeMobile") =>
			new Setting(containerEl)
				.setName(name)
				.setDesc("Closed side: closing the left sidebar moves the left edge out. Opposite side: closing the left sidebar moves the right edge out.")
				.addDropdown((d) =>
					d.addOption("freed", "Closed side")
						.addOption("opposite", "Opposite side")
						.setValue(s[key])
						.onChange(async (v) => ((s[key] = v as FlowMode), await lineSave()))
				);
		edgeSetting("Which edge moves — PC", "lineFlowModeDesktop");
		edgeSetting("Which edge moves — iPad", "lineFlowModeMobile");

		new Setting(containerEl).setName("Other").setHeading();
		new Setting(containerEl)
			.setName("Edge tolerance (px)")
			.setDesc("How close to the edge counts as touching it.")
			.addSlider((sl) =>
				sl.setLimits(0, 12, 1).setValue(s.edgePx).setDynamicTooltip()
					.onChange((v) => ((s.edgePx = v), save()))
			);
		new Setting(containerEl)
			.setName("Show readings")
			.setDesc("Pop up a notice with the reading every time you push or smack an edge.")
			.addToggle((t) => t.setValue(s.debug).onChange((v) => ((s.debug = v), save())));
		new Setting(containerEl).setName("Reset to defaults").addButton((b) =>
			b.setButtonText("Reset").onClick(async () => {
				p.settings = { ...DEFAULTS, width: s.width };
				await p.saveSettings();
				await p.syncHelper();
				p.syncLineFlow();
				this.display();
			})
		);

		containerEl.createDiv({ cls: "sidebar-smack-version", text: `Sidebar Smack v${p.manifest?.version ?? "?"}` });
	}

	hide(): void {
		this.plugin.calibration = null;
	}
}
