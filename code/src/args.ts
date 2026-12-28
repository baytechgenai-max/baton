/**
 * Command-line argument helpers shared by `baton` (the CLI): the two small corrections
 * made before Node's `parseArgs` sees argv, the one-line version of the errors it
 * throws, the table of options `parseArgs` parses, which options each of the round-39
 * commands takes, and which value options may be given only once. Kept apart from
 * `cli.ts`, which runs `main()` as soon as it is imported, so they can be tested directly.
 */

/**
 * `--from-session` may be given without a value (it means `latest`), and so may
 * `--from-session=`. Once `--` ends the options, nothing is rewritten: every token from
 * there on is a positional, exactly as the user wrote it.
 */
export function withSessionDefault(argv: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--') {
      out.push(...argv.slice(i));
      break;
    }
    if (a === '--from-session') {
      out.push(a);
      if (i === argv.length - 1 || argv[i + 1]!.startsWith('-')) out.push('latest');
      continue;
    }
    out.push(a === '--from-session=' ? '--from-session=latest' : a);
  }
  return out;
}

/**
 * A `parseArgs` error said the way a `baton` user reads it: one line, no Node stack
 * trace and no advice about how Node's own parser spells things, ending with where the
 * usage is. `parseArgs` throws before `main()` runs, so `cli.ts` prints this itself.
 */
export function cliArgError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const first = (raw.split('\n')[0] ?? '').replace(/\.$/, '');
  let message = first;
  const option = /^Option '([^']+)'/.exec(first)?.[1];
  if (/^Unknown option '/.test(first)) {
    // Node adds advice about '-- "--x"'; a baton user only needs the option that was not recognised.
    message = /^Unknown option '[^']+'/.exec(first)![0];
  } else if (/argument is ambiguous$/.test(first) && option) {
    // Node refuses `--days -1` ("ambiguous"): a value starting with a dash is written `--days=-1`.
    message = `Option '${option}' needs a value; write ${option}=VALUE when it starts with "-"`;
  } else if (/argument missing$/.test(first) && option) {
    // `-n, --name <value>` -> `-n, --name`.
    message = `Option '${option.replace(/ <value>$/, '')}' needs a value`;
  } else if (/does not take an argument$/.test(first) && option) {
    message = `Option '${option}' does not take a value`;
  }
  return `${message}. Run \`baton --help\` for usage.`;
}

/**
 * Every option `baton` takes, the table `parseArgs` in `cli.ts` parses (long name as `parseArgs`
 * returns it). It lives here, beside the refusals, so the option list, the commands that may use
 * each option and which options take a value cannot drift apart.
 */
export const CLI_OPTIONS = {
  hub: { type: 'string' },
  token: { type: 'string' },
  user: { type: 'string' },
  agent: { type: 'string' },
  machine: { type: 'string' },
  name: { type: 'string', short: 'n' },
  to: { type: 'string' },
  message: { type: 'string', short: 'm' },
  tag: { type: 'string', short: 't', multiple: true },
  out: { type: 'string', short: 'o' },
  version: { type: 'string' },
  prefix: { type: 'string' },
  wait: { type: 'string' },
  'all-versions': { type: 'boolean' },
  all: { type: 'boolean' },
  revoke: { type: 'boolean' },
  remote: { type: 'string' },
  client: { type: 'string' },
  write: { type: 'boolean' },
  remove: { type: 'boolean' },
  global: { type: 'boolean' },
  'vscode-file': { type: 'string' },
  editor: { type: 'string' },
  force: { type: 'boolean', short: 'f' },
  for: { type: 'string' },
  port: { type: 'string' },
  'mcp-port': { type: 'string' },
  host: { type: 'string' },
  'public-host': { type: 'string' },
  data: { type: 'string' },
  tls: { type: 'boolean' },
  local: { type: 'boolean' },
  pin: { type: 'string' },
  repo: { type: 'string' },
  branch: { type: 'string' },
  'from-session': { type: 'string' },
  'from-bundle': { type: 'string' },
  html: { type: 'string' },
  md: { type: 'string' },
  'to-user': { type: 'string' },
  prompts: { type: 'boolean' },
  // The old opt-out, kept so scripts that pass it still work: prompts are now left out by default.
  'no-prompt': { type: 'boolean' },
  yes: { type: 'boolean', short: 'y' },
  list: { type: 'boolean' },
  limit: { type: 'string' },
  days: { type: 'string' },
  space: { type: 'string' },
  apply: { type: 'boolean' },
  format: { type: 'string' },
  json: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
} as const;

/** One entry of {@link CLI_OPTIONS}, as the scans below read it by name. */
type OptionSpec = { type: 'string' | 'boolean'; short?: string; multiple?: boolean };
const optionSpecs: Record<string, OptionSpec> = CLI_OPTIONS;

/**
 * Options that go with every command (`--help` prints help before this is consulted, and the
 * rest are the "Global options" block of `baton --help`: connection, identity, certificate pin
 * and JSON output). `--version` is deliberately not one: `--version` alone prints the version
 * and `--version N` is only for `pull`, `resume`, `send` and `export-handoff`.
 */
export const GLOBAL_OPTIONS = ['hub', 'token', 'user', 'agent', 'machine', 'pin', 'json'] as const;

