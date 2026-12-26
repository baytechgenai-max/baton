/**
 * Command-line argument helpers shared by `baton` (the CLI): the two small corrections
 * made before Node's `parseArgs` sees argv, the one-line version of the errors it
 * throws, and which options each of the round-39 commands takes. Kept apart from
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
 * Options that go with every command (`--help` prints help before this is consulted, and the
 * rest are the "Global options" block of `baton --help`: connection, identity, certificate pin
 * and JSON output). `--version` is deliberately not one: `--version` alone prints the version
 * and `--version N` is only for `pull`, `resume`, `send` and `export-handoff`.
 */
export const GLOBAL_OPTIONS = ['hub', 'token', 'user', 'agent', 'machine', 'pin', 'json'] as const;

/** How a refused option is spelled in a message (the short alias too, for the ones that have one). */
const OPTION_LABELS: Record<string, string> = { tag: '-t, --tag', out: '-o, --out' };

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
  'archive import': { allow: [] },
  pin: { allow: ['repo', 'space'] },
  unpin: { allow: ['repo', 'space'] },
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
