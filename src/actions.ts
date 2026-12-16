// What an Ether action (`POST /ether/action/<name>`) is called with and answers. The console calls
// one with `{"params": {…}}`; a page's `ether.settingsForm` widget posts its typed values as
// `{"params": {"values": {…}}}` (`SettingsFormWidget`, `web/src/viewspec/widgets.tsx`;
// `handleAction`, `internal/plugins/http.go`). The answer is a `toast` the console shows, and
// `refresh` to reload the page. `plural` words the counts in a toast or a message to the owner.

/** The note an action's answer has the console show. */
export interface Toast {
  text: string;
  kind: "success" | "error" | "info";
}

/** An action's answer: a toast the console shows, and a refresh of the page. */
export interface ActionResult {
  toast: Toast;
  refresh?: boolean;
}

/** "1 word", "2,000 words": a count, with thousands separated, and the noun that fits it. */
export const plural = (count: number, one: string, many: string): string =>
  `${String(Math.trunc(count)).replace(/\B(?=(\d{3})+(?!\d))/g, ",")} ${count === 1 ? one : many}`;

/** The typed values of an action call: `{params: {values: {…}}}` from a page's form, or `{params: {…}}`. */
export function actionValues(body: unknown): Record<string, unknown> {
  const params = (body as { params?: unknown } | null)?.params;
  const p = params && typeof params === "object" ? (params as Record<string, unknown>) : {};
  const values = p.values && typeof p.values === "object" ? (p.values as Record<string, unknown>) : {};
  return { ...p, ...values };
}
