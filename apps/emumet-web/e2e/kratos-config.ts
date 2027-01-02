// Kratos' config of the real E2E, written to stdout by e2e/run.sh for one run: Emumet's e2e/post-relay/kratos.web.yml
// (which has the settings hook) plus the registration hooks of Emumet's product config ory/kratos/kratos.yml. Without the
// hooks Emumet cannot prove enforcement, and registration stays closed (docs/registration-enforcement.md).
const core = process.env.EMUMET_CORE_DIR;
const secret = process.env.E2E_REGISTRATION_HOOK_SECRET;
if (!core || !secret) throw new Error("EMUMET_CORE_DIR and E2E_REGISTRATION_HOOK_SECRET are required");

type Hook = { hook: string; config?: { url: string; body: string; auth: { config: { value: string } } } };
type After = Record<string, { hooks: Hook[] }>;

const config = await Bun.file(`${core}/e2e/post-relay/kratos.web.yml`).json();
const product = await Bun.file(`${core}/ory/kratos/kratos.yml`).json();
const after = structuredClone(product.selfservice.flows.registration.after) as After;

// A change of the product's registration hooks must be looked at, not silently copied.
const shape = Object.entries(after).map(([method, value]) => `${method}:${value.hooks.map((hook) => hook.hook).join("+")}`).sort().join(" ");
if (shape !== "code:web_hook+session passkey:web_hook") throw new Error(`unexpected registration hooks of the product config: ${shape}`);

for (const { hooks } of Object.values(after)) {
  for (const hook of hooks) {
    if (hook.config === undefined) continue;
    hook.config.auth.config.value = `Bearer ${secret}`;
    hook.config.body = hook.config.body.replace("file:///etc/config/kratos/", "file:///etc/e2e/");
  }
}
config.selfservice.flows.registration.after = after;
console.log(JSON.stringify(config, null, 2));

export {};
