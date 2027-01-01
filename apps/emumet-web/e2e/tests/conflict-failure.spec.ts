import { type Page } from "@playwright/test";
import { expect, test } from "../support/audit.ts";
import {
  HYDRA_ACCEPT,
  LINK_POST,
  addRule,
  attemptStates,
  auditCount,
  clearRules,
  entriesOf,
  linkCount,
  newLinkClient,
  proxyLog,
  record,
  resetLog,
  startHydra,
  stopHydra,
  BFF,
} from "../support/stack.ts";
import {
  MOVED_CORE,
  T,
  chooseAndAllow,
  consentInNewTab,
  expectOutageBanner,
  finish,
  kratosLogin,
  linkOf,
  listLinks,
  newUser,
  openConsent,
  ownerToken,
  retryUntilSuccess,
  unlink,
} from "../support/world.ts";
import { permitReset } from "../support/permit-reset.ts";

async function tokenInOtherTab(page: Page): Promise<string> {
  const tab = await page.context().newPage();
  try {
    return await ownerToken(tab);
  } finally {
    await tab.close();
  }
}

// RE-02 (D105・D111、契約 E10): the conflict before the commit and the failure after it are told apart.
test.describe("競合と障害の区別 (実経路)", () => {
  test.afterEach(async () => {
    await clearRules();
  });

  test("(a) 確定前の競合 (collection_moved): 取り直し → 未選択 → 帯 → 選び直して client がトークンの対を得る。失敗した提出は何も書かない", async ({ page }) => {
    const user = await newUser(page);
    const token = await tokenInOtherTab(page);
    const first = await newLinkClient("first");
    const other = await newLinkClient("other");
    try {
      await openConsent(page, first);
      // Between the GET and the POST another service takes the collection (the screen showed nobody holding it).
      await consentInNewTab(page.context(), other, user.username);
      await chooseAndAllow(page, user.username);

      await expect(page.getByRole("alert")).toContainText(MOVED_CORE);
      await expect(page.locator('input[name="profile_id"]:checked')).toHaveCount(0);
      expect(linkCount(first.id), "the failed submission wrote nothing").toBe(0);
      expect(auditCount(first.id)).toBe(0);
      expect(attemptStates(first.id)).toEqual([]);

      // Choosing again (a new submission) moves the collection: the confirmation shows where it moves from.
      await chooseAndAllow(page, user.username);
      const tokens = await finish(page, first);
      expect(tokens.refresh).toBeTruthy();
      const links = await listLinks(token, user.profileNanoid);
      expect(links.collection?.link_id).toBe(linkOf(links, first)?.id);
      expect(linkOf(links, other)?.permissions.collection, "the previous holder lost the collection").toBe(false);
      expect(auditCount(first.id)).toBe(1);
      expect(auditCount(other.id)).toBe(1);
    } finally {
      first.close();
      other.close();
    }
  });

  test("(a') 確定前の競合 (selection_stale): 帯は出さず Profile 選択へ戻る (保持者の移動ではない比較の不一致)", async ({ page, browser }) => {
    const user = await newUser(page);
    const client = await newLinkClient();
    try {
      await openConsent(page, client);
      // The same client is connected from another browser (same user): what the screen showed (no link of this client) is stale.
      // Not another tab of this browser: observed in CI, a second authorization request of the same client in the same browser
      // makes the first one fail at Hydra's redirect (request_forbidden, the CSRF value does not match).
      const otherContext = await browser.newContext({ locale: "ja-JP" });
      try {
        const otherPage = await otherContext.newPage();
        permitReset(user.email);
        await kratosLogin(otherPage, user.email);
        await consentInNewTab(otherContext, client, user.username);
      } finally {
        await otherContext.close();
      }
      await chooseAndAllow(page, user.username);

      await expect(page.locator('[data-step="s2"]')).toBeVisible();
      await expect(page.locator("body")).not.toContainText(MOVED_CORE);
      expect(auditCount(client.id), "only the other tab's consent is written").toBe(1);
      // The list was fetched again: the same client's link is there now, so the continue button (skip) is offered.
      await expect(page.locator("#lc-continue")).toBeVisible();
      await page.locator("#lc-continue").click();
      await finish(page, client, "skip");
      expect(auditCount(client.id)).toBe(2);
      expect(linkCount(client.id)).toBe(1);
    } finally {
      client.close();
    }
  });

  test("(b) 409 の応答喪失 → 保持者が戻る → A の再送は元の 409 → 選び直した B は成功 → B の確定後に A を再送しても元の 409 (業務変更も accept もない)", async ({ page }) => {
    const user = await newUser(page);
    const token = await tokenInOtherTab(page);
    const first = await newLinkClient("first");
    const other = await newLinkClient("other");
    try {
      await openConsent(page, first);
      await consentInNewTab(page.context(), other, user.username);
      const otherLink = linkOf(await listLinks(token, user.profileNanoid), other);
      expect(otherLink).toBeDefined();

      const posts: string[] = [];
      page.on("request", (request) => {
        if (request.method() === "POST" && new URL(request.url()).pathname === LINK_POST) posts.push(request.postData() ?? "");
      });
      await resetLog();
      await addRule({ listener: "bff", method: "POST", path: LINK_POST, action: "drop-response", times: 1 });
      await chooseAndAllow(page, user.username);
      await expectOutageBanner(page);
      await expect(page.locator("body")).not.toContainText(MOVED_CORE);
      let log = entriesOf(await proxyLog(), "bff", "POST", LINK_POST);
      expect(log.map((entry) => [entry.status, entry.code, entry.outcome])).toEqual([[409, "collection_moved", "response-dropped"]]);
      const digestA = log[0]?.requestDigest ?? null;
      expect(digestA, "the body of submission A (what Emumet received)").toBeTruthy();

      // The holder goes away, then the same submission is sent again: the recorded 409 is returned, not judged again.
      await unlink(token, user.profileNanoid, otherLink!.id);
      await page.getByRole("button", { name: T.retry }).click();
      await expect(page.getByRole("alert")).toContainText(MOVED_CORE);
      log = entriesOf(await proxyLog(), "bff", "POST", LINK_POST);
      expect(log.map((entry) => [entry.status, entry.code])).toEqual([
        [409, "collection_moved"],
        [409, "collection_moved"],
      ]);
      expect(log.map((entry) => entry.requestDigest), "the retry sends the same submission (same id, same body)").toEqual([digestA, digestA]);
      expect(posts.length, "the retry is a second POST of the same submission").toBe(2);
      expect(linkCount(first.id)).toBe(0);

      // Choosing again is a new submission; nobody holds the collection now, so it succeeds.
      await chooseAndAllow(page, user.username);
      await finish(page, first);
      expect(auditCount(first.id)).toBe(1);
      log = entriesOf(await proxyLog(), "bff", "POST", LINK_POST);
      expect(log.map((entry) => [entry.status, entry.code])).toEqual([
        [409, "collection_moved"],
        [409, "collection_moved"],
        [200, null],
      ]);
      expect(log[2]?.requestDigest, "the re-chosen submission B is a different submission (new id)").not.toBe(digestA);

      // The original POST of submission A sent again after B committed: the recorded 409 (the original problem code, not
      // consent_committed), the same body as before, nothing written, no accept.
      await resetLog();
      const replay = await page.request.post(`${BFF}${LINK_POST}`, {
        headers: { Origin: BFF, "Content-Type": "application/x-www-form-urlencoded" },
        data: posts[0] ?? "",
      });
      expect(replay.status()).toBe(200);
      log = await proxyLog();
      expect(entriesOf(log, "bff", "POST", LINK_POST).map((entry) => [entry.status, entry.code, entry.requestDigest])).toEqual([[409, "collection_moved", digestA]]);
      expect(entriesOf(log, "hydra", "PUT", HYDRA_ACCEPT)).toEqual([]);
      expect(await replay.text()).toContain(T.committedTitle);
      expect(auditCount(first.id)).toBe(1);
      expect(attemptStates(first.id)).toEqual(["verified"]);
    } finally {
      first.close();
      other.close();
    }
  });

  test("(c) 確定後の障害: accept が Hydra に届かない・Hydra が止まっている間は再試行の帯 (410 にしない)。復旧後の再試行で成功し、監査は 1 回", async ({ page }) => {
    const user = await newUser(page);
    const token = await tokenInOtherTab(page);
    const client = await newLinkClient();
    try {
      await openConsent(page, client);
      await addRule({ listener: "hydra", method: "PUT", path: HYDRA_ACCEPT, action: "reset", times: 1 });
      await chooseAndAllow(page, user.username);
      await expectOutageBanner(page);

      // The business change is already committed; only the verifier is missing.
      expect(attemptStates(client.id)).toEqual(["committed"]);
      expect(linkCount(client.id)).toBe(1);
      expect(auditCount(client.id)).toBe(1);

      // Now Hydra really is stopped: Emumet answers a 5xx (not a 409 and not the 410 of an expired window), so the screen
      // is the retry band, not "start again from the service".
      stopHydra();
      try {
        await resetLog();
        await page.getByRole("button", { name: T.retry }).click();
        await expectOutageBanner(page);
        const stopped = await proxyLog();
        const answers = entriesOf(stopped, "bff", "POST", LINK_POST);
        expect(answers.length, "the retry reached Emumet").toBeGreaterThanOrEqual(1);
        for (const answer of answers) {
          expect(answer.status, `Emumet answers a 5xx while Hydra is stopped (code ${answer.code})`).toBeGreaterThanOrEqual(500);
          expect(answer.status).toBeLessThan(600);
        }
        const accepts = entriesOf(stopped, "hydra", "PUT", HYDRA_ACCEPT);
        expect(accepts.length, "Emumet tried the accept again with what it saved").toBeGreaterThanOrEqual(1);
        expect(accepts.map((entry) => entry.status), "and Hydra did not answer").toEqual(accepts.map(() => null));
        record("postCommitFailure:hydraStopped", { status: answers[answers.length - 1]?.status ?? null, code: answers[answers.length - 1]?.code ?? null });
      } finally {
        await startHydra();
      }
      await retryUntilSuccess(page);
      const query = await client.nextCallback();
      expect(query.get("code")).toBeTruthy();
      expect(attemptStates(client.id)).toEqual(["verified"]);
      expect(auditCount(client.id), "the retry does not repeat the business change").toBe(1);
      expect(linkCount(client.id)).toBe(1);
      const links = await listLinks(token, user.profileNanoid);
      expect(linkOf(links, client)?.status).toBe("active");
      record("postCommitFailure", { committedBeforeRetry: true, hydraStopped: "5xx retry band", afterRecovery: "success" });
    } finally {
      client.close();
    }
  });

  test("(d) 確定済みの challenge を別のタブで開き resume_token で成功する。確定の後に別のサービスがコレクションを移しても成功する (後続の移動)", async ({ page }) => {
    const user = await newUser(page);
    const token = await tokenInOtherTab(page);
    const client = await newLinkClient("first");
    const other = await newLinkClient("other");
    try {
      const challenge = await openConsent(page, client);
      await addRule({ listener: "hydra", method: "PUT", path: HYDRA_ACCEPT, action: "reset", times: 1 });
      await chooseAndAllow(page, user.username);
      await expectOutageBanner(page);
      expect(attemptStates(client.id)).toEqual(["committed"]);

      // A later move by another service is not a conflict of the committed consent.
      await consentInNewTab(page.context(), other, user.username);

      // Another tab that has no POST of its own: the GET reports the committed consent, retry resumes it.
      const resume = await page.context().newPage();
      await resume.goto(`${BFF}/oauth2/consent?consent_challenge=${encodeURIComponent(challenge)}`);
      await expect(resume.locator("h1.title")).toHaveText(T.committedTitle);
      await expect(resume.locator("#lc-form")).toHaveCount(0);
      await retryUntilSuccess(resume);
      const query = await client.nextCallback();
      expect(query.get("code")).toBeTruthy();

      const links = await listLinks(token, user.profileNanoid);
      expect(linkOf(links, client)?.status).toBe("active");
      expect(links.collection?.link_id, "the later move stays").toBe(linkOf(links, other)?.id);
      expect(auditCount(client.id)).toBe(1);
      expect(auditCount(other.id)).toBe(1);
      expect(attemptStates(client.id)).toEqual(["verified"]);
      record("resumeFromOtherTab", { getOfCommittedChallenge: "link_consent_committed screen", resumed: "success" });
    } finally {
      client.close();
      other.close();
    }
  });

  test("(d') 確定済みの skip (再同意) の challenge を別のタブで開き resume_token で成功する。確定時の mode (skip) と接続元への復帰が保たれ、確定と監査は増えない", async ({ page }) => {
    const user = await newUser(page);
    const token = await tokenInOtherTab(page);
    const client = await newLinkClient();
    try {
      // The first consent (new) makes the three required permissions complete, so the next one is a skip.
      await consentInNewTab(page.context(), client, user.username);
      const before = linkOf(await listLinks(token, user.profileNanoid), client);
      expect(before?.status).toBe("active");
      expect(auditCount(client.id)).toBe(1);

      const challenge = await openConsent(page, client);
      await addRule({ listener: "hydra", method: "PUT", path: HYDRA_ACCEPT, action: "reset", times: 1 });
      expect(await chooseAndAllow(page, user.username)).toBe("skip");
      await expectOutageBanner(page);
      expect(attemptStates(client.id)).toEqual(["verified", "committed"]);
      expect(auditCount(client.id), "the skip is committed once").toBe(2);

      // Another tab that has no POST of its own: the GET reports the committed consent, retry resumes it with the resume_token.
      const resume = await page.context().newPage();
      await resume.goto(`${BFF}/oauth2/consent?consent_challenge=${encodeURIComponent(challenge)}`);
      await expect(resume.locator("h1.title")).toHaveText(T.committedTitle);
      await expect(resume.locator("#lc-form")).toHaveCount(0);
      await expect(resume.locator('input[name="resume_token"]')).toHaveCount(1);
      await retryUntilSuccess(resume, "skip");
      const query = await client.nextCallback();
      expect(query.get("error"), `callback error (query: ${query})`).toBeNull();
      expect(query.get("code")).toBeTruthy();

      const after = linkOf(await listLinks(token, user.profileNanoid), client);
      expect(after?.id, "the same link").toBe(before?.id);
      expect(after?.permissions.receive_private, "the stored private setting is kept by the skip").toBe(before?.permissions.receive_private);
      expect(linkCount(client.id)).toBe(1);
      expect(auditCount(client.id), "the resume adds no audit").toBe(2);
      expect(attemptStates(client.id)).toEqual(["verified", "verified"]);
      record("resumeFromOtherTab:skip", { getOfCommittedChallenge: "link_consent_committed screen", resumed: "success (skip screen)", auditAfterResume: 2 });
    } finally {
      client.close();
    }
  });
});
