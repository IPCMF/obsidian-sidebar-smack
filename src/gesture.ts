// Pure gesture maths — no Obsidian imports, so it can be unit-tested in Node.

export type Side = "left" | "right";
export type Strength = "light" | "medium" | "hard";

interface Sample {
	x: number;
	t: number;
}

/**
 * Keeps a short history of pointer x positions and measures how fast the
 * pointer was travelling toward a screen edge at the moment it hit it.
 */
export class VelocityTracker {
	private samples: Sample[] = [];

	constructor(private historyMs = 200, private maxSamples = 64) {}

	push(x: number, t: number): void {
		const last = this.samples[this.samples.length - 1];
		if (last && t < last.t) this.samples = []; // clock went backwards — new stream
		this.samples.push({ x, t });
		const cutoff = t - this.historyMs;
		while (this.samples.length > this.maxSamples || (this.samples.length > 2 && this.samples[0].t < cutoff)) {
			this.samples.shift();
		}
	}

	clear(): void {
		this.samples = [];
	}

	get last(): Sample | undefined {
		return this.samples[this.samples.length - 1];
	}

	/**
	 * Speed toward `side`, in CSS px per second, over roughly the last
	 * `windowMs` before the newest sample. Movement away from the edge counts
	 * as 0. If the pointer jumped to the edge in one big event (a very fast
	 * flick), the previous sample is used even if it is older than the window,
	 * up to `maxGapMs`.
	 */
	speedToward(side: Side, windowMs = 40, maxGapMs = 150): number {
		const n = this.samples.length;
		if (n < 2) return 0;
		const end = this.samples[n - 1];
		let start: Sample | undefined;
		for (let i = n - 2; i >= 0; i--) {
			const s = this.samples[i];
			if (end.t - s.t > maxGapMs) break;
			start = s;
			if (end.t - s.t >= windowMs) break;
		}
		if (!start) return 0;
		const dt = Math.max(end.t - start.t, 4); // guard against tiny/zero dt
		const dx = side === "left" ? start.x - end.x : end.x - start.x;
		return dx > 0 ? (dx / dt) * 1000 : 0;
	}
}

export function classify(speed: number, lightMax: number, hardMin: number): Strength {
	const hard = Math.max(hardMin, lightMax);
	if (speed >= hard) return "hard";
	if (speed > lightMax) return "medium";
	return "light";
}

/**
 * "How hard are you pushing": raw mouse movement into a pinned edge adds
 * pressure, which drains away with the given half-life when you stop. Keep
 * pushing and it climbs; ease off and it falls — which is what makes the
 * peek follow your push and slide back by itself.
 */
export class PushMeter {
	value = 0;
	peak = 0;
	private t = 0;

	constructor(public halfLifeMs = 120) {}

	at(now: number): number {
		if (this.t) {
			const dt = now - this.t;
			if (dt > 0) this.value *= Math.pow(0.5, dt / this.halfLifeMs);
		}
		this.t = now;
		if (this.value < 0.5) this.value = 0;
		return this.value;
	}

	add(amount: number, now: number): void {
		this.at(now);
		this.value += amount;
		if (this.value > this.peak) this.peak = this.value;
	}

	reset(): void {
		this.value = 0;
		this.peak = 0;
		this.t = 0;
	}
}
