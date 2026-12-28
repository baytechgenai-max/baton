import os from 'node:os';

/**
 * Secret masking for text that leaves this machine in a handoff (session briefs: prompts,
 * command lines, plan steps, questions).
 *
 * It extends the rules Baton already applies to what a handoff carries: `cleanRemote` drops
 * `user:password@` from remote URLs (here: from any URL), and the leak check that guards the
 * public demo (`infra/check-demo.mjs`) looks for space tokens, bearer headers, invite links and
 * home directories (here: each is replaced, not just reported). On top of those it masks the
 * well-known key formats (Anthropic, OpenAI, Stripe, GitHub, GitLab, Slack user and app tokens, AWS,
 * Google, npm, Hugging Face, SendGrid, Telegram, DigitalOcean, Shopify, PyPI, Groq, Supabase, Linear),
 * `curl -u user:password`, `Authorization:` headers and `NAME=value` pairs whose name says secret.
 *
 * Every rule runs in time linear in the input (no rule can backtrack over a long run more than
 * once): a session can hold a pasted megabyte, and the brief is built before the sender sees it.
 * Token rules start only where a token can start (a lookbehind, not `\b`, since `-` and `.` are
 * both word boundaries and token characters), and `NAME=value` is a scanner, not one regex.
 *
 * Masking is best effort: it cannot recognise a password with no telltale shape or name. That
 * is why the sender sees the brief before it is published, and why prompts are left out unless
 * the sender asks for them.
 */

const MASK = '***';

type Replace = string | ((...m: string[]) => string);
type Rule = [RegExp, Replace];
/** A rule that is easier to keep linear as code than as one regex. */
type Scanner = (text: string) => { text: string; count: number };

/** Characters of the token formats below; a token rule never starts right after one. */
const T = '(?<![A-Za-z0-9_-])';

