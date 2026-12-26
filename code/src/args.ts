/**
 * Command-line argument helpers shared by `baton` (the CLI): the two small corrections
 * made before Node's `parseArgs` sees argv, and the one-line version of the errors it
 * throws. Kept apart from `cli.ts`, which runs `main()` as soon as it is imported, so
 * they can be tested directly.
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
