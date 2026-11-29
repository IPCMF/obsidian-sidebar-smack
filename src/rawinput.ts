// Windows-only: reads raw mouse movement so we can tell how hard you keep pushing
// after the cursor is pinned against a screen edge (Windows stops moving the
// cursor there, so normal pointer events go quiet — raw input doesn't).
//
// Runs a tiny hidden PowerShell process that registers for raw mouse input and
// prints "dx dy" lines (mouse counts, before pointer acceleration) roughly every 8 ms.
// It exits by itself when Obsidian closes its stdin.

const CSHARP = String.raw`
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

const SCRIPT = `$ErrorActionPreference = 'Stop'
try {
Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition @'
${CSHARP}
'@
[SidebarSmackRaw]::Run()
} catch { [Console]::Out.WriteLine("ERR " + $_.Exception.Message); exit 1 }
`;

type Spawned = {
	stdout: { on(ev: "data", cb: (chunk: Buffer | string) => void): void };
	stdin: { end(): void } | null;
	on(ev: "exit" | "error", cb: (arg: unknown) => void): void;
	kill(): void;
};

export class RawMouse {
	onDelta: (dx: number, dy: number) => void = () => {};
	onDead: (reason: string) => void = () => {};
	private proc: Spawned | null = null;
	private stopping = false;

	/** Resolves true once the helper is listening, false if it couldn't start. */
	start(): Promise<boolean> {
		this.stop();
		this.stopping = false;
		return new Promise((resolve) => {
			let settled = false;
			const settle = (ok: boolean, why = "") => {
				if (settled) return;
				settled = true;
				if (!ok) {
					console.warn("[sidebar-smack] raw input helper failed:", why);
					this.stop();
				}
				resolve(ok);
			};
			let proc: Spawned;
			try {
				// eslint-disable-next-line @typescript-eslint/no-var-requires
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
				let nl: number;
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
			window.setTimeout(() => settle(false, "timed out starting"), 20000);
		});
	}

	get running(): boolean {
		return this.proc !== null;
	}

	stop(): void {
		this.stopping = true;
		const p = this.proc;
		this.proc = null;
		if (!p) return;
		try {
			p.stdin?.end();
		} catch {
			/* already gone */
		}
		try {
			p.kill();
		} catch {
			/* already gone */
		}
	}
}
