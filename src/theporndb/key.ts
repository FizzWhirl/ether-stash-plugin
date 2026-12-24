// The ThePornDB API token: a secret settings field that ThePornDB's card on Ether's Integrations
// page holds (as StashDB's card holds its key; `catalogue/integration.ts` explains the card), and
// its check, for the card's Test connection and the Test button.
//
// The card's Test connection shows only `ok` (Ether drops a provider's message, which could carry
// credentials); the Test button says the sentence.
//
// Every request with the token tells set-up step 1 ThePornDB's answer (`noteKeyAnswer`): a 401 is
// the token rejected, any success it accepted, so the checklist and Needs attention follow what
// Background work hears as well as what Test asks.

import { duration } from "../catalogue/build-timing.ts";
import { THEPORNDB_KEY_PLACE } from "../catalogue/integration.ts";
import type { Host } from "../host.ts";
import { noteKeyAnswer } from "../status/setup.ts";
import { createThePornDB, MOST_BORROWED_MS, ThePornDBError, type ThePornDB } from "./client.ts";
import { thePornDBWaiting } from "./refusals.ts";

/** The secret's name is the settings field's key (Ether derives it), and is declared. */
export const THEPORNDB_KEY_SECRET = "theporndbApiKey";
export const THEPORNDB_INTEGRATION_KEY = "theporndb";
/** ThePornDB's card's on/off switch; Ether forces it off while no token is saved. */
export const THEPORNDB_ENABLED_SETTING = `integration.${THEPORNDB_INTEGRATION_KEY}.enabled`;

/** Whether ThePornDB's card is on. Ether always sends the setting; a host without it (a test's) is on. */
export async function thePornDBOn(host: Host): Promise<boolean> {
  try {
    return (await host.settings?.get())?.[THEPORNDB_ENABLED_SETTING] !== false;
  } catch {
    return true;
  }
}
/** The card's Test connection (`ContentIntegration.testRoute`: one segment after `setup/`). */
export const THEPORNDB_TEST_ROUTE = `/ether/v1/setup/${THEPORNDB_INTEGRATION_KEY}`;

/** The saved token, or null. */
export async function readThePornDBKey(host: Host): Promise<string | null> {
  try {
    const value = await host.secret?.get(THEPORNDB_KEY_SECRET);
    return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
  } catch {
    return null;
  }
}

/** A client with the saved token, paced with the rest of the pool through the install's storage. */
export function thePornDBFor(host: Host, apiKey: string): ThePornDB {
  const fetch = async (request: Parameters<Host["http"]["fetch"]>[0]) => {
    const response = await host.http.fetch(request);
    if (response.status === 401) await noteKeyAnswer(host, false, Date.now(), "theporndb");
    else if (response.status >= 200 && response.status < 300) await noteKeyAnswer(host, true, Date.now(), "theporndb");
    return response;
  };
  return createThePornDB({ fetch, kv: host.kv, apiKey });
}

/** Where the Owner saves and checks the token (`catalogue/integration.ts`, beside StashDB's). */
export { THEPORNDB_KEY_PLACE };

export type ThePornDBKeyAnswer = "accepted" | "rejected" | "not checked";

/**
 * ThePornDB asked whether it accepts the saved token (`/auth/user`); null when none is saved. The Owner
 * waits on it, so it goes ahead of the add-on's own requests: `busy` only when they are far ahead already.
 */
export async function checkThePornDBKey(host: Host): Promise<{ answer: ThePornDBKeyAnswer; why: string; busy?: true } | null> {
  const key = await readThePornDBKey(host);
  if (!key) return null;
  try {
    await thePornDBFor(host, key).check(MOST_BORROWED_MS);
    return { answer: "accepted", why: "" };
  } catch (caught) {
    if (caught instanceof ThePornDBError && caught.failure === "key_rejected") return { answer: "rejected", why: "" };
    const waiting = thePornDBWaiting(caught);
    if (waiting) {
      const refusing = caught instanceof ThePornDBError && caught.failure === "cooling_down";
      const what = refusing ? "ThePornDB refused too many requests" : "ThePornDB is busy with the add-on's other requests";
      return { answer: "not checked", ...(refusing ? {} : { busy: true as const }), why: `${what}. The token was not checked; press Test again in ${duration(Math.max(1000, waiting.retryInMs))}.` };
    }
    const message = (caught instanceof Error ? caught.message : String(caught)).replace(/\.+$/, "");
    return { answer: "not checked", why: `${message}. The token was not checked; press Test again in a few minutes.` };
  }
}

/** ThePornDB's card's Test connection. */
export async function thePornDBCardTest(host: Host): Promise<{ ok: boolean; message: string }> {
  const checked = await checkThePornDBKey(host);
  if (!checked) return { ok: false, message: "No ThePornDB API token is saved." };
  if (checked.answer === "accepted") return { ok: true, message: "ThePornDB accepted the API token." };
  if (checked.answer === "rejected") return { ok: false, message: "ThePornDB rejected the API token." };
  return { ok: false, message: checked.why };
}

/** The Test button's sentence on the token (none while only its pace is taken); null when none is saved. */
export async function thePornDBTestNote(host: Host): Promise<{ ok: boolean; text: string | null } | null> {
  const checked = await checkThePornDBKey(host);
  if (!checked) return null;
  if (checked.answer === "accepted") return { ok: true, text: "ThePornDB accepted the API token." };
  if (checked.answer === "rejected") return { ok: false, text: `ThePornDB rejected the API token; check it on ${THEPORNDB_KEY_PLACE}.` };
  // Its pace taken by the add-on's own work is no fault, and nothing for the Owner to act on.
  return checked.busy ? { ok: true, text: null } : { ok: false, text: checked.why };
}
