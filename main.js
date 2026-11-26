"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/main.ts
var main_exports = {};
__export(main_exports, {
  default: () => SidebarSmackPlugin
});
module.exports = __toCommonJS(main_exports);
var import_obsidian = require("obsidian");

// src/gesture.ts
var VelocityTracker = class {
  constructor(historyMs = 200, maxSamples = 64) {
    this.historyMs = historyMs;
    this.maxSamples = maxSamples;
    this.samples = [];
  }
  push(x, t) {
    const last = this.samples[this.samples.length - 1];
    if (last && t < last.t) this.samples = [];
    this.samples.push({ x, t });
    const cutoff = t - this.historyMs;
    while (this.samples.length > this.maxSamples || this.samples.length > 2 && this.samples[0].t < cutoff) {
      this.samples.shift();
    }
  }
  clear() {
    this.samples = [];
  }
  get last() {
    return this.samples[this.samples.length - 1];
  }
  /**
   * Speed toward `side`, in CSS px per second, over roughly the last
   * `windowMs` before the newest sample. Movement away from the edge counts
   * as 0. If the pointer jumped to the edge in one big event (a very fast
   * flick), the previous sample is used even if it is older than the window,
   * up to `maxGapMs`.
   */
  speedToward(side, windowMs = 40, maxGapMs = 150) {
    const n = this.samples.length;
    if (n < 2) return 0;
    const end = this.samples[n - 1];
    let start;
    for (let i = n - 2; i >= 0; i--) {
      const s = this.samples[i];
      if (end.t - s.t > maxGapMs) break;
      start = s;
      if (end.t - s.t >= windowMs) break;
    }
    if (!start) return 0;
    const dt = Math.max(end.t - start.t, 4);
    const dx = side === "left" ? start.x - end.x : end.x - start.x;
    return dx > 0 ? dx / dt * 1e3 : 0;
  }
};
function classify(speed, lightMax, hardMin) {
  const hard = Math.max(hardMin, lightMax);
  if (speed >= hard) return "hard";
  if (speed > lightMax) return "medium";
  return "light";
}
var PushMeter = class {
  constructor(halfLifeMs = 120) {
    this.halfLifeMs = halfLifeMs;
    this.value = 0;
    this.peak = 0;
    this.t = 0;
  }
  at(now) {
    if (this.t) {
      const dt = now - this.t;
      if (dt > 0) this.value *= Math.pow(0.5, dt / this.halfLifeMs);
    }
    this.t = now;
    if (this.value < 0.5) this.value = 0;
    return this.value;
  }
  add(amount, now) {
    this.at(now);
    this.value += amount;
    if (this.value > this.peak) this.peak = this.value;
  }
  reset() {
    this.value = 0;
    this.peak = 0;
    this.t = 0;
  }
};

