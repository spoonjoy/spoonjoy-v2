import { spawn } from "node:child_process";
import { stripVTControlCharacters } from "node:util";

export const EXPECTED_PRISMA_D1_TRANSACTION_WARNING =
  "Cloudflare D1 does not support transactions yet. When using Prisma's D1 adapter, implicit & explicit transactions will be ignored and run as individual queries, which breaks the guarantees of the ACID properties of transactions. For more details see https://pris.ly/d/d1-transactions";

// pnpm reports a transient registry fetch failure that it is about to retry like this:
// (pnpm pads WARN with thin spaces, U+2009; without colour it prints two plain spaces)
//   WARN  GET https://registry.npmjs.org/ansi-escapes/-/ansi-escapes-7.2.0.tgz error (ERR_PNPM_FETCH_502). Will retry in 10 seconds. 2 retries left.
// Only that exact shape, for the npm registry and a transient cause, is tolerated. A fetch that
// still fails after its last retry exits non-zero, so the command fails anyway.
export const PNPM_TRANSIENT_FETCH_RETRY_PATTERN =
  /^WARN(?:  | {2})GET https:\/\/registry\.npmjs\.org\/[A-Za-z0-9@%._~\/+-]+ error \((?:ERR_PNPM_FETCH_(?:429|5\d\d)|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ERR_SOCKET_TIMEOUT)\)\. Will retry in \d+(?:\.\d+)? seconds?\. \d+ retr(?:y|ies) left\.$/;

// pnpm notes a registry download slower than its threshold, then finishes it:
//   WARN  Tarball download average speed 40 KiB/s (size 44 KiB) is below 50 KiB/s: https://registry.npmjs.org/@floating-ui/core/-/core-1.8.0.tgz (GET)
// It is the registry's speed, not a fault in what was installed (Journeys run 40631270668 failed
// its shared QA deploy on it). Only that exact shape, for the npm registry, is tolerated; a
// download that fails still fails the install.
export const PNPM_SLOW_TARBALL_PATTERN =
  /^WARN(?:  | {2})Tarball download average speed \d+(?:\.\d+)? [KM]iB\/s \(size \d+(?:\.\d+)? [KM]iB\) is below \d+ [KM]iB\/s: https:\/\/registry\.npmjs\.org\/[A-Za-z0-9@%._~\/+-]+ \(GET\)$/;

// The journeys note on stderr each page load they make again after its connection was reset, and
// each built file they ask for again after Cloudflare answered 502, 503 or 504
// (e2e/journeys/support/app-ready.ts):
//   Journeys: loading the page again after its connection was reset (page.goto: net::ERR_CONNECTION_RESET at https://…/login)
//   Journeys: static file /assets/heading-BIJmUf4w.js answered 502; asking again (try 2 of 3, cf-ray 8f1e2d3c4b5a6978-IAD)
//   Journeys: static file /assets/heading-BIJmUf4w.js answered 200 on try 2 of 3 (cf-ray 8f1e2d3c4b5a6979-IAD)
//   Journeys: static file /assets/useControlled-C35sufZN.js answered 500; asking again (try 2 of 6, cf-ray 8f1e2d3c4b5a6979-IAD)
//   Journeys: sending POST /recipes/…/steps/new.data again after its connection was reset (read ECONNRESET)
//   Journeys: sending GET /sitemap.xml again after its connection was reset (apiRequestContext.get: read ECONNRESET)
//   Journeys: loading the page again after Cloudflare answered with its workers.dev placeholder (404 /login)
// A retry that worked must not fail the step (Journeys run 40634883359's gate rejected the first
// note). Only those shapes, for a reset connection and those statuses, are tolerated; a retry that
// fails again fails its test anyway.
export const JOURNEYS_RETRY_NOTE_PATTERN =
  /^Journeys: (?:loading the page again after Cloudflare answered with its workers\.dev placeholder \(404 \/\S*\)|loading the page again after its connection was reset \(page\.(?:goto|reload): .*?(?:Connection reset by peer|Peer failed to perform TLS handshake|net::ERR_(?:CONNECTION_(?:RESET|CLOSED)|SSL_PROTOCOL_ERROR)\b).*\)|static file \/assets\/\S+ (?:answered (?:50[234]; asking again \(try [23] of 3|404; asking again \(try (?:[23] of 3|[2-6] of 6)|500; asking again \(try [2-6] of 6), cf-ray [\w-]+(?:, cf-cache-status [A-Z/]+)?(?:, age \d+)?\)|answered \d{3} on try (?:[23] of 3|[2-6] of 6) \(cf-ray [\w-]+(?:, cf-cache-status [A-Z/]+)?(?:, age \d+)?\))|sending (?:GET|POST|PUT|PATCH|DELETE) \/\S*\.data again after its connection was reset \((?:[^)]*?)(?:\b(?:ECONNRESET|EPIPE)\b|socket hang up|Client network socket disconnected before secure TLS connection was established)[^)]*\)|sending (?:GET|HEAD) \/\S*\.data again after it had no answer \(route\.fetch: Timeout \d+ms exceeded\.\)|sending (?:GET|HEAD) \/\S*\.data again after Cloudflare answered 50[234] \(cf-ray [\w-]+(?:, cf-cache-status [A-Z/]+)?(?:, age \d+)?\)|sending GET \/\S* again after its connection was reset \(apiRequestContext\.get: [^)]*?(?:\b(?:ECONNRESET|EPIPE)\b|socket hang up|Client network socket disconnected before secure TLS connection was established)[^)]*\))$/;

