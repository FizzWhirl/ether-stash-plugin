// The ThePornDB client (`src/theporndb/client.ts`) against the ThePornDB fake, which answers as
// ThePornDB was measured to (ADR-0008): 25 a page at most, no list past 10,000 results, and a 429
// with no Retry-After once a burst runs over. Asserted: what ThePornDB is sent, and what a caller is
// told (the answer, or how long to wait).

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createThePornDB, ThePornDBError, type ThePornDB } from "../src/theporndb/client.ts";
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
  const instance = (apiKey = FakeThePornDB.TOKEN): ThePornDB => createThePornDB({ fetch: (r) => fake.fetch(r), kv: host.kv, apiKey, now });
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
  it("carries the token as a Bearer, and a User-Agent naming the add-on", async () => {
    const { fake, instance } = world();
    assert.deepEqual(await instance().check(), { name: FakeThePornDB.USER });
    const [sent] = fake.received;
    assert.equal(sent!.url, "https://api.theporndb.net/auth/user");
    assert.equal(sent!.headers?.Authorization, `Bearer ${FakeThePornDB.TOKEN}`);
    assert.match(sent!.headers?.["User-Agent"] ?? "", /stash-apps/);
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
