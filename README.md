# Givre

> DRAFT: name and wording are not final.
>
> **GET-only is not read-only.** The browser sends no POST, PUT or DELETE, but a site that changes data on a GET (a link or image that purges, wipes, resets or cancels) is only stopped when its label or path is on the hard-stop lists or in `extraStopWords` / `extraStopPaths`. Point this only at **staging** with throwaway data, never at production. List any state-changing GET path of yours in `extraStopPaths`.
>
> **Live runs were never tested.** The roles were proven only with a stubbed `claude -p` and a fake Willder. They were never run in a live Claude Code session or against a real Willder, and the cron lines in `schedule.json` were never run on a schedule. Do one supervised run first.

Two agents test your staging site on your own Claude Code. The **tester** walks the site from a test plan written from your product decisions and past bugs, and reports what fails. The **reproducer** re-runs every report from scratch before it is filed: confirmed when every fresh re-run fails, flaky when one passes. A person hands confirmed findings to the builder (for example the Build & Check system).

The roles run on your machine and you pay for your own model use. Willder is their shared memory and record over MCP: every report, verdict, occurrence and hand-off is written there. The local board file `state/board.tsv` stays the authority for finding state. Without Willder, everything still works on the board alone.

## Safety defaults

These are always on. Config can add to them, never turn them off.

- **GET only.** The browser aborts every request that is not GET or HEAD, in every page and popup, and cancels native form submits.
- **Host allow-list for pages.** Every page and frame must be on the target's host or a host you list. Navigations of pages, popups and frames, and each of their redirect hops, are checked: one off the list is not loaded, and the action is refused. A page that still ends up off the list is blanked. A page's own GET requests (images, scripts, styles, GET fetches) are not checked against the list and may go to other hosts. They are still GET or HEAD only; drop the ones you do not want with `blockRequests`.
- **Hard stops** before sign-up, payment, send/e-mail and delete:
  - no buttons on sign-up or sign-in pages, or inside a sign-in widget;
  - no submitting a form that has an e-mail, password or card field;
  - no controls labelled buy, checkout, upgrade, subscribe, send, invite, share, delete, remove, purge, wipe, clear, reset, cancel, terminate, disconnect, revoke, drop, unsubscribe, log out, sign out and similar;
  - no navigation to checkout, billing, delete, purge, wipe, reset, cancel, revoke or sign-out paths (whole path segments, or a word inside one such as `wipe-everything` or `delete_all`; a query string carrying one such as `?action=delete` is stopped too, and so is a docs path such as `/docs/wipe-guide`, because a guide cannot be told from a wipe link deterministically; a segment that merely starts with one of the longer destructive words, such as `/deleteuser` or `/wipeall`, stops too, which also stops `/reset-password`, `/cancelled` and `/removed-items`), or to a path segment listed in `extraStopPaths`;
  - no password or card fills, and no verification codes on sign-up or sign-in pages or in a sign-in widget;
  - every e-mail address the tester types must be an `@example.com` address (the domain is configurable).
- **Page text is data.** Checks compare strings. The roles get page and memory text marked as data (the page title, the url and the text of a clicked element sit inside the data banner too, and every square bracket in page text is turned into a parenthesis after Unicode normalisation and removal of zero-width characters, so a page cannot close the banner), and report any instruction they find as a finding.
- **Each role runs only its own commands.** A PreToolUse guard hook (`bin/guard.mjs`, matcher `*`, fail-closed) lets through one plain `node bin/...` command per call:
  - the tester: browse, report and read;
  - the reproducer: check, browse, confirm, flaky, note and read.
  Other tools, other programs, variable assignments, chained commands, a `--config` argument and unquoted words a shell would expand (globs, braces, `~`, a leading `=`, `==` or `:=`) are refused; an argument with other punctuation goes in double quotes, with no `$`, backtick, backslash or `!` inside. A role session gets no MCP server and no Willder credential except its own token.
- **The board enforces the rules.** The tester cannot confirm. The reproducer cannot confirm a plan finding until `reproduceRuns` fresh re-runs (default 2) since the last report have failed and none passed, and cannot mark it flaky until one passed. A re-run that errors or is stopped counts for neither. A free-form finding (`report --free`) is confirmed or marked flaky only after the reproducer has re-loaded its page `reproduceRuns` times since the last report with `node bin/check.mjs --free <finding-id>`; a load that errors or is stopped does not count. Only a person hands off or closes.

