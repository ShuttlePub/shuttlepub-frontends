// Inside the TOTP runner: the same URLs as on the host, forwarded from the runner's loopback into the stack, then the command
// after `--` runs. Kratos' public API (14433) is deliberately not forwarded; it listens on the namespace's loopback only.
import { connect, createServer } from "node:net";

const netns = process.env.NETNS_IP;
if (!netns) throw new Error("NETNS_IP is required");
const forwards: [port: number, host: string, target: number][] = [
  ...[3000, 14434, 14444, 14445, 18080, 18090].map((port): [number, string, number] => [port, netns, port]),
  [18025, "mailpit", 8025],
];

for (const [port, host, target] of forwards) {
  const server = createServer((client) => {
    const upstream = connect(target, host);
    client.on("error", () => upstream.destroy());
    upstream.on("error", () => client.destroy());
    client.pipe(upstream);
    upstream.pipe(client);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", resolve);
    });
  } catch (error) {
    // Without the exit the listeners already opened would keep the runner alive until the job's time limit.
    console.error(`forwarder: cannot listen on 127.0.0.1:${port}: ${(error as { code?: string }).code ?? String(error)}`);
    process.exit(1);
  }
}

// bun removes the `--` from process.argv, so it cannot be searched for.
const args = process.argv.slice(2);
const command = args[0] === "--" ? args.slice(1) : args;
process.exit(await Bun.spawn(command, { stdio: ["inherit", "inherit", "inherit"] }).exited);