/** How a refused option is spelled in a message (with its short alias, for the options that have one). */
const OPTION_LABELS: Record<string, string> = {
  name: '-n, --name',
  message: '-m, --message',
  tag: '-t, --tag',
  out: '-o, --out',
  force: '-f, --force',
  yes: '-y, --yes',
};

export interface CommandOptionRule {
  /** Command-specific options the command actually reads (long names, as `parseArgs` returns them). */
  allow: readonly string[];
  /** A clarifying sentence for one option, when there is a natural correction. */
  hint?: Record<string, string>;
}

/**
 * The options the round-39 commands take, beyond the global ones. `parseArgs` knows every
 * option of every command, so without this a flag meant for another command (`--tag` on
 * `baton activity`, `--space` on `bundles`, `--repo` on `pin`) was silently ignored.
 */
export const COMMAND_OPTIONS: Record<string, CommandOptionRule> = {
  'space-stats': { allow: ['space', 'local', 'repo'] },
  bundles: { allow: ['repo', 'tag'] },
  tag: { allow: ['repo'], hint: { tag: 'give the tags as arguments: baton tag <bundle> <tag> [<tag>...]' } },
  untag: { allow: ['repo'], hint: { tag: 'give the tags to remove as arguments: baton untag <bundle> <tag> [<tag>...]' } },
  tags: { allow: ['repo'], hint: { tag: 'to add or remove a tag on a bundle use `baton tag` / `baton untag`; `baton bundles --tag TAG` filters the bundle list' } },
  activity: { allow: ['limit'] },
  'archive export': { allow: ['out'] },
  'export-handoff': { allow: ['out', 'md', 'html', 'version', 'repo'] },
  'archive import': { allow: [] },
  pin: { allow: ['repo', 'space'] },
  unpin: { allow: ['repo', 'space'] },
  templates: { allow: [], hint: { out: 'use `baton template <name> --out FILE` to write a starter note' } },
  template: { allow: ['out', 'force'] },
};

/**
 * One line refusing an option the command does not take (`given` is the set of option names
 * `parseArgs` saw), or undefined when every option belongs to this command. Unknown options
 * never get here: `parseArgs` refuses them first.
 */
export function commandFlagError(command: string, given: readonly string[]): string | undefined {
  const rule = COMMAND_OPTIONS[command];
  if (!rule) return undefined;
  const allowed = new Set<string>([...GLOBAL_OPTIONS, ...rule.allow]);
  const bad = given.find((name) => !allowed.has(name));
  if (bad === undefined) return undefined;
  const label = OPTION_LABELS[bad] ?? `--${bad}`;
  const hint =
    rule.hint?.[bad] ??
    (bad === 'version' ? '`--version N` is only for pull, resume, send and export-handoff (write `baton --version` alone to print the version)' : undefined);
  return `Option '${label}' does not go with \`baton ${command}\`${hint ? `; ${hint}` : ''}. Run \`baton --help\` for usage.`;
}

/** Long name of each short alias in {@link CLI_OPTIONS} (`-n` → `name`), as `parseArgs` reads them. */
const SHORT_NAMES: Record<string, string> = Object.fromEntries(
  Object.entries(optionSpecs).flatMap(([name, spec]) => (spec.short ? [[spec.short, name]] : [])),
);

/**
 * One line refusing a value option given more than once, or undefined when each appears at most
 * once. Node's `parseArgs` keeps the last value of a repeated single-valued option without a
 * word, so the earlier ones were silently dropped — a mistyped `--limit abc --limit 5` was
 * accepted as 5. Only options that take a value are refused: `--tag` is given once per tag (it
 * collects a list), and a repeated switch (`--json --json`, `-y --yes`) means the same as one.
 * `argv` is the array `parseArgs` was given (after {@link withSessionDefault}), so every value
 * option has its value after `=` or as the next token; scanning stops at `--`.
 */
export function repeatedOptionError(argv: readonly string[]): string | undefined {
  const seen = new Set<string>();
  const refuse = (name: string): string | undefined => {
    const spec = optionSpecs[name];
    if (!spec || spec.type !== 'string' || spec.multiple) return undefined;
    if (seen.has(name)) {
      const label = OPTION_LABELS[name] ?? `--${name}`;
      return `Option '${label}' is given more than once; give it a single value. Run \`baton --help\` for usage.`;
    }
    seen.add(name);
    return undefined;
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--') break;
    if (arg.startsWith('--') && arg.length > 2) {
      const eq = arg.indexOf('=');
      const name = arg.slice(2, eq < 0 ? undefined : eq);
      const spec = optionSpecs[name];
      if (!spec) continue; // an unknown option: parseArgs refuses it before this runs
      const twice = refuse(name);
      if (twice) return twice;
      if (eq < 0 && spec.type === 'string') i++; // its value is the next token (parseArgs accepted argv)
    } else if (arg.length > 1 && arg[0] === '-') {
      const cluster = arg.slice(1);
      for (let j = 0; j < cluster.length; j++) {
        const name = SHORT_NAMES[cluster[j]!];
        if (name === undefined) break; // an unknown short: parseArgs refuses it before this runs
        const spec = optionSpecs[name]!;
        const twice = refuse(name);
        if (twice) return twice;
        if (spec.type === 'string') {
          // The rest of the cluster is its value; when the option ends the cluster, the next token is.
          if (j === cluster.length - 1) i++;
          break;
        }
      }
    }
  }
  return undefined;
}
