// FB-0: one authentication mail through Emumet's internal listener, run inside the shared network namespace:
//   docker exec -e PERMIT_SECRET -e COURIER_SECRET <netns> bun e2e/fb0.ts <recipient>
// It takes a `login` permit and hands a made-up six digit code to the courier endpoint as Kratos would. run.sh then
// follows the outbox row of that permit. Prints {"permitId": …}.
export {};

const LISTENER = "http://127.0.0.1:8082";
const recipient = process.argv[2];
const { PERMIT_SECRET, COURIER_SECRET } = process.env;
if (recipient === undefined || !PERMIT_SECRET || !COURIER_SECRET) throw new Error("usage: PERMIT_SECRET=… COURIER_SECRET=… bun e2e/fb0.ts <recipient>");

const post = (path: string, secret: string, body: unknown): Promise<Response> =>
  fetch(`${LISTENER}${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });

const permit = await post("/auth-mail/permits", PERMIT_SECRET, { purpose: "login", recipient });
const answer = (await permit.json()) as { allowed?: boolean; permit_id?: string };
if (permit.status !== 200 || answer.allowed !== true || !answer.permit_id) throw new Error(`no permit: ${permit.status}`);

const code = String(Math.floor(Math.random() * 1_000_000)).padStart(6, "0");
const courier = await post("/courier/messages", COURIER_SECRET, { template_type: "login_code_valid", recipient, code, request_url: null, permit_id: answer.permit_id });
if (courier.status !== 204) throw new Error(`courier refused: ${courier.status}`);
console.log(JSON.stringify({ permitId: answer.permit_id }));