// Ouro HX's touch test kit (app/lib/ouro/testing/commands.ts) reports a touch command that
// succeeded but took longer than a second on stderr, with what it waited for, so a slow CI frame
// can be read from the log:
//   touchStep: the touchStart at (100, 100) took 1831ms. Steps: +828ms asked Chromium: …. Watches: …. Node's event loop ran up to 46ms late.
// It is timing evidence, not a warning: the command did what it was asked. Only that exact shape,
// from the kit's own commands, is tolerated; a touch that fails throws and fails its test anyway.
// HX may stop printing it as a warning (ourostack/ouro-ui#177).
export const OURO_SLOW_TOUCH_TRACE_PATTERN =
  /^touch(?:Step|Drag): the touch(?:Start|Move|End) at \(-?\d+, -?\d+\) took \d+ms\. Steps: .+\. Watches: .*\. Node's event loop ran up to \d+ms late\.$/;

function isTolerableTransientRetry(text: string): boolean {
  return (
    PNPM_TRANSIENT_FETCH_RETRY_PATTERN.test(text) ||
    PNPM_SLOW_TARBALL_PATTERN.test(text) ||
    JOURNEYS_RETRY_NOTE_PATTERN.test(text) ||
    OURO_SLOW_TOUCH_TRACE_PATTERN.test(text)
  );
}