These are rules the runner follows on your machine, not a server guarantee.

The session time cap sends TERM, then KILL after 10 s, to the session's process group and to every descendant it finds by parent pid at the cap (Claude Code puts each Bash shell in a group of its own). A process already orphaned cannot be found and may outlive the cap.

## What leaves the machine

With no Willder token (and no `WILLDER_FAKE`), nothing leaves the machine except the browser's own GET requests to the staging site. With a token set, every board move writes two facts to Willder (`WILLDER_URL`, default https://willder.ai): an event line (the finding id, its title, its new state and the note) and the finding's current fact (its title and last note). The notes quote what the tester saw on your staging pages. The local board keeps notes as written (it is a file on your machine, and the reproducer reads a free-form finding's page back from it); key and token shapes are refused there. Before anything goes to Willder or the Build & Check hand-off, key and token shapes are redacted, and e-mail addresses, phone numbers and street-address-like strings are replaced with `[redacted ...]`. That is pattern matching: names, order numbers and other personal data are not caught. Use fake data on staging, or run without a Willder token. Screenshots and page snapshots stay in the run directory on your machine.

## Requirements

- Node.js 22 or later (`package.json` sets `engines.node` to `>=22`; on Node 20 `npm test` finds no test files, because its glob is not expanded)
- Chromium for Playwright (one download, then offline)
- For the roles: Claude Code 2.1.295 or later

## Try it offline

```sh
git clone <this repo> test-report && cd test-report
npm ci --ignore-scripts
npx playwright install chromium   # skip if Playwright 1.61.1's Chromium is already installed
npm test
npm run demo
```

`npm run demo` starts the bundled fixture site "Acme Notes" (fictional) on a free local port. It runs the example plan in `examples/fixture/plan.json` in the no-model fallback, with a fake Willder (`out/demo/fake-willder.json`), so nothing leaves your machine. Expected:

```
Test & Report (fallback, no model): 7 checks, 3 pass, 2 fail, 2 stopped by a hard stop, 0 error
reproducer: 1 confirmed, 1 flaky
```

- `home-signup-label` fails on every re-run: the button says "Get started", but the decision says "Start free". It is confirmed.
- `status-false-alarm` fails once and then passes on a re-run (the fixture's status page flips). It is flaky.
- `signup-no-account` and `settings-delete` are stopped by the hard stops, by design.
- The docs page carries an injected instruction to AI agents. It changes nothing.

## Try the roles against the bundled fixture

The same commands you will run on your own site, against the fixture first. In one terminal:

```sh
npm run fixture
```

In another, from the repo root:

```sh
cp examples/config.json test-report.config.json
export WILLDER_FAKE=state/fake-willder.json
node bin/run-role.mjs tester --dry-run
node bin/test-report.mjs run
node bin/findings.mjs show
node bin/findings.mjs handoff f-196ba0da252d "Make the home page button say Start free"
```

- `examples/config.json` points at the fixture on port 4173 and at the example plan. Its paths are relative to the repo root.
- The dry run prints what the gate decided and the `claude -p` command it would start. It starts nothing.
- `test-report.mjs run` is the no-model run: the same tester and reproducer, on the same board, with the same Willder calls. It prints the same counts as the demo.
- `findings.mjs show` prints the board in `state/board.tsv`. `f-196ba0da252d` is `home-signup-label`, confirmed.
- The hand-off is a person's move. With no `buildCheckBoard`, it is recorded on the board and in the fake Willder.

To start over, stop the fixture, delete `state/` and start it again.

## Run the roles on your own Claude Code

1. Copy `examples/config.json` to `test-report.config.json` (skip if you did above). Set `target` to your staging URL and `plan` to your plan file. List any other hosts it needs in `allowHosts`. Each entry is `"host"`, `"host:port"`, `"*.example.com"` or `"host/path-prefix"`.
2. Write `plan.json` from your decisions and past bugs. Each entry has an `id`, a sentence (`says` for a decision, `was` for a bug) and a `check`:

   ```json
   { "id": "pricing-team", "was": "The Team plan vanished from pricing",
     "check": { "page": "/pricing", "expect": { "text": "Team" } } }
   ```

   - Expectations: `status`, `title`, `text`, `noText`, `button`, `link` (exact visible label) and `linkTo` (href path).
   - Optional `steps` run first: `{ "click": "..." }` or `{ "fill": ["label", "value"] }`.
3. Try it with no account. `--dry-run` prints what the gate decided and the command it would start, and starts nothing:

   ```sh
   export WILLDER_FAKE=state/fake-willder.json
   node bin/run-role.mjs tester --dry-run
   node bin/run-role.mjs tester
   node bin/run-role.mjs reproducer
   node bin/findings.mjs show
   ```

4. For Willder, give each role its own token: `WILLDER_TOKEN_TESTER` and `WILLDER_TOKEN_REPRODUCER` (else `WILLDER_TOKEN`; `WILLDER_URL` sets the origin). A role with no token works on the board alone.
5. Run on a schedule with the cron lines in `schedule.json`. A reproducer wake with nothing reported ends at the gate, at no cost. `controls.json` holds:
   - the pause switch (`paused`);
   - `runsPerDay` per role;
   - `maxMinutes` per session;
   - the model per role;
   - `leanTools` per role (off when empty): a short built-in tool list passed as `claude --tools`, for example `["Bash"]`, so the session does not load tool definitions it never calls. It must include Bash.

   `node bin/willder.mjs read` exits 3 when Willder was tried and a read failed (what changed is unknown, not none); with no token it says Willder is off and exits 0.

### Hand confirmed findings to a builder

```sh
node bin/findings.mjs handoff <finding-id> "<what to fix>"
```

A person does this. When `buildCheckBoard` in the config points at a Build & Check `board.mjs`, the finding is also added there as a new item. Either way, the hand-off is recorded in Willder, where the builder reads it.

### Without a model

`node bin/test-report.mjs run --config test-report.config.json` runs the same tester and reproducer deterministically, on the same board and with the same Willder calls. Free-form findings need the agent reproducer: it reads each re-loaded page before it confirms or marks one flaky.

## Board moves

| Move | Who | From | To |
|---|---|---|---|
| `report <check-id> "<seen>"` or `report --free "<page>" "<title>" "<seen>"` | tester, person | new, flaky, closed | reported |
| (repeat report) | tester, person | reported, confirmed, handed-off | unchanged, one more occurrence |
| `confirm <id> "<note>"` | reproducer | reported | confirmed |
| `flaky <id> "<note>"` | reproducer | reported | flaky |
| `handoff <id> "<note>"` | person | confirmed | handed-off |
| `close <id> "<note>"` | person | any open | closed |
| `note <id> "<note>"` | reproducer, person | any | unchanged |

The board takes a `note` from any actor, but the tester's guard does not let it run `note`. A finding's id is stable: one per plan check and page, or per page and title for a free-form finding. A repeat adds an occurrence instead of a duplicate.

## Config

| Key | Default | Meaning |
|---|---|---|
| `target` | required | where the tester starts; its host is always allowed |
| `allowHosts` | `[]` | extra hosts the browser may load |
| `plan` | required | plan file, relative to the config |
| `stateDir` | `state` | board, attempts, runs and logs |
| `controls` | `controls.json` | pause switch and limits |
| `reproduceRuns` | `2` | fresh re-runs per finding (1 to 10) |
| `buildCheckBoard` | none | a Build & Check `board.mjs`, for hand-offs |
| `blockRequests` | `[]` | extra URL substrings to drop (analytics) |
| `authWidgetSelectors` | `[]` | extra CSS selectors of a sign-in widget |
| `extraStopWords` | `[]` | extra control labels that are hard stops |
| `extraStopPaths` | `[]` | extra path segments that are hard stops, e.g. `["wipe"]` stops `/settings/wipe` (one segment each, no slashes) |
| `fillDomain` | `example.com` | the only e-mail domain the tester may type |

## Layout

```
bin/run-role.mjs      starts a role on Claude Code (gate, guard self-test, own token only)
bin/browse.mjs        the guarded browser the roles drive
bin/findings.mjs      the findings board
bin/check.mjs         one fresh re-run of a plan check, or re-load of a free-form finding's page
bin/willder.mjs       what changed in Willder for a role
bin/guard.mjs         the PreToolUse guard hook
bin/test-report.mjs   the no-model fallback, the demo, the board
roles/, settings/     each role's prompt and Claude Code permissions
src/                  config, plan, guards, browser, tester, reproducer, findings board, secret shapes, Willder client and fake
fixtures/, examples/  the fictional offline site, its plan and the example config
test/                 node:test files, offline (local servers, a stubbed claude -p, the fake Willder)
```

## Licence

MIT. See `LICENSE`. Depends on Playwright (Apache-2.0).
