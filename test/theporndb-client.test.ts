// The ThePornDB client (`src/theporndb/client.ts`) against the ThePornDB fake, which answers as
// ThePornDB was measured to (ADR-0008): 25 a page at most, no list past 10,000 results, and a 429
// with no Retry-After once a burst runs over. Asserted: what ThePornDB is sent, and what a caller is
// told (the answer, or how long to wait).

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createThePornDB, PACE_KEY, ThePornDBError, VIEWER_WAIT_KEY, type ThePornDB } from "../src/theporndb/client.ts";
import { FakeThePornDB, tpdbScene } from "../src/testing/fake-theporndb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;

/** A ThePornDB fake and an install's storage, on one simulated clock. */
function world() {
  const clock = { t: Date.UTC(2026, 11, 18, 10) };
  const now = () => clock.t;
  const fake = new FakeThePornDB(now);
  const host = new MemoryHost();
  /** One pool instance's client: each shares the install's storage, none its memory. */
  /** A wait moves the simulated clock, as time passes while the guest spins. */
  const instance = (apiKey = FakeThePornDB.TOKEN): ThePornDB => createThePornDB({ fetch: (r) => fake.fetch(r), kv: host.kv, apiKey, now, wait: (ms) => void (clock.t += ms) });
  return { clock, fake, host, instance };
}

/** The failure a call ends in, or null when it answered. */
async function refusal(call: Promise<unknown>): Promise<ThePornDBError | null> {
  try {
    await call;
    return null;
  } catch (caught) {
    if (caught instanceof ThePornDBError) return caught;
    throw caught;
  }
}

describe("a ThePornDB request", () => {
  it("carries the token as a Bearer, and a User-Agent naming the plugin", async () => {
    const { fake, instance } = world();
    assert.deepEqual(await instance().check(), { name: FakeThePornDB.USER });
    const [sent] = fake.received;
    assert.equal(sent!.url, "https://api.theporndb.net/auth/user");
    assert.equal(sent!.headers?.Authorization, `Bearer ${FakeThePornDB.TOKEN}`);
    assert.match(sent!.headers?.["User-Agent"] ?? "", /adult-scenes/);
  });

  it("with a token ThePornDB does not know, says the token was rejected", async () => {
    const { instance } = world();
    const failed = await refusal(instance("wrong").check());
    assert.equal(failed?.failure, "key_rejected");
    assert.equal(failed?.message, "ThePornDB rejected the API token");
  });

  it("when ThePornDB does not answer, says it was unreachable", async () => {
    const { fake, instance } = world();
    fake.down = "timeout";
    const failed = await refusal(instance().check());
    assert.equal(failed?.failure, "unreachable");
    assert.equal(failed?.message, "ThePornDB unreachable: timeout");
  });
});

describe("a list", () => {
  it("is walked one date at a time, 25 a page, to its last page", async () => {
    const { clock, fake, instance } = world();
    fake.scenes = Array.from({ length: 60 }, (_, n) => tpdbScene(n, "2026-12-01"));
    fake.scenes.push(tpdbScene(99, "2026-12-02"));
    const client = instance();
    const seen: string[] = [];
    for (let page = 1; ; page++) {
      const answer = await client.scenesOn("scenes", "2026-12-01", page);
      seen.push(...answer.items.map((s) => s.id));
      clock.t += MIN;
      if (!answer.more) break;
    }
    assert.equal(seen.length, 60);
    assert.ok(!seen.includes(tpdbScene(99, "").id), "only that date");
    assert.deepEqual(fake.received.map((r) => new URL(r.url).searchParams.get("per_page")), ["25", "25", "25"]);
    assert.ok(fake.received.every((r) => new URL(r.url).searchParams.get("date") === "2026-12-01"));
  });

  it("never asks past 10,000 results: the page after is empty and asked of nobody", async () => {
    const { fake, instance } = world();
    fake.scenes = Array.from({ length: 10_010 }, (_, n) => tpdbScene(n, "2026-12-01"));
    const client = instance();
    const last = await client.scenesOn("scenes", "2026-12-01", 400);
    assert.equal(last.items.length, 25);
    assert.equal(last.more, false, "the 400th page is the last ThePornDB serves");
    assert.equal(last.capped, true, "the date holds more than ThePornDB lists");
    const past = await client.scenesOn("scenes", "2026-12-01", 401);
    assert.deepEqual(past.items, []);
    assert.equal(fake.received.length, 1);
  });

  it("refuses a date that is not one day", async () => {
    const { fake, instance } = world();
    await assert.rejects(instance().scenesOn("scenes", "2026-12", 1));
    assert.equal(fake.received.length, 0);
  });

  it("of changes gives the ids changed since a time, 100 a page", async () => {
    const { clock, fake, instance } = world();
    fake.scenes = Array.from({ length: 130 }, (_, n) => tpdbScene(n, "2026-12-01", clock.t - n * 1000));
    const client = instance();
    const first = await client.changes("scenes", new Date(clock.t - 200_000).toISOString(), 1);
    assert.equal(first.ids.length, 100);
    assert.equal(first.more, true);
    clock.t += MIN;
    const second = await client.changes("scenes", new Date(clock.t - 200_000).toISOString(), 2);
    assert.equal(second.ids.length, 30);
    assert.equal(second.more, false);
    assert.equal(new Set([...first.ids, ...second.ids]).size, 130);
  });
});

