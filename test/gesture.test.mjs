// Bundles src/gesture.ts on the fly and checks the speed maths.
import esbuild from "esbuild";
import assert from "node:assert/strict";

const { outputFiles } = await esbuild.build({
	entryPoints: ["src/gesture.ts"], bundle: true, format: "esm", write: false, platform: "neutral",
});
const { VelocityTracker, classify } = await import(
	"data:text/javascript;base64," + Buffer.from(outputFiles[0].text).toString("base64")
);

// Simulate a pointer travelling at `speed` px/s from x0 toward an edge, sampled at `hz`.
function fling(side, speed, { x0 = 600, hz = 120, width = 1200 } = {}) {
	const t = new VelocityTracker();
	const step = 1000 / hz;
	let x = side === "left" ? x0 : width - x0, time = 1000;
	const dir = side === "left" ? -1 : 1;
	const edge = side === "left" ? 0 : width - 1;
	while (true) {
		x += dir * speed * (step / 1000);
		time += step;
		const hit = side === "left" ? x <= 0 : x >= edge;
		t.push(hit ? edge : x, time); // the OS clamps the pointer at the edge
		if (hit) break;
	}
	return t.speedToward(side);
}

const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} not within ${tol} of ${b}`);

// Steady movement measures roughly right (clamping at the edge loses a little)
near(fling("left", 2000), 2000, 250);
near(fling("right", 2000), 2000, 250);
near(fling("left", 6000, { hz: 60 }), 6000, 1500);

// Movement away from the edge is 0
{
	const t = new VelocityTracker();
	t.push(10, 0); t.push(50, 16); t.push(90, 32);
	assert.equal(t.speedToward("left"), 0);
	assert.ok(t.speedToward("right") > 0);
}

// One giant jump (fast flick, low event rate) still registers
{
	const t = new VelocityTracker();
	t.push(800, 0); t.push(0, 40);
	near(t.speedToward("left"), 20000, 1);
}

// A stale sample from ages ago doesn't count as a flick
{
	const t = new VelocityTracker();
	t.push(800, 0); t.push(0, 1000);
	assert.equal(t.speedToward("left"), 0);
}

// Slow drift then a late burst — the burst is what counts
{
	const t = new VelocityTracker();
	let x = 600, time = 0;
	for (let i = 0; i < 30; i++) t.push((x -= 2), (time += 8)); // 250 px/s
	for (let i = 0; i < 6; i++) t.push((x -= 40), (time += 8)); // 5000 px/s
	assert.ok(t.speedToward("left") > 4000, String(t.speedToward("left")));
}

// Classification
assert.equal(classify(800, 1200, 3500), "light");
assert.equal(classify(1200, 1200, 3500), "light");
assert.equal(classify(2000, 1200, 3500), "medium");
assert.equal(classify(3500, 1200, 3500), "hard");
assert.equal(classify(2000, 3000, 1500), "light"); // misordered thresholds degrade sensibly
assert.equal(classify(3100, 3000, 1500), "hard");

console.log("gesture tests passed");

// PushMeter: steady pushing climbs to a plateau, stopping drains it
{
	const { PushMeter } = await import(
		"data:text/javascript;base64," + Buffer.from(outputFiles[0].text).toString("base64")
	);
	const m = new PushMeter(120);
	let t = 1;
	for (let i = 0; i < 200; i++) m.add(8, (t += 8)); // 1000 counts/s for 1.6 s
	near(m.at(t), (1000 * 0.12) / Math.LN2, 15); // plateau ≈ rate × half-life / ln 2
	assert.ok(m.at(t + 120) < m.peak * 0.55); // halves after one half-life
	assert.equal(m.at(t + 3000), 0); // fully drained
	const quick = new PushMeter(120);
	quick.add(400, 10); // one big shove
	assert.equal(quick.peak, 400);
}
console.log("push meter tests passed");
