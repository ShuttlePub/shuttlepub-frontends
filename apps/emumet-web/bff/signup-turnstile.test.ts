import { expect, test } from "bun:test";
import { join } from "node:path";

// When the SPA takes the Turnstile token (D147): not with the send of the code, but right before the registration submit.
// Runs the built client update (`spago build`) and Client/Turnstile.js against a fake widget and a fake BFF.

// The compiled PureScript has no types.
const load = async (module: string): Promise<any> => import(join(import.meta.dir, "..", "output", module, "index.js"));

test("Turnstile の token は送信では取らず、提出の直前に取って bot_token に渡す", async () => {
  const [signup, types, route, maybe, aff] = await Promise.all(
    ["Client.Signup", "App.Signup.Types", "App.Route", "Data.Maybe", "Effect.Aff"].map(load),
  );
  const events: string[] = [];
  const saved = { XMLHttpRequest: (globalThis as any).XMLHttpRequest, window: (globalThis as any).window, document: (globalThis as any).document };
  // The client's requests go through Affjax, which uses XMLHttpRequest.
  (globalThis as any).XMLHttpRequest = class {
    url = "";
    status = 200;
    statusText = "OK";
    response = "";
    onload = (): void => {};
    open(_method: string, url: string): void {
      this.url = url;
    }
    setRequestHeader(): void {}
    getAllResponseHeaders(): string {
      return "";
    }
    send(content: string): void {
      const verify = this.url === "/auth/registration/code/verify";
      events.push(verify ? `POST ${this.url} bot_token=${JSON.parse(content).bot_token}` : `POST ${this.url}`);
      this.response = JSON.stringify(verify ? { next: "oauth", then: "done" } : { state: "sent", site_key: "site-key" });
      queueMicrotask(() => this.onload());
    }
  };
  (globalThis as any).window = {
    location: { host: "emumet.example" },
    turnstile: {
      render: (_container: unknown, options: { sitekey: string; callback: (token: string) => void }) => {
        events.push(`turnstile ${options.sitekey}`);
        queueMicrotask(() => options.callback("token-1"));
        return "widget";
      },
      remove: () => {},
    },
  };
  (globalThis as any).document = { createElement: () => ({ style: {}, remove: () => {} }), body: { appendChild: () => {} } };

  const run = (effect: unknown): Promise<any> => new Promise((resolve) => aff.runAff_((result: { value0: unknown }) => () => resolve(result.value0))(effect)());
  // The update returns Tuple(model, effects); an effect answers Maybe(SignUp message).
  const update = (model: unknown, message: unknown) => signup.updateSignup(model)(message) as { value0: any; value1: unknown[] };
  const answer = async (effect: unknown) => (await run(effect)).value0.value0;
  try {
    const entry = {
      route: new maybe.Just(route.Signup.value),
      signupForm: { ...types.emptySignupForm, email: "turtton@mail.example" },
      savePending: false,
      errorMessage: maybe.Nothing.value,
    };
    const sending = update(entry, types.SubmitSignupEmail.create(types.ThenDone.value));
    const sent = update(sending.value0, await answer(sending.value1[0]));
    expect(events).toEqual(["POST /auth/registration/code"]);

    const typed = update(sent.value0, types.SetSignupCode.create("123456"));
    const verifying = update(typed.value0, types.SubmitSignupCode.value);
    await run(verifying.value1[0]);
    expect(events).toEqual(["POST /auth/registration/code", "turnstile site-key", "POST /auth/registration/code/verify bot_token=token-1"]);
  } finally {
    Object.assign(globalThis, saved);
  }
});