const RULES: (Rule | Scanner)[] = [
  // PEM private keys, whole block.
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, '[private key masked]'],
  // Credentials in any URL (as cleanRemote does for git remotes). The password runs to the last
  // `@` before the host, so `postgres://u:p@ss@db` loses `p@ss` whole.
  [/(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*:\/\/)[^\s/:@'"?#]*:[^\s/'"?#]*@/gi, `$1${MASK}@`],
  // curl -u user:password, --user user:password (not `-u 1000:1000`, a uid:gid).
  [
    /(?<![\w-])(-u\s*|--user(?:\s+|=))(["']?)([^\s:'"]*):([^\s'"]+)/g,
    (all, flag, quote, user, pass) => (/^\d+$/.test(user) && /^\d+$/.test(pass) ? all : `${flag}${quote}${user}:${MASK}`),
  ],
  // Baton space and read tokens, and invite links (#t=...).
  [/\bb[tr]_[A-Za-z0-9]+_[0-9a-f]{16,}\b/g, `b?_${MASK}`],
  [/#t=[^\s&'"`)]+/g, `#t=${MASK}`],
  // Authorization schemes, then any Authorization header (the scheme is kept, the rest masked).
  [/\b(Bearer|Basic|Token)(\s+)[A-Za-z0-9._~+/=-]{8,}/g, `$1$2${MASK}`],
  [
    /\b((?:Proxy-)?Authorization["']?[ \t]*[:=][ \t]*["']?)([^\r\n'"]*)/gi,
    (all, head, value) => {
      if (value.trim() === '' || value.includes(MASK)) return all;
      const scheme = /^([A-Za-z][A-Za-z0-9-]*)\s+\S/.exec(value);
      return `${head}${scheme ? `${scheme[1]} ` : ''}${MASK}`;
    },
  ],
  // Well-known key formats.
  [new RegExp(`${T}sk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}`, 'g'), `sk-${MASK}`],
  [new RegExp(`${T}[sr]k_(live|test)_[A-Za-z0-9]{10,}`, 'g'), `sk_$1_${MASK}`],
  [new RegExp(`${T}gh[pousr]_[A-Za-z0-9]{20,}`, 'g'), `gh_${MASK}`],
  [new RegExp(`${T}github_pat_[A-Za-z0-9_]{20,}`, 'g'), `github_pat_${MASK}`],
  [new RegExp(`${T}glpat-[A-Za-z0-9_-]{20,}`, 'g'), `glpat-${MASK}`],
  [new RegExp(`${T}xox[abprs]-[A-Za-z0-9-]{10,}`, 'g'), `xox-${MASK}`],
  // Slack app-level tokens (the `A` app id, a timestamp and the secret), Stripe webhook secrets.
  [new RegExp(`${T}xapp-\\d+-A[A-Za-z0-9]+-\\d+-[A-Za-z0-9]+`, 'g'), `xapp-${MASK}`],
  [new RegExp(`${T}whsec_[A-Za-z0-9]{16,}`, 'g'), `whsec_${MASK}`],
  // DigitalOcean, Shopify, PyPI, Groq, Supabase and Linear keys.
  [new RegExp(`${T}dop_v1_[a-f0-9]{64}`, 'g'), `dop_v1_${MASK}`],
  [new RegExp(`${T}(shp(?:at|ca|pa|ss)_)[a-fA-F0-9]{32}`, 'g'), `$1${MASK}`],
  [new RegExp(`${T}pypi-[A-Za-z0-9_-]{16,}`, 'g'), `pypi-${MASK}`],
  [new RegExp(`${T}gsk_[A-Za-z0-9]{20,}`, 'g'), `gsk_${MASK}`],
  [new RegExp(`${T}sbp_[a-f0-9]{40,}`, 'g'), `sbp_${MASK}`],
  [new RegExp(`${T}lin_api_[A-Za-z0-9]{20,}`, 'g'), `lin_api_${MASK}`],
  [/\b(AKIA|ASIA)[0-9A-Z]{16}\b/g, `$1${MASK}`],
  [new RegExp(`${T}AIza[0-9A-Za-z_-]{30,}`, 'g'), `AIza${MASK}`],
  [new RegExp(`${T}ya29\\.[0-9A-Za-z_-]{20,}`, 'g'), `ya29.${MASK}`],
  [new RegExp(`${T}npm_[A-Za-z0-9]{30,}`, 'g'), `npm_${MASK}`],
  [new RegExp(`${T}hf_[A-Za-z0-9]{20,}`, 'g'), `hf_${MASK}`],
  [new RegExp(`${T}SG\\.[A-Za-z0-9_-]{16,}\\.[A-Za-z0-9_-]{16,}`, 'g'), `SG.${MASK}`],
  // Slack incoming webhooks and workflow triggers: the path is the secret.
  [/(hooks\.slack\.com\/(?:services|workflows|triggers)\/)[A-Za-z0-9/_-]+/g, `$1${MASK}`],
  // Telegram bot tokens: <bot id>:<35 characters> (also inside .../bot<token>/... URLs).
  [/(?<![0-9_:-])(\d{5,12}):[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])/g, `$1:${MASK}`],
  [new RegExp(`${T}eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}`, 'g'), `[jwt ${MASK}]`],
  // NAME=value / NAME: value where the name says secret.
  maskNamedValues,
  // --password x, --token=x, -p x is too ambiguous to touch.
  [/(--(?:password|passwd|token|secret|api-key|apikey|auth)(?:=|\s+))(?!\*\*\*)\S+/gi, `$1${MASK}`],
];

const SECRET_NAME = /secret|token|passw(?:or)?d|api[_-]?key|private[_-]?key|access[_-]?key|auth[_-]?key|credential/i;
const NAME_CHARS = /[A-Za-z0-9_.-]+/g;
/** After a name: an optional closing quote, the separator, and the value (quoted values are capped so an unclosed quote costs one bounded scan). */
const AFTER_NAME = /(["']?[ \t]*[=:][ \t]*)("[^"\n]{0,4096}"|'[^'\n]{0,4096}'|[^\s"',;]+)/y;

/**
 * `NAME=value` / `NAME: value` where the name says secret (env lines, flags, JSON, YAML). With a
 * colon, only names that look like keys (quoted, upper case, or with _ or -) or a line's first
 * word count, so prose such as "no secrets: run the tests" is left alone.
 *
 * A scanner rather than one regex: the regex form backtracked through every name character for
 * every possible secret word, which is quadratic on a long run such as a pasted minified file.
 * Here each name-character run is found once, tested once, and the value after it read once.
 */
function maskNamedValues(text: string): { text: string; count: number } {
  let out = '';
  let last = 0;
  let count = 0;
  NAME_CHARS.lastIndex = 0;
  for (let m = NAME_CHARS.exec(text); m; m = NAME_CHARS.exec(text)) {
    const name = m[0];
    const end = m.index + name.length;
    if (!SECRET_NAME.test(name)) continue;
    AFTER_NAME.lastIndex = end;
    const after = AFTER_NAME.exec(text);
    if (!after) continue;
    const [, sep, value] = after as unknown as [string, string, string];
    // Already masked by a rule above (`***`, `[jwt ***]`, `[private key masked]`).
    if (/^["']?(\*{3}|\[)/.test(value)) continue;
    const quoted = m.index > 0 && (text[m.index - 1] === '"' || text[m.index - 1] === "'");
    const start = quoted ? m.index - 1 : m.index;
    const before = start > 0 ? text[start - 1] : '';
    const keyLike = quoted || sep.includes('=') || /[_-]/.test(name) || name === name.toUpperCase() || before === '' || before === '\n';
    if (!keyLike) continue;
    out += text.slice(last, end) + sep + MASK;
    last = end + after[0].length;
    NAME_CHARS.lastIndex = last;
    count++;
  }
  return { text: out + text.slice(last), count };
}

/**
 * Home directories: this user's, and any other /Users/<name>, /home/<name> or C:\Users\<name>.
 * A Windows path is matched whatever the case of "Users" (Windows ignores it) and with either
 * separator; the separator after the name stays as it was, so `C:\Users\me\app` masks to `~\app`.
 */
function homeRules(): Rule[] {
  const rules: Rule[] = [];
  let home = '';
  try {
    home = os.homedir();
  } catch {
    // No home: the generic rules below still apply.
  }
  if (home && home.length > 1) rules.push([new RegExp(home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), '~']);
  // Before the POSIX rule, so `C:/Users/me/app` is `~/app` rather than `C:~/app`.
  rules.push([/\b[A-Za-z]:[\\/]Users[\\/][^\\/\s]+/gi, '~']);
  rules.push([/\/(Users|home)\/[A-Za-z0-9._-]+(?=\/|\b)/g, '~']);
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
  for (const rule of [...RULES, ...homeRules()]) {
    if (typeof rule === 'function') {
      const r = rule(out);
      out = r.text;
      count += r.count;
      continue;
    }
    const [re, to] = rule;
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

/**
 * Cut `text` to at most `max` characters before masking, so a pasted megabyte costs no more
 * than the brief can keep (`max` is far above the brief's own cap). The cut goes back to the
 * last whitespace in the second half of the window, or else to the last character no secret
 * format uses inside a token, so it never leaves the front half of a key, token or URL password
 * for the rules to miss. What can span whitespace is still safe when cut: a PEM block masks to
 * the end of the text when its END line is gone, and `NAME = value` or `Authorization:` lose
 * their value along with it.
 */
export function capForMasking(text: string, max: number): { text: string; cut: boolean } {
  if (text.length <= max) return { text, cut: false };
  const head = text.slice(0, max);
  for (const boundary of [/\s/, /[^A-Za-z0-9_.~+/=:@%-]/]) {
    for (let i = head.length - 1; i >= max / 2; i--) if (boundary.test(head[i]!)) return { text: head.slice(0, i), cut: true };
  }
  // One run of token characters across the whole second half: not a key format (each has a
  // prefix that would be masked with the whole run), so the plain cut is as good as any.
  return { text: head, cut: true };
}
