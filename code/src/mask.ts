import os from 'node:os';

/**
 * Secret masking for text that leaves this machine in a handoff (session briefs: prompts,
 * command lines, plan steps, questions).
 *
 * It extends the rules Baton already applies to what a handoff carries: `cleanRemote` drops
 * `user:password@` from remote URLs (here: from any URL), and the leak check that guards the
 * public demo (`infra/check-demo.mjs`) looks for space tokens, bearer headers, invite links and
 * home directories (here: each is replaced, not just reported). On top of those it masks the
 * well-known key formats and `NAME=value` pairs whose name says secret.
 *
 * Masking is best effort: it cannot recognise a password with no telltale shape or name. That
 * is why the sender sees the brief before it is published, and why prompts can be left out.
 */

const MASK = '***';

type Rule = [RegExp, string | ((...m: string[]) => string)];

const RULES: Rule[] = [
  // PEM private keys, whole block.
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, '[private key masked]'],
  // Credentials in any URL (as cleanRemote does for git remotes).
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/:@'"]+:[^\s/@'"]+@/gi, `$1${MASK}@`],
  // Baton space and read tokens, and invite links (#t=...).
  [/\bb[tr]_[A-Za-z0-9]+_[0-9a-f]{16,}\b/g, `b?_${MASK}`],
  [/#t=[^\s&'"`)]+/g, `#t=${MASK}`],
  // Authorization headers.
  [/\b(Bearer|Basic|Token)(\s+)[A-Za-z0-9._~+/=-]{8,}/g, `$1$2${MASK}`],
  // Well-known key formats.
  [/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}/g, `sk-${MASK}`],
  [/\b[sr]k_(live|test)_[A-Za-z0-9]{10,}/g, `sk_$1_${MASK}`],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, `gh_${MASK}`],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, `github_pat_${MASK}`],
  [/\bglpat-[A-Za-z0-9_-]{20,}/g, `glpat-${MASK}`],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, `xox-${MASK}`],
  [/\b(AKIA|ASIA)[0-9A-Z]{16}\b/g, `$1${MASK}`],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, `AIza${MASK}`],
  [/\bnpm_[A-Za-z0-9]{30,}/g, `npm_${MASK}`],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, `[jwt ${MASK}]`],
  // NAME=value / NAME: value where the name says secret (env lines, flags, JSON, YAML). With a
  // colon, only names that look like keys (quoted, upper case, or with _ or -) or a YAML line's
  // key count, so prose such as "no secrets: run the tests" is left alone.
  [
    /(^|[^A-Za-z0-9_.-])(["']?)([A-Za-z0-9_.-]*(?:secret|token|passw(?:or)?d|api[_-]?key|private[_-]?key|access[_-]?key|auth[_-]?key|credential)s?[A-Za-z0-9_.-]*)(["']?\s*[=:]\s*)("[^"\n]*"|'[^'\n]*'|[^\s"',;]+)/gim,
    (all, before, quote, name, sep, value) => {
      // Already masked by a rule above (`***`, `[jwt ***]`, `[private key masked]`).
      if (/^["']?(\*{3}|\[)/.test(value)) return all;
      const keyLike = quote !== '' || sep.includes('=') || /[_-]/.test(name) || name === name.toUpperCase() || before === '' || before === '\n';
      return keyLike ? `${before}${quote}${name}${sep}${MASK}` : all;
    },
  ],
  // --password x, --token=x, -p x is too ambiguous to touch.
  [/(--(?:password|passwd|token|secret|api-key|apikey|auth)(?:=|\s+))(?!\*\*\*)\S+/gi, `$1${MASK}`],
];

/** Home directories: this user's, and any other /Users/<name>, /home/<name>, C:\Users\<name>. */
function homeRules(): Rule[] {
  const rules: Rule[] = [];
  let home = '';
  try {
    home = os.homedir();
  } catch {
    // No home: the generic rules below still apply.
  }
  if (home && home.length > 1) rules.push([new RegExp(home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), '~']);
  rules.push([/\/(Users|home)\/[A-Za-z0-9._-]+(?=\/|\b)/g, '~']);
  rules.push([/\b[A-Za-z]:\\Users\\[^\\\s]+/g, '~']);
  return rules;
}

export interface Masked {
  text: string;
  /** How many replacements were made. */
  count: number;
}

/** Mask secrets and home directories in `text`. */
export function maskSecrets(text: string): Masked {
  let count = 0;
  let out = text;
  for (const [re, to] of [...RULES, ...homeRules()]) {
    out = out.replace(re, (...args: unknown[]) => {
      const match = args[0] as string;
      // Capture groups sit between the match and the numeric offset; an unmatched one is undefined.
      const end = args.findIndex((a, i) => i > 0 && typeof a === 'number');
      const groups = args.slice(1, end).map((g) => (typeof g === 'string' ? g : ''));
      const next = typeof to === 'function' ? to(match, ...groups) : to.replace(/\$(\d)/g, (_d, n: string) => groups[Number(n) - 1] ?? '');
      if (next !== match) count++;
      return next;
    });
  }
  return { text: out, count };
}