// src/rawinput.ts
var CSHARP = String.raw`
using System;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

public class SidebarSmackRaw : NativeWindow {
    [StructLayout(LayoutKind.Sequential)]
    struct RAWINPUTDEVICE { public ushort UsagePage; public ushort Usage; public uint Flags; public IntPtr Target; }

    [DllImport("user32.dll", SetLastError = true)]
    static extern bool RegisterRawInputDevices(RAWINPUTDEVICE[] devices, uint count, uint size);

    [DllImport("user32.dll")]
    static extern uint GetRawInputData(IntPtr hRawInput, uint command, IntPtr data, ref uint size, uint headerSize);

    const int WM_INPUT = 0x00FF;
    const uint RID_INPUT = 0x10000003;
    const uint RIDEV_INPUTSINK = 0x00000100;
    static readonly int Header = 8 + 2 * IntPtr.Size;

    readonly IntPtr buf = Marshal.AllocHGlobal(512);
    int accX, accY;

    SidebarSmackRaw() {
        CreateParams cp = new CreateParams();
        cp.Parent = new IntPtr(-3); // HWND_MESSAGE: invisible message-only window
        CreateHandle(cp);
        RAWINPUTDEVICE[] d = new RAWINPUTDEVICE[1];
        d[0].UsagePage = 1; d[0].Usage = 2; d[0].Flags = RIDEV_INPUTSINK; d[0].Target = Handle;
        if (!RegisterRawInputDevices(d, 1, (uint)Marshal.SizeOf(typeof(RAWINPUTDEVICE)))) {
            Console.Out.WriteLine("ERR " + Marshal.GetLastWin32Error());
            Environment.Exit(2);
        }
        System.Windows.Forms.Timer t = new System.Windows.Forms.Timer();
        t.Interval = 8;
        t.Tick += delegate { Flush(); };
        t.Start();
        Console.Out.WriteLine("READY");
    }

    void Flush() {
        if (accX != 0 || accY != 0) {
            Console.Out.WriteLine(accX + " " + accY);
            accX = 0; accY = 0;
        }
    }

    protected override void WndProc(ref Message m) {
        if (m.Msg == WM_INPUT) {
            uint size = 512;
            uint r = GetRawInputData(m.LParam, RID_INPUT, buf, ref size, (uint)Header);
            if (r != uint.MaxValue && r >= Header + 20 && Marshal.ReadInt32(buf, 0) == 0) { // RIM_TYPEMOUSE
                ushort flags = (ushort)Marshal.ReadInt16(buf, Header);
                if ((flags & 1) == 0) { // relative movement only (skip tablets / remote desktop)
                    accX += Marshal.ReadInt32(buf, Header + 12);
                    accY += Marshal.ReadInt32(buf, Header + 16);
                }
            }
        }
        base.WndProc(ref m);
    }

    public static void Run() {
        Thread watch = new Thread(delegate () {
            try { while (Console.In.ReadLine() != null) { } } catch { }
            Environment.Exit(0);
        });
        watch.IsBackground = true;
        watch.Start();
        new SidebarSmackRaw();
        Application.Run();
    }
}
`;
var SCRIPT = `$ErrorActionPreference = 'Stop'
try {
Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition @'
${CSHARP}
'@
[SidebarSmackRaw]::Run()
} catch { [Console]::Out.WriteLine("ERR " + $_.Exception.Message); exit 1 }
`;
var RawMouse = class {
  constructor() {
    this.onDelta = () => {
    };
    this.onDead = () => {
    };
    this.proc = null;
    this.stopping = false;
  }
  /** Resolves true once the helper is listening, false if it couldn't start. */
  start() {
    this.stop();
    this.stopping = false;
    return new Promise((resolve) => {
      let settled = false;
      const settle = (ok, why = "") => {
        if (settled) return;
        settled = true;
        if (!ok) {
          console.warn("[sidebar-smack] raw input helper failed:", why);
          this.stop();
        }
        resolve(ok);
      };
      let proc;
      try {
        const { spawn } = require("child_process");
        const encoded = Buffer.from(SCRIPT, "utf16le").toString("base64");
        proc = spawn(
          "powershell.exe",
          ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
          { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] }
        );
      } catch (e) {
        settle(false, String(e));
        return;
      }
      this.proc = proc;
      let pending = "";
      proc.stdout.on("data", (chunk) => {
        pending += chunk.toString();
        let nl;
        while ((nl = pending.indexOf("\n")) >= 0) {
          const line = pending.slice(0, nl).trim();
          pending = pending.slice(nl + 1);
          if (!line) continue;
          if (line === "READY") settle(true);
          else if (line.startsWith("ERR")) settle(false, line);
          else {
            const sp = line.indexOf(" ");
            const dx = parseInt(line.slice(0, sp), 10);
            const dy = parseInt(line.slice(sp + 1), 10);
            if (!Number.isNaN(dx)) this.onDelta(dx, dy || 0);
          }
        }
      });
      proc.on("error", (e) => settle(false, String(e)));
      proc.on("exit", (code) => {
        const was = this.proc === proc;
        if (was) this.proc = null;
        if (!settled) settle(false, `exited with ${code}`);
        else if (was && !this.stopping) this.onDead(`helper exited (${code})`);
      });
      window.setTimeout(() => settle(false, "timed out starting"), 2e4);
    });
  }
  get running() {
    return this.proc !== null;
  }
  stop() {
    var _a;
    this.stopping = true;
    const p = this.proc;
    this.proc = null;
    if (!p) return;
    try {
      (_a = p.stdin) == null ? void 0 : _a.end();
    } catch (e) {
    }
    try {
      p.kill();
    } catch (e) {
    }
  }
};