const BRACKETED_WARNING_PATTERN = /(?:^|[\s([<{])\[\s*warn(?:ings?)?(?:\s*:\s*[^\]\r\n]+)?\s*\](?::|\s|$)/i;
const WARNING_WORD_PATTERN = /(?:^|[^A-Za-z0-9])(?:[A-Za-z]+warnings?|warnings?|warn)(?!-gate\.ts\b|-summary\.log\b)(?=[:!.,;\s([<{=]|$|-)/i;
const PRISMA_WARNING_PATTERN = /(?:^|[\s([<{])prisma:warn(?::|\s|$)/i;
const WARNING_SYMBOL_PATTERN = /⚠/;
// A vitest result line is a status mark followed by a test title we wrote. Any title counts,
// including the slow-test lines vitest prints with a duration suffix, unless its first word is
// itself a warning word ("✓ Warning: ...", "✓ warning dependency fallback used"); those still get
// the full check. A verb allow-list here made any slow title like "requires warning-clean setup"
// fail CI only when that test happened to cross vitest's slow threshold.
const TEST_RESULT_LINE_PATTERN =
  /^[✓↓×]\s+(?!(?:warn(?:ings?)?|[A-Za-z]+warnings?)(?=[:!.,;\s([<{=-]|$))\S/i;
const TEST_FILE_RESULT_LINE_PATTERN =
  /^[✓↓×]\s+(?:test|app)\/\S+\.test\.[cm]?[jt]sx?(?:\s+\(\d+\s+tests?\))?(?:\s+\d+(?:\.\d+)?(?:ms|s))?$/i;
// A row of Vite's built-file table: a path under build/, its size, and optionally its gzip size.
// A chunk is named after a module in it, so a module called use-dev-warnings.ts (Ouro UI has one)
// gives "build/client/assets/use-dev-warnings-DRRKi67r.js  27.77 kB │ gzip: 8.72 kB". That is a
// file name, not a diagnostic. The path allows no spaces or colons, so a message cannot ride on it.
const BUILT_FILE_ROW_PATTERN =
  /^build\/[A-Za-z0-9._\/$-]+\s+\d+(?:\.\d+)? kB(?: │ gzip:\s+\d+(?:\.\d+)? kB)?$/;
const OSC_SEQUENCE_PATTERN = /(?:\u001B\]|\u009D)[\s\S]*?(?:\u0007|\u001B\\|\u009C)/g;
const CSI_SEQUENCE_PATTERN = /(?:\u001B\[|\u009B)[0-?]*[ -/]*[@-~]/g;
const SGR_SEQUENCE_PATTERN = /^(?:\u001B\[|\u009B)[0-?]*[ -/]*m$/;
const REJECTED_TERMINAL_CONTROL_PATTERN = /[\u0008\r]/;
const ESCAPE_CONTROL_PATTERN = /[\u001B\u009B]/;
const REJECTED_CURSOR_CONTROL_MESSAGE =
  "warning-gate rejected cursor-editing terminal control output";

function stripTerminalControlSequences(value: string): string {
  return stripVTControlCharacters(value.replace(OSC_SEQUENCE_PATTERN, ""))
    .replace(REJECTED_TERMINAL_CONTROL_PATTERN, "");
}

function hasRejectedTerminalControl(value: string): boolean {
  const withoutOsc = value.replace(OSC_SEQUENCE_PATTERN, "");
  const withoutAllowedCsi = withoutOsc.replace(CSI_SEQUENCE_PATTERN, (sequence) => {
    if (!SGR_SEQUENCE_PATTERN.test(sequence)) {
      return sequence;
    }
    return "";
  });
  return (
    REJECTED_TERMINAL_CONTROL_PATTERN.test(withoutOsc) ||
    withoutAllowedCsi !== withoutOsc.replace(CSI_SEQUENCE_PATTERN, "") ||
    ESCAPE_CONTROL_PATTERN.test(withoutAllowedCsi)
  );
}

function normalizeOutputLine(line: string): { rejectedTerminalControl: boolean; text: string } {
  return {
    rejectedTerminalControl: hasRejectedTerminalControl(line),
    text: stripTerminalControlSequences(line).trim(),
  };
}

function formatRejectedTerminalControlLine(text: string): string {
  return [REJECTED_CURSOR_CONTROL_MESSAGE, text].filter(Boolean).join(": ");
}

export interface WarningGateCommandResult {
  exitCode: number;
  output: string;
  warningOutput?: string;
}

export interface WarningGateResult {
  exitCode: number;
  unexpectedWarnings: string[];
}

export type WarningGateCommandRunner = (
  command: readonly string[],
) => Promise<WarningGateCommandResult>;

function isWarningLine(line: string): boolean {
  if (BUILT_FILE_ROW_PATTERN.test(line)) return false;
  if (
    TEST_RESULT_LINE_PATTERN.test(line) ||
    TEST_FILE_RESULT_LINE_PATTERN.test(line)
  ) {
    return (
      BRACKETED_WARNING_PATTERN.test(line) ||
      PRISMA_WARNING_PATTERN.test(line) ||
      WARNING_SYMBOL_PATTERN.test(line) ||
      /(?:^|[^A-Za-z0-9])(?:warnings?|warn)(?=[:!([<{=]|$)/i.test(line)
    );
  }
  return (
    BRACKETED_WARNING_PATTERN.test(line) ||
    WARNING_WORD_PATTERN.test(line) ||
    PRISMA_WARNING_PATTERN.test(line) ||
    WARNING_SYMBOL_PATTERN.test(line)
  );
}

export function findUnexpectedWarnings(output: string): string[] {
  const unexpectedWarnings: string[] = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const line = normalizeOutputLine(rawLine);
    if (line.rejectedTerminalControl) {
      unexpectedWarnings.push(formatRejectedTerminalControlLine(line.text));
      continue;
    }
    if (line.text !== "" && isWarningLine(line.text) && !isTolerableTransientRetry(line.text)) {
      unexpectedWarnings.push(line.text);
    }
  }
  return unexpectedWarnings;
}

export function findUnexpectedDiagnosticOutput(
  output: string,
  warningOutput: string,
): string[] {
  const warningChannelLines = warningOutput
    .split(/\r?\n/)
    .map((line) => normalizeOutputLine(line))
    .filter((line) => line.rejectedTerminalControl || (line.text !== "" && !isTolerableTransientRetry(line.text)))
    .map((line) =>
      line.rejectedTerminalControl ? formatRejectedTerminalControlLine(line.text) : line.text
    );
  return Array.from(new Set([
    ...findUnexpectedWarnings(output),
    ...warningChannelLines,
  ]));
}

export function parseWarningGateCommands(argv: readonly string[]): string[][] {
  const separatorIndex = argv.indexOf("--");
  if (separatorIndex === -1) {
    throw new Error("warning-gate requires a -- separator before the command.");
  }
  const tokens = argv.slice(separatorIndex + 1);
  if (tokens.length === 0) {
    throw new Error("warning-gate requires at least one command.");
  }

  const commands: string[][] = [[]];
  for (const token of tokens) {
    if (token === "--then") {
      if (commands.at(-1)!.length === 0) {
        throw new Error("warning-gate received an empty command segment.");
      }
      commands.push([]);
      continue;
    }
    commands.at(-1)!.push(token);
  }
  if (commands.at(-1)!.length === 0) {
    throw new Error("warning-gate received an empty command segment.");
  }
  return commands;
}

export function resolveSpawnedCommandClose(
  code: number | null,
  signal: NodeJS.Signals | null,
  output: string,
): WarningGateCommandResult {
  if (signal) {
    return {
      exitCode: 1,
      output: `${output}warning-gate child terminated by ${signal}\n`,
    };
  }
  return { exitCode: code ?? 1, output };
}

export function runSpawnedCommand(command: readonly string[]): Promise<WarningGateCommandResult> {
  const [file, ...args] = command;
  if (!file) throw new Error("warning-gate received an empty command.");

  return new Promise((resolve, reject) => {
    const child = spawn(file, args, {
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    let warningOutput = "";

    child.stdout.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      output += text;
      process.stdout.write(text);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      output += text;
      warningOutput += text;
      process.stderr.write(text);
    });
    child.on("error", reject);
    child.on("close", (code, signal) => {
      resolve({
        ...resolveSpawnedCommandClose(code, signal, output),
        ...(warningOutput ? { warningOutput } : {}),
      });
    });
  });
}

export async function runWarningGate(
  argv: readonly string[],
  deps: { runCommand?: WarningGateCommandRunner },
): Promise<WarningGateResult> {
  const commands = parseWarningGateCommands(argv);
  const runCommand = deps.runCommand ?? runSpawnedCommand;
  let exitCode = 0;
  let output = "";
  let warningOutput = "";

  for (const command of commands) {
    const result = await runCommand(command);
    output += result.output;
    warningOutput += result.warningOutput ?? "";
    if (result.exitCode !== 0 && exitCode === 0) {
      exitCode = result.exitCode;
    }
  }

  const unexpectedWarnings = findUnexpectedDiagnosticOutput(output, warningOutput);
  return {
    exitCode: unexpectedWarnings.length > 0 ? 1 : exitCode,
    unexpectedWarnings,
  };
}

export interface WarningGateMainDeps {
  runCommand?: WarningGateCommandRunner;
  writeStderr?: (message: string) => void;
  setExitCode?: (exitCode: number) => void;
}

export async function main(
  argv: readonly string[],
  deps: WarningGateMainDeps,
): Promise<WarningGateResult> {
  const result = await runWarningGate(argv, { runCommand: deps.runCommand });
  if (result.unexpectedWarnings.length > 0) {
    (deps.writeStderr ?? ((message) => process.stderr.write(message)))(
      [
        "warning-gate failed: unexpected warning output detected.",
        ...result.unexpectedWarnings.map((line) => `- ${line}`),
        "",
      ].join("\n"),
    );
  }
  (deps.setExitCode ?? ((exitCode) => {
    process.exitCode = exitCode;
  }))(result.exitCode);
  return result;
}

/* istanbul ignore if -- @preserve CLI boundary delegates to tested functions above. */
if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv.slice(2), {}).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
