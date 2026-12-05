// The config a CLI uses: TEST_REPORT_CONFIG (set by run-role.mjs for a role session), else
// --config <file> (or --config=<file>), else test-report.config.json in the current directory.
// Inside a role session --config may name only the session's own file, so a role cannot reach
// another board. Also the usage error every bin exits 64 on.
import path from "node:path";
import { loadConfig } from "./config.mjs";
import { NAME } from "./name.mjs";

/** The exit code of a malformed command line (sysexits EX_USAGE). */
export const EX_USAGE = 64;
/** A malformed command line. The bins print its message, which names the fix, and exit EX_USAGE. */
export class UsageError extends Error {}

/** Load the CLI's config, taking --config <file> or --config=<file> out of args; throws a message that names the fix. */
export function cliConfig(args) {
  const i = args.findIndex(a => a === "--config" || a.startsWith("--config="));
  const session = process.env.TEST_REPORT_CONFIG;
  let file = session || `${NAME}.config.json`;
  if (i !== -1) {
    const joined = args[i] !== "--config";
    const given = joined ? args[i].slice("--config=".length) : args[i + 1];
    if (!given || given.startsWith("--")) throw new UsageError("--config needs a file: --config <file>");
    if (session && path.resolve(given) !== path.resolve(session)) {
      throw new Error(`--config ${given} is not this role session's config (TEST_REPORT_CONFIG). Inside a role session, run the command without --config; a person who wants another config unsets TEST_REPORT_CONFIG first`);
    }
    file = given;
    args.splice(i, joined ? 1 : 2);
  }
  return loadConfig(file);
}
/** Who is acting: the role run-role.mjs set for the session, else a person. */
export const actorFromEnv = () => process.env.AGENT_SYSTEM_ROLE || "person";