// src/main.ts
var DEFAULTS = {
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
  edgePx: 0,
  debug: false,
  width: { left: 526, right: 448 }
};
var REARM_PX = 30;
var PEEK_SLACK_PX = 24;
var NO_PEEK_HOLD_MS = 1500;
var SIDES = ["left", "right"];
var SidebarSmackPlugin = class extends import_obsidian.Plugin {
  constructor() {
    super(...arguments);
    this.calibration = null;
    this.pushStatus = "off";
    // speed mode
    this.tracker = new VelocityTracker();
    this.mode = { kind: "idle" };
    // push mode
    this.raw = null;
    this.meters = { left: new PushMeter(), right: new PushMeter() };
    this.ghosts = { left: null, right: null };
    this.pulled = { left: false, right: false };
    // open sidebar is being tugged
    this.loop = 0;
    this.buttons = 0;
    // shared
    this.armed = { left: true, right: true };
    this.lastX = -1;
    this.enabled = true;
    this.saveTimer = null;
    this.tick = () => {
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
          busy || (busy = v > 0);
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
        busy || (busy = v > 0);
      }
      if (busy) this.loop = requestAnimationFrame(this.tick);
    };
  }
  async onload() {
    await this.loadSettings();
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
        new import_obsidian.Notice(`Sidebar Smack ${this.enabled ? "on" : "off"}`);
      }
    });
    this.app.workspace.onLayoutReady(() => void this.syncHelper());
  }
  onunload() {
    var _a;
    this.cancelAll();
    (_a = this.raw) == null ? void 0 : _a.stop();
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
  }
  async loadSettings() {
    var _a, _b;
    const data = (_a = await this.loadData()) != null ? _a : {};
    this.settings = { ...DEFAULTS, ...data, width: { ...DEFAULTS.width, ...(_b = data.width) != null ? _b : {} } };
  }
  async saveSettings() {
    await this.saveData(this.settings);
  }
  // ── Which hardness model is live ────────────────────────────────────
  get pushSupported() {
    return import_obsidian.Platform.isDesktopApp && import_obsidian.Platform.isWin;
  }
  get pushLive() {
    return this.pushStatus === "on" && this.settings.hardness === "push";
  }
  /** Start or stop the raw-input helper to match the settings. */
  async syncHelper() {
    var _a, _b;
    const want = this.pushSupported && this.settings.hardness === "push" && this.settings.enableDesktop;
    if (!want) {
      (_a = this.raw) == null ? void 0 : _a.stop();
      this.raw = null;
      this.pushStatus = "off";
      return;
    }
    if (((_b = this.raw) == null ? void 0 : _b.running) || this.pushStatus === "starting") return;
    this.pushStatus = "starting";
    const raw = new RawMouse();
    raw.onDelta = (dx) => this.onRaw(dx);
    raw.onDead = (why) => {
      this.pushStatus = "failed";
      this.raw = null;
      new import_obsidian.Notice(`Sidebar Smack: push detection stopped (${why}). Using smack speed instead.`);
    };
    const ok = await raw.start();
    if (ok && this.settings.hardness === "push") {
      this.raw = raw;
      this.pushStatus = "on";
    } else {
      raw.stop();
      this.pushStatus = ok ? "off" : "failed";
      if (!ok) new import_obsidian.Notice("Sidebar Smack: couldn't start push detection. Using smack speed instead.");
    }
  }
  active() {
    if (!this.enabled) return false;
    return import_obsidian.Platform.isMobile ? this.settings.enableMobile : this.settings.enableDesktop;
  }
  sideEnabled(side) {
    return side === "left" ? this.settings.enableLeft : this.settings.enableRight;
  }
  // ── Pointer events (both modes) ─────────────────────────────────────
  onMove(e) {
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
    if (this.pushLive) return;
    if (this.mode.kind === "peek") {
      const away = this.mode.side === "left" ? x > this.mode.zoneEdge : x < this.mode.zoneEdge;
      if (away) this.retract();
    }
    if (x <= edge && this.armed.left) this.impact("left");
    else if (x >= w - 1 - edge && this.armed.right) this.impact("right");
  }
  onOut(e) {
    if (e.pointerType !== "mouse" || e.relatedTarget !== null) return;
    const lastX = this.lastX;
    this.lastX = -1;
    if (this.pushLive || e.buttons !== 0) return;
    if (!this.active() && !this.calibration) return;
    const last = this.tracker.last;
    if (!last || lastX < 0) return;
    const w = window.innerWidth;
    if (e.clientX <= 0 || last.x < 80 && this.tracker.speedToward("left") > 0) {
      if (this.armed.left) this.impact("left");
    } else if (e.clientX >= w - 1 || last.x > w - 80 && this.tracker.speedToward("right") > 0) {
      if (this.armed.right) this.impact("right");
    }
  }
  onDown(e) {
    const inside = (el) => !!el && e.target instanceof Node && el.contains(e.target);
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
  blocked() {
    return !!document.body.querySelector(".modal-container, .menu, .suggestion-container, .prompt");
  }
  // ── Push mode ───────────────────────────────────────────────────────
  pinnedSide() {
    const x = this.lastX;
    if (x < 0) return null;
    const edge = this.settings.edgePx;
    if (x <= edge) return "left";
    if (x >= window.innerWidth - 1 - edge) return "right";
    return null;
  }
  onRaw(dx) {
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
  reading(side, value) {
    const s = this.settings;
    const strength = value >= s.pushOpen ? "hard" : value > s.pushLight ? "medium" : "light";
    return { side, value, unit: "pressure", strength };
  }
  /** frac 0..1 — how far toward opening (or closing) the current push has got. */
  renderPush(side, frac) {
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
      const panel = g.firstElementChild;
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
  pushCommit(side) {
    this.meters[side].reset();
    this.armed[side] = false;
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
  impact(side) {
    this.armed[side] = false;
    const speed = this.tracker.speedToward(side);
    const strength = classify(speed, this.settings.lightMax, this.settings.hardMin);
    const r = { side, value: speed, unit: "px/s", strength };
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
      if (strength === "hard" || followUp && strength === "medium") {
        this.cancelMode();
        split.collapse();
      } else if (strength === "medium") this.startTug(side);
    }
  }
  startPeek(side) {
    this.cancelMode();
    const peek = Math.round(this.fullWidth(side) * this.settings.peekPercent / 100);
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
  commitPeek() {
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
  retract() {
    if (this.mode.kind !== "peek") return;
    const { ghost, timer } = this.mode;
    window.clearTimeout(timer);
    this.mode = { kind: "idle" };
    ghost.removeClass("is-peeking");
    window.setTimeout(() => ghost.remove(), 260);
  }
  startTug(side) {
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
  cancelMode() {
    if (this.mode.kind === "peek") {
      window.clearTimeout(this.mode.timer);
      this.mode.ghost.remove();
    }
    this.mode = { kind: "idle" };
  }
  cancelAll() {
    this.cancelMode();
    for (const side of SIDES) {
      this.meters[side].reset();
      this.renderPush(side, 0);
    }
  }
  // ── Shared helpers ──────────────────────────────────────────────────
  debugNotice(r) {
    new import_obsidian.Notice(`${r.side}: ${Math.round(r.value)} ${r.unit} \u2192 ${r.strength}`, 1500);
  }
  split(side) {
    return side === "left" ? this.app.workspace.leftSplit : this.app.workspace.rightSplit;
  }
  splitEl(side) {
    const el = this.split(side).containerEl;
    if (el instanceof HTMLElement) return el;
    return document.body.querySelector(
      side === "left" ? ".mod-left-split, .workspace-drawer.mod-left" : ".mod-right-split, .workspace-drawer.mod-right"
    );
  }
  fullWidth(side) {
    return Math.min(this.settings.width[side], window.innerWidth * 0.85);
  }
  rememberWidths() {
    var _a, _b;
    let changed = false;
    for (const side of SIDES) {
      if (this.split(side).collapsed) continue;
      const width = Math.round((_b = (_a = this.splitEl(side)) == null ? void 0 : _a.getBoundingClientRect().width) != null ? _b : 0);
      if (width > 80 && Math.abs(width - this.settings.width[side]) > 2) {
        this.settings.width[side] = width;
        changed = true;
      }
    }
    if (changed) {
      if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
      this.saveTimer = window.setTimeout(() => {
        this.saveTimer = null;
        void this.saveSettings();
      }, 2e3);
    }
  }
  anchor(side) {
    const ribbon = document.body.querySelector(`.workspace-ribbon.mod-${side}`);
    const rect = ribbon && ribbon.offsetParent !== null ? ribbon.getBoundingClientRect() : null;
    const usable = rect && rect.width > 0 && rect.width < 120;
    if (side === "left") return usable ? rect.right : 0;
    return usable ? rect.left : window.innerWidth;
  }
  /** A sidebar-coloured panel clipped to where the real sidebar would appear. */
  makeGhost(side, live) {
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
};
var SmackSettingTab = class extends import_obsidian.PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }
  display() {
    const { containerEl } = this;
    const p = this.plugin;
    const s = p.settings;
    const save = () => void p.saveSettings();
    containerEl.empty();
    const usingPush = p.pushSupported && s.hardness === "push";
    const cal = containerEl.createDiv({ cls: "sidebar-smack-calibrate" });
    cal.createEl("strong", { text: "Calibrate" });
    const status = !usingPush ? "Measuring how fast you hit the edge." : p.pushStatus === "on" ? "Measuring how hard you keep pushing." : p.pushStatus === "starting" ? "Starting push detection\u2026 (a few seconds the first time)" : "Push detection isn't running, so smack speed is being used.";
    cal.createDiv({
      text: `${status} With this tab open, push or smack against either edge. Readings show here and nothing opens. Set the two limits below between your soft, medium and hard readings.`,
      cls: "setting-item-description"
    });
    const list = cal.createEl("ul");
    list.createEl("li", { text: "Waiting\u2026", cls: "sidebar-smack-muted" });
    const readings = [];
    p.calibration = (r) => {
      const action = { light: "nothing", medium: "peek", hard: "open / close" }[r.strength];
      readings.unshift(`${r.side} \xB7 ${Math.round(r.value).toLocaleString()} ${r.unit} \u2192 ${r.strength} (${action})`);
      readings.length = Math.min(readings.length, 6);
      list.empty();
      readings.forEach((t, i) => list.createEl("li", { text: t, cls: i === 0 ? "is-latest" : "" }));
    };
    new import_obsidian.Setting(containerEl).setName("Where").setHeading();
    new import_obsidian.Setting(containerEl).setName("Left edge").addToggle(
      (t) => t.setValue(s.enableLeft).onChange((v) => (s.enableLeft = v, save()))
    );
    new import_obsidian.Setting(containerEl).setName("Right edge").addToggle(
      (t) => t.setValue(s.enableRight).onChange((v) => (s.enableRight = v, save()))
    );
    new import_obsidian.Setting(containerEl).setName("On desktop").addToggle(
      (t) => t.setValue(s.enableDesktop).onChange(async (v) => {
        s.enableDesktop = v;
        await p.saveSettings();
        await p.syncHelper();
      })
    );
    new import_obsidian.Setting(containerEl).setName("On iPad / mobile").setDesc("Uses the trackpad or mouse pointer. Finger swipes are left to Obsidian.").addToggle((t) => t.setValue(s.enableMobile).onChange((v) => (s.enableMobile = v, save())));
    if (p.pushSupported) {
      new import_obsidian.Setting(containerEl).setName("Hardness").setDesc("Push: how hard you keep pushing once the cursor is against the edge (Windows only; runs a tiny hidden helper). Speed: how fast the cursor hits the edge.").addDropdown(
        (d) => d.addOption("push", "How hard I keep pushing").addOption("speed", "How fast I hit the edge").setValue(s.hardness).onChange(async (v) => {
          s.hardness = v;
          await p.saveSettings();
          await p.syncHelper();
          this.display();
        })
      );
    }
    if (usingPush) {
      new import_obsidian.Setting(containerEl).setName("Push").setHeading();
      new import_obsidian.Setting(containerEl).setName("Light limit").setDesc("Push pressure at or below this does nothing.").addSlider(
        (sl) => sl.setLimits(0, 1e3, 10).setValue(s.pushLight).setDynamicTooltip().onChange((v) => (s.pushLight = v, save()))
      );
      new import_obsidian.Setting(containerEl).setName("Open / close at").setDesc("Push pressure that opens a closed sidebar or closes an open one. In between, the sidebar follows your push.").addSlider(
        (sl) => sl.setLimits(50, 3e3, 25).setValue(s.pushOpen).setDynamicTooltip().onChange((v) => (s.pushOpen = v, save()))
      );
      new import_obsidian.Setting(containerEl).setName("Spring back (ms)").setDesc("How quickly pressure drains when you ease off. Lower = snappier slide back, but harder to build up.").addSlider(
        (sl) => sl.setLimits(40, 400, 10).setValue(s.springMs).setDynamicTooltip().onChange((v) => (s.springMs = v, save()))
      );
      new import_obsidian.Setting(containerEl).setName("Furthest peek (%)").setDesc("How far the sidebar slides out just before it snaps open.").addSlider(
        (sl) => sl.setLimits(20, 90, 5).setValue(s.pushReveal).setDynamicTooltip().onChange((v) => (s.pushReveal = v, save()))
      );
    }
    new import_obsidian.Setting(containerEl).setName(usingPush ? "Smack speed (iPad and fallback)" : "Smack speed").setHeading();
    new import_obsidian.Setting(containerEl).setName("Light limit (px/s)").setDesc("Smacks at or below this speed do nothing.").addSlider(
      (sl) => sl.setLimits(200, 6e3, 100).setValue(s.lightMax).setDynamicTooltip().onChange((v) => (s.lightMax = v, save()))
    );
    new import_obsidian.Setting(containerEl).setName("Hard threshold (px/s)").setDesc("At or above this, the sidebar opens or closes straight away. Anything between the two peeks.").addSlider(
      (sl) => sl.setLimits(1e3, 15e3, 250).setValue(s.hardMin).setDynamicTooltip().onChange((v) => (s.hardMin = v, save()))
    );
    new import_obsidian.Setting(containerEl).setName("Peek size (%)").addSlider(
      (sl) => sl.setLimits(15, 80, 5).setValue(s.peekPercent).setDynamicTooltip().onChange((v) => (s.peekPercent = v, save()))
    );
    new import_obsidian.Setting(containerEl).setName("Hold to open (ms)").setDesc("Leave the pointer on a peek this long and it opens. 0 = never.").addSlider(
      (sl) => sl.setLimits(0, 1500, 50).setValue(s.dwellMs).setDynamicTooltip().onChange((v) => (s.dwellMs = v, save()))
    );
    new import_obsidian.Setting(containerEl).setName("Follow-up window (ms)").setDesc("After a medium smack on an open sidebar, a second smack within this time closes it.").addSlider(
      (sl) => sl.setLimits(300, 2e3, 50).setValue(s.secondSmackMs).setDynamicTooltip().onChange((v) => (s.secondSmackMs = v, save()))
    );
    new import_obsidian.Setting(containerEl).setName("Other").setHeading();
    new import_obsidian.Setting(containerEl).setName("Edge tolerance (px)").setDesc("How close to the edge counts as touching it.").addSlider(
      (sl) => sl.setLimits(0, 12, 1).setValue(s.edgePx).setDynamicTooltip().onChange((v) => (s.edgePx = v, save()))
    );
    new import_obsidian.Setting(containerEl).setName("Show readings").setDesc("Pop up a notice with the reading every time you push or smack an edge.").addToggle((t) => t.setValue(s.debug).onChange((v) => (s.debug = v, save())));
    new import_obsidian.Setting(containerEl).setName("Reset to defaults").addButton(
      (b) => b.setButtonText("Reset").onClick(async () => {
        p.settings = { ...DEFAULTS, width: s.width };
        await p.saveSettings();
        await p.syncHelper();
        this.display();
      })
    );
  }
  hide() {
    this.plugin.calibration = null;
  }
};