describe("the pace", () => {
  it("over a simulated hour, sends no more than 20 requests in any minute, from every instance together", async () => {
    const { clock, fake, instance } = world();
    const pool = [instance(), instance(), instance(), instance()];
    let refusedForPace = 0;
    for (let tick = 0; clock.t < Date.UTC(2026, 11, 18, 11); tick++, clock.t += 250) {
      // Every instance asks as often as it can.
      const failed = await refusal(pool[tick % pool.length]!.check());
      if (failed) {
        assert.equal(failed.failure, "paced");
        assert.ok(failed.retryInMs > 0 && failed.retryInMs <= 3000, "says how long to wait");
        refusedForPace++;
      }
    }
    const times = fake.received.map((_, i) => fake.receivedAt[i]!);
    for (const at of times) assert.ok(times.filter((t) => t >= at && t < at + MIN).length <= 20);
    assert.ok(times.length >= 19 * 60, `kept up the pace: ${times.length} in the hour`);
    assert.ok(refusedForPace > 0);
    assert.equal(fake.tooMany, 0, "ThePornDB never refused one");
  });

  it("lets an Owner's request go at once, the pool's turns after it waiting longer, never past the burst", async () => {
    const { clock, fake, instance } = world();
    const [background, owner] = [instance(), instance()];
    let ownerAnswered = 0;
    for (let tick = 0; clock.t < Date.UTC(2026, 11, 18, 10, 10); tick++, clock.t += 250) {
      await refusal(background.check());
      // The Owner types a word every two seconds.
      if (tick % 8 === 0 && !(await refusal(owner.getNow("/auth/user")))) ownerAnswered++;
    }
    const times = fake.receivedAt;
    for (const at of times) assert.ok(times.filter((t) => t >= at && t < at + MIN).length <= 25, "within ThePornDB's burst");
    assert.ok(ownerAnswered >= 20, `the Owner's words were answered (${ownerAnswered})`);
    assert.equal(fake.tooMany, 0);

    fake.refuseAll = true;
    clock.t += HOUR;
    await refusal(background.check());
    assert.equal((await refusal(owner.getNow("/auth/user")))?.failure, "cooling_down", "a cooldown holds the Owner's request too");
  });

  it("lets a Viewer's request go ahead of Background work's next one, no more than two turns ahead, within ThePornDB's limit", async () => {
    const { clock, fake, instance } = world();
    const [background, viewer] = [instance(), instance()];
    const viewing = { aheadMs: 2 * 3_000, timeoutMs: 4_000 };
    let viewerAnswered = 0;
    let viewerPaced = 0;
    for (let tick = 0; clock.t < Date.UTC(2026, 11, 18, 10, 10); tick++, clock.t += 250) {
      await refusal(background.check());
      // Viewers search every second, more than the pace allows.
      if (tick % 4 === 0) {
        const failed = await refusal(viewer.getNow("/auth/user", {}, viewing));
        if (!failed) viewerAnswered++;
        else if (failed.failure === "paced") viewerPaced++;
      }
    }
    const times = fake.receivedAt;
    for (const at of times) assert.ok(times.filter((t) => t >= at && t < at + MIN).length <= 23, "never past 23 a minute");
    assert.ok(viewerAnswered >= 100, `Viewers went ahead of Background work (${viewerAnswered})`);
    assert.ok(viewerPaced > 0, "and were told to wait once two turns ahead");
    assert.equal(fake.tooMany, 0);
    assert.equal(fake.received.find((r) => r.timeoutMs !== undefined)?.timeoutMs, 4_000, "sent with the Viewer's budget");
  });

  it("has a Viewer's request wait for its turn within its deadline, never send early, and give up past it", async () => {
    const { clock, fake, instance } = world();
    const [background, viewer] = [instance(), instance()];
    // Background work and earlier Viewers have taken the turns 9 s ahead.
    for (let i = 0; i < 3; i++) await background.getNow("/auth/user", {}, { aheadMs: 2 * 3_000 });
    const start = clock.t;
    assert.ok(await viewer.getNow("/auth/user", {}, { aheadMs: 2 * 3_000, deadline: start + 4_000 }));
    assert.equal(clock.t - start, 3_000, "waited one turn, then went");
    assert.equal(fake.received.at(-1)?.timeoutMs, 1_000, "with the time left before the deadline");
    const late = await refusal(viewer.getNow("/auth/user", {}, { aheadMs: 2 * 3_000, deadline: clock.t + 2_000 }));
    assert.equal(late?.failure, "paced", "a turn later than the deadline allows is not waited for");
    assert.equal(fake.received.length, 4);
    const times = fake.receivedAt;
    for (const at of times) assert.ok(times.filter((t) => t >= at && t < at + MIN).length <= 23);
  });

  it("lets one Viewer's request at a time wait on the pace: another answers at once", async () => {
    const { clock, fake, host, instance } = world();
    const [background, viewer] = [instance(), instance()];
    for (let i = 0; i < 3; i++) await background.getNow("/auth/user", {}, { aheadMs: 2 * 3_000 });
    // Another instance's Viewer request is waiting for its turn.
    await host.kv.put(VIEWER_WAIT_KEY, JSON.stringify({ by: "elsewhere", until: clock.t + 1_000 }));
    const start = clock.t;
    const failed = await refusal(viewer.getNow("/auth/user", {}, { aheadMs: 2 * 3_000, deadline: start + 8_000 }));
    assert.equal(failed?.failure, "paced");
    assert.equal(clock.t, start, "no wait");
    assert.equal(fake.received.length, 3);
    // Once it has gone, this one may wait.
    clock.t += 1_001;
    const before = clock.t;
    assert.ok(await viewer.getNow("/auth/user", {}, { aheadMs: 2 * 3_000, deadline: clock.t + 8_000 }));
    assert.ok(clock.t > before, "it waited for its turn");
    assert.equal(await host.kv.get(VIEWER_WAIT_KEY), null, "its mark is taken away after the wait");
  });

  it("sends no two requests on one turn when two instances take it at once", async () => {
    const { fake, host, instance } = world();
    const [a, b] = [instance(), instance()];
    // b read the pace before a wrote it, and writes it after: both took the same turn.
    const kv = host.kv as { get: (key: string) => Promise<string | null>; put: (key: string, value: string) => Promise<void> };
    const [get, put] = [kv.get.bind(kv), kv.put.bind(kv)];
    let raced = false;
    kv.put = async (key, value) => {
      if (key !== PACE_KEY || raced) return put(key, value);
      raced = true;
      const before = await get(PACE_KEY);
      await put(key, value);
      let stale = true;
      kv.get = async (k) => (k === PACE_KEY && stale ? ((stale = false), before) : get(k));
      await refusal(b.get("/auth/user"));
      kv.get = get;
    };
    const failed = await refusal(a.get("/auth/user"));
    assert.equal(failed?.failure, "paced", "the later writer takes the turn; the other is told to wait");
    assert.equal(fake.received.length, 1);
  });

  it("after a 429, every instance waits out a cooldown from 60 s, doubling to an hour, and a success ends it", async () => {
    const { clock, fake, instance } = world();
    const [a, b] = [instance(), instance()];
    fake.refuseAll = true; // Cloudflare's 429, as after a burst: no Retry-After
    const first = await refusal(a.check());
    assert.equal(first?.failure, "cooling_down");
    assert.equal(first?.retryInMs, MIN);

    clock.t += 30_000;
    const meanwhile = await refusal(b.check());
    assert.equal(meanwhile?.failure, "cooling_down", "another instance honours it");
    assert.equal(meanwhile?.retryInMs, 30_000);
    assert.equal(fake.received.length, 1, "and sends nothing");

    const waits: number[] = [];
    for (let i = 0; i < 8; i++) {
      clock.t += (await refusal(b.check()))!.retryInMs;
      waits.push((await refusal(b.check()))!.retryInMs);
    }
    assert.deepEqual(waits, [2, 4, 8, 16, 32, 60, 60, 60].map((m) => m * MIN));

    fake.refuseAll = false;
    clock.t += HOUR;
    assert.deepEqual(await a.check(), { name: FakeThePornDB.USER });
    clock.t += MIN;
    fake.refuseAll = true;
    assert.equal((await refusal(b.check()))?.retryInMs, MIN, "the next 429 starts again from 60 s");
  });

  it("the fake refuses a burst as Cloudflare did: past 25 requests a minute", async () => {
    const { clock, fake } = world();
    const ask = () => fake.fetch({ url: "https://api.theporndb.net/auth/user", headers: { Authorization: `Bearer ${FakeThePornDB.TOKEN}` } });
    const codes: number[] = [];
    for (let i = 0; i < 30; i++, clock.t += 500) codes.push((await ask()).status);
    assert.deepEqual(codes.slice(0, 25), Array(25).fill(200));
    assert.ok(codes.slice(25).every((c) => c === 429));
  });

  it("the fake refuses more than 25 a page, as ThePornDB does", async () => {
    const { fake } = world();
    const answer = await fake.fetch({ url: "https://api.theporndb.net/scenes?per_page=26", headers: { Authorization: `Bearer ${FakeThePornDB.TOKEN}` } });
    assert.equal(answer.status, 422);
  });
});
