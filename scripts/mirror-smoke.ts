import { spawn, type ChildProcess } from "node:child_process";

/** Smoke-test the production mirror: start it as `npm run start:prod-local`
 *  does, then make the requests a browser makes and check what comes back.
 *
 *  Run after `npm run build`, since the mirror serves the generated bundles. */

interface Mirror {
  url: string;
  stop(): Promise<void>;
}

const secret = "notes-mirror-smoke-secret-change-me-32";

async function start(env: "dev" | "production"): Promise<Mirror> {
  const child = spawn(process.execPath, ["--experimental-strip-types", "scripts/mirror.ts"], {
    env: {
      ...process.env,
      PORT: "0",
      MIRROR_ENV: env,
      BETTER_AUTH_SECRET: secret,
      BETTER_AUTH_URL: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stderr?.pipe(process.stderr);

  const url = await firstUrl(child);
  return {
    url,
    stop: () => stop(child),
  };
}

/** Wait for the mirror's ready line and take the URL from it. */
function firstUrl(child: ChildProcess): Promise<string> {
  return new Promise((ready, failed) => {
    let output = "";
    const timer = setTimeout(() => {
      failed(new Error(`The mirror did not start:\n${output}`));
    }, 60_000);
    child.once("exit", (code) => {
      clearTimeout(timer);
      failed(new Error(`The mirror exited with ${code}:\n${output}`));
    });
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      output += chunk;
      const match = output.match(/\[mirror\] env=\S+ url=(http:\/\/\S+)/);
      if (match) {
        clearTimeout(timer);
        ready(match[1]!);
      }
    });
  });
}

function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return Promise.resolve();
  const done = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  child.kill("SIGTERM");
  return done;
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function signUp(base: string, headers: Record<string, string>) {
  const email = `mirror-${Date.now()}-${Math.random().toString(16).slice(2)}@example.com`;
  const response = await fetch(`${base}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ email, password: "password-12", name: "mirror" }),
  });
  const body = await response.text();
  check(response.status === 200, `sign-up failed: ${response.status} ${body}`);
  const cookie = response.headers.getSetCookie().map((item) => item.split(";")[0]).join("; ");
  check(cookie !== "", "sign-up set no session cookie");
  return cookie;
}

async function admit(base: string, headers: Record<string, string>) {
  const response = await fetch(`${base}/jazz/apps/local/accounts/backend-sign-in`, {
    method: "POST",
    headers,
  });
  const body = await response.text();
  return { status: response.status, body };
}

async function devMirror() {
  const mirror = await start("dev");
  try {
    const shell = await fetch(`${mirror.url}/app/`);
    check(shell.status === 200, `notebook shell: ${shell.status}`);
    check((await shell.text()).includes("<div id=\"root\""), "notebook shell has no root element");

    const config = await fetch(`${mirror.url}/api/jazz-config`);
    check(config.status === 200, `config: ${config.status}`);
    check((await config.json() as { enabled?: boolean; env?: string }).env === "dev", "config is not dev");

    const origin = { origin: mirror.url };
    const cookie = await signUp(mirror.url, origin);

    const admitted = await admit(mirror.url, { ...origin, cookie });
    check(admitted.status === 200, `admission: ${admitted.status} ${admitted.body}`);
    const account = (JSON.parse(admitted.body) as { account?: string }).account;
    check(typeof account === "string" && account.length > 0, "admission named no account");

    const anonymous = await admit(mirror.url, origin);
    check(anonymous.status === 401, `anonymous admission: ${anonymous.status}`);

    const unknown = await fetch(`${mirror.url}/jazz/does-not-exist`, { headers: origin });
    check(unknown.status === 404, `unknown jazz path: ${unknown.status}`);
    console.log("[smoke] dev mirror: shell, config, sign-up, admission, refusal");
  } finally {
    await mirror.stop();
  }
}

async function productionMirror() {
  const mirror = await start("production");
  try {
    const config = await fetch(`${mirror.url}/api/jazz-config`);
    check((await config.json() as { env?: string }).env === "prod", "config is not prod");

    const https = {
      origin: mirror.url.replace("http://", "https://"),
      "x-forwarded-proto": "https",
    };
    const cookie = await signUp(mirror.url, https);
    check(cookie.includes("__Secure-"), "production sign-up did not set a secure cookie");

    const admitted = await admit(mirror.url, { ...https, cookie });
    check(admitted.status === 200, `production admission: ${admitted.status} ${admitted.body}`);

    const signOut = await fetch(`${mirror.url}/api/auth/sign-out`, {
      method: "POST",
      headers: { ...https, cookie, "content-type": "application/json" },
      body: "{}",
    });
    check(signOut.status === 200, `sign-out: ${signOut.status}`);

    const after = await admit(mirror.url, { ...https, cookie });
    check(after.status === 401, `admission after sign-out: ${after.status}`);
    console.log("[smoke] production mirror: prod flag, secure cookie, sign-out");
  } finally {
    await mirror.stop();
  }
}

await devMirror();
await productionMirror();
