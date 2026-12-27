const MASK = "****";

/**
 * Credentials in text, by their format or by where they stand. Each pattern names the part to
 * hide `secret`, so the text around it stays readable. Best effort: a password typed on its own
 * looks like any other word.
 */
const PATTERNS: ReadonlyArray<RegExp> = [
  /-----BEGIN[ A-Z0-9_-]{0,100}PRIVATE KEY(?: BLOCK)?-----(?<secret>[\s\S]+?)(?:-----END|$)/g,
  /\b(?<secret>eyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10,})/g,
  // Keys and tokens that providers give a fixed start.
  /\b(?<secret>(?:sk|pk|rk)[-_](?:live_|test_|prod_|ant-|proj-|or-)?[A-Za-z0-9][\w-]{19,})/g,
  /\b(?<secret>(?:gh[oprsu]_|github_pat_|glpat-|xox[abeoprs]-|xapp-|npm_|pypi-|hf_|gsk_|xai-|pplx-|lin_api_|tskey-|do[opr]_v1_|shp(?:at|ca|pa|ss)_|whsec_|sq0(?:atp|csp)-|sbp_|sb_secret_|pscale_|ntn_|dckr_pat_|GOCSPX-|AGE-SECRET-KEY-1|ops_eyJ|hv[bs]\.|SG\.)[\w.-]{16,})/g,
  /\b(?<secret>(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[\w-]{35}|fc-[0-9a-f]{32}|re_[A-Za-z0-9]{8,}_[A-Za-z0-9]{16,}|[0-9]{8,10}:AA[\w-]{33})/g,
  /\b(?:hooks\.slack\.com\/services|discord(?:app)?\.com\/api\/webhooks)\/(?<secret>[\w/-]{20,})/g,
  /\bbearer\s+(?<secret>(?=[^\s"']*\d)[\w.~+/=-]{12,})/gi,
  /\bauthorization["']?\s*[:=]\s*["']?(?:basic|token)\s+(?<secret>[\w.~+/=-]{8,})/gi,
  /\bcookie["']?\s*:\s*["']?(?<secret>[^\r\n"']{8,})/gi,
  // user:password@host
  /:\/\/[^\s:/@"']{0,200}:(?<secret>[^\s@/"']{1,500})@/g,
  // DB_PASSWORD=..., "apiKey": "...", --token ..., also escaped inside JSON
  /(?:passw(?:or)?d|passphrase|secret|token|api[_-]?key|private[_-]?key|access[_-]?key|secret[_-]?key|credential)s?\\?["'\]]?\s{0,4}(?::=|=>|[=:])\s{0,4}\\?(?<secret>"[^"\\\n]{4,}|'[^'\n]{4,}|[^\s"'\\`,;)&}]{6,})/gi,
  /(?:^|\s)--?(?:password|passwd|passphrase|pass|token|api-?key|secret)\s{1,4}(?<secret>"[^"\n]+"|'[^'\n]+'|[^\s"'-][^\s"']*)/gi,
  /\bsshpass\s+-p\s*(?<secret>"[^"\n]+"|'[^'\n]+'|[^\s"']+)/g,
  /\bcurl\b[^\n]{0,500}?\s(?:-u|--user)[ =]\s*["']?[^\s:"']{1,200}:(?<secret>[^\s"']+)/g,
  /\b(?:echo|printf)\s+(?:-n\s+)?(?<secret>"[^"\n]+"|'[^'\n]+'|[^\s"'|]+)\s*\|\s*sudo\b/g,
];

// `$TOKEN`, `$(cat file)`, `<password>` and `{{ token }}` name a secret without holding it.
const STANDS_FOR_A_SECRET = /^["']?(?:\$|<|\{\{|%|\*{3})/;

/** `text` with the credentials it holds replaced by `****`. */
export function redactSecrets(text: string): string {
  let result = text;
  for (const pattern of PATTERNS) {
    result = result.replace(pattern, (...found) => {
      const match = String(found[0]);
      const secret = (found.at(-1) as { readonly secret?: string }).secret;
      if (secret === undefined || STANDS_FOR_A_SECRET.test(secret)) return match;
      const at = match.lastIndexOf(secret);
      return match.slice(0, at) + MASK + match.slice(at + secret.length);
    });
  }
  return result;
}

const SECRET_KEY =
  /passw(?:or)?d|passphrase|secret(?!Ref)|token$|api[_-]?key|private[_-]?key|credential|authorization|cookie/i;

/** The text in a tool call's input, in order, without the values that its keys call secret. */
export function readableToolInput(input: unknown, limit: number): string {
  const parts: string[] = [];
  let left = limit;
  const visit = (value: unknown, depth: number): void => {
    if (left <= 0 || depth > 6) return;
    if (typeof value === "string" || typeof value === "number") {
      const part = String(value).slice(0, left);
      if (part.trim() === "") return;
      parts.push(part);
      left -= part.length + 1;
    } else if (Array.isArray(value)) {
      for (const entry of value) visit(entry, depth + 1);
    } else if (typeof value === "object" && value !== null) {
      for (const [key, entry] of Object.entries(value)) {
        if (SECRET_KEY.test(key) && typeof entry !== "object") parts.push(MASK);
        else visit(entry, depth + 1);
      }
    }
  };
  visit(input, 0);
  return parts.join(" ");
}
