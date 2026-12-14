import "server-only";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { homedir } from "node:os";
import { join } from "node:path";
const execute = promisify(execFile);
// No shell interpolation. Raw CLI output, private URLs and session IDs never reach clients/logs.
export async function notte(args: string[]): Promise<unknown> {
  if (!process.env.NOTTE_API_KEY)
    throw Error("Notte server credentials are missing.");
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: process.env.NODE_ENV ?? "development",
    PATH: process.env.PATH,
    HOME: process.env.HOME,
  };
  for (const key of ["NOTTE_API_KEY", "NOTTE_API_URL", "NOTTE_REQUEST_ORIGIN"])
    if (process.env[key]) env[key] = process.env[key];
  try {
    const { stdout } = await execute(
      process.env.NOTTE_CLI_PATH ?? join(homedir(), ".local/bin/notte"),
      [...args, "-o", "json", "--no-color"],
      { env, timeout: 45000, maxBuffer: 2 * 1024 * 1024 },
    );
    return JSON.parse(stdout);
  } catch {
    throw Error(
      "Notte could not complete this step. No automatic retry was attempted.",
    );
  }
}
export async function startPrivateSession() {
  const result = (await notte([
    "sessions",
    "start",
    "--no-solve-captchas",
    "--record-session=false",
    "--log-session=false",
    "--idle-timeout-minutes",
    "10",
    "--max-duration-minutes",
    "15",
    "--dialog-policy",
    "client",
  ])) as { session_id?: string };
  if (!result.session_id)
    throw Error("Notte returned an unsupported session response.");
  return result.session_id;
}
export async function observe(sessionId: string) {
  return notte(["page", "observe", "--session-id", sessionId]);
}
export async function stopSession(sessionId: string) {
  await notte(["sessions", "stop", "--session-id", sessionId, "--yes"]);
}
