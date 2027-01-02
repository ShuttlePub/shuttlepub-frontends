// ============================================================
// Mock モードのログインの scenario (型と読み取り)。ui-catalog の visual の型検査からも読むので、何も import しない
// (BFF の他の module を import すると、visual の厳しい tsconfig の対象が `packages/auth-bun` まで広がる)。
// ============================================================

export type AuthScenario = {
  /** `totp` は認証アプリとリカバリーコード、`recovery` はリカバリーコードだけ、`unavailable` は使える手段がない。 */
  readonly secondStep: "none" | "totp" | "recovery" | "unavailable";
  readonly send: "sent" | "wait" | "limited";
  readonly submit: "ok" | "invalid" | "retry";
  readonly recoveryLeft: number;
  /** 登録済みのアドレスでの新規登録 (画面と送信は同じで、提出だけが誤りになる)。 */
  readonly registered: boolean;
  /** `send: "limited"` の再送できる時刻。null なら 30 分後。 */
  readonly retryAt: string | null;
};

export const DEFAULT_AUTH_SCENARIO: AuthScenario = { secondStep: "none", send: "sent", submit: "ok", recoveryLeft: 9, retryAt: null, registered: false };

export function parseAuthScenario(value: unknown): AuthScenario | null {
  if (typeof value !== "object" || value === null) return null;
  const merged = { ...DEFAULT_AUTH_SCENARIO, ...(value as Record<string, unknown>) };
  const valid =
    ["none", "totp", "recovery", "unavailable"].includes(merged.secondStep as string) &&
    ["sent", "wait", "limited"].includes(merged.send as string) &&
    ["ok", "invalid", "retry"].includes(merged.submit as string) &&
    Number.isInteger(merged.recoveryLeft) &&
    typeof merged.registered === "boolean" &&
    (merged.retryAt === null || typeof merged.retryAt === "string");
  return valid ? (merged as AuthScenario) : null;
}
