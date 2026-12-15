/**
 * fixer.mjs — the fixer conduct scan (rule `fix.*`): only the lines a change ADDS are judged.
 * Mechanism adopted from cursor/plugins cursor-team-kit `deslop` (MIT), restated.
 *
 *   fix.symptom-pattern    (error)  a shortcut that makes a check stop complaining without fixing the cause
 *   fix.defensive-fallback (warn)   `|| {}` / `|| []` / `?? {}` on the right of a member access, a promise
 *                                   `.catch` that swallows: a judgment call, never a veto
 *   fix.narrative-comment  (warn)   comments that narrate the change, or commented-out code
 *   fix.deep-nesting       (warn)   nesting depth > 3 inside an added function
 *
 *   isTestFile(file)                     test, spec and story-like test paths
 *   scanFixer({ file, text, added })     [{ line, rule, severity, message, fix, snippet }]
 *                                        `added` = [{ line, text }] from changed-lines.mjs; `hunks` (optional)
 *                                        lets a catch emptied by deleting its handler line count as touched
 *
 * Prose files (.md, .txt) are never judged: a doc that names a banned phrase is not a shortcut.
 */
import { mask } from "./util.mjs";

const TEST_FILE = /(?:^|\/)(?:tests?|__tests__|specs?)\/|\.(?:test|spec|stories)\.[cm]?[jt]sx?$|(^|\/)test_[^/]*\.py$|_test\.py$|\.features?$|(^|\/)conftest\.py$/;
/** A file that imports a browser test runner: `setTimeout` / `sleep` there is a clock wait, not a timer under test. */
const BROWSER_RUNNER = /["'](?:@playwright\/test|playwright|@playwright(?:\/[^"']*)?|cypress(?:\/[^"']*)?)["']/;
const PROSE = /\.(?:md|markdown|mdx|txt|rst)$/i;

export const isTestFile = (file) => TEST_FILE.test(file);

const FIX = {
  catch: "handle the error where it can be acted on (report it, show a recovery, or let it bubble); never swallow it",
  fallback: "fine on a genuinely optional value; when the value is required, read it and fail loudly instead of defaulting it",
  swallowed: "handle the rejection (report it or let it bubble) when the caller needs to know; a swallowed rejection hides the failure",
  bypass: "fix the type or the lint finding; when the suppression is truly needed, add `-- <reason>` naming it",
  weaken: "make the test pass for the reason the example gives; never skip, focus or rewrite the assertion to get green",
  sleep: "wait on the state the test asserts (a locator, a response), never on a clock",
  snapshots: "review each snapshot change against the acceptance example; a blanket update hides the regression",
  assert: "decide once: the value is required (then no `!`-then-return dance) or optional (then branch on it)",
  narrative: "delete the comment or describe the code's present behaviour; the diff history is in git",
  commented: "delete the dead code; git keeps it",
  nesting: "return early and extract the inner branch into a named function",
};

const stripStrings = (text) => text.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""');
const LOG_ONLY = /^(?:\s*console\.[\w]+\s*\((?:[^()]|\([^()]*\))*\)\s*;?\s*)+$/;
const PROMISE_SWALLOW = /\.catch\s*\(\s*(?:async\s*)?(?:\([^)]*\)|[\w$]+)?\s*=>\s*(?:\{\s*\}|null|undefined)\s*\)/;
const PROMISE_LOG = /\.catch\s*\(\s*(?:async\s*)?(?:\([^)]*\)|[\w$]+)\s*=>\s*console\.[\w.]+\([^)]*\)\s*\)/;
const SNAPSHOTS = /--update-snapshots?|\bvitest\b[^\n]*\s-u\b|\bjest\b[^\n]*--update\b/;
const ASSERTED = (name) => new RegExp(`(^|[^\\w$.])${name.replace(/\./g, "\\.")}!|\\b${name.replace(/\./g, "\\\\.")}\\s*=\\s*[^;]*!\\s*(?:;|$)`);
const CLOCK_WAIT = /\bwaitForTimeout\s*\(/;
const CLOCK_WAIT_BROWSER = /\bsetTimeout\s*\(|\.\s*sleep\s*\(|\bawait\s+sleep\s*\(|\btime\.sleep\s*\(/;

/** `isComment(line, col)`: true when column `col` (0-based) of line `line` (1-based) is a written comment character. */
function commentView(text) {
  const raw = text.split("\n");
  const noComments = mask(text).split("\n");
  return {
    isComment(line, col) {
      const r = raw[line - 1] ?? "";
      return r[col] !== undefined && r[col] !== " " && (noComments[line - 1] ?? "")[col] === " ";
    },
  };
}

const rules = [
  {
    id: "fix.symptom-pattern",
    severity: "error",
    scan({ file, text, added, hunks = [], isTest, browserTest }) {
      if (PROSE.test(file)) return [];
      const out = [];
      const addedLines = new Set(added.map((l) => l.line));
      const structure = mask(text, { strings: true });
      const codeLines = structure.split("\n");
      const { isComment } = commentView(text);
      let previous = null;
      for (const { line, text: raw } of added) {
        const code = codeLines[line - 1] ?? "";
        const shown = raw.trim().slice(0, 60);
        if (isTest && /\.(?:skip|fixme|only)\s*\(/.test(code)) out.push({ line, message: `weakened test (${shown})`, fix: FIX.weaken });
        if (isTest && (CLOCK_WAIT.test(code) || (browserTest && CLOCK_WAIT_BROWSER.test(code)))) out.push({ line, message: "a clock wait inside a test", fix: FIX.sleep });
        if (isTest && /\btime\.sleep\s*\(/.test(code)) out.push({ line, message: "a clock wait inside a test (time.sleep)", fix: FIX.sleep });
        if (/\bas any\b|\bas unknown as\b/.test(code)) out.push({ line, message: "type bypass (as any / as unknown as)", fix: FIX.bypass });
        // type suppressions count only inside a comment (a string that names them is data); bare means no description
        for (const m of raw.matchAll(/@ts-(?:ignore|expect-error)\b/g)) {
          // bare means no description: nothing follows but the comment's end (`*/`, `-->`, a JSX `{/* … */}` brace)
          if (isComment(line, m.index) && /^\s*:?\s*(?:\*\/|-->)?\s*\}?\s*$/.test(raw.slice(m.index + m[0].length))) {
            out.push({ line, message: `${m[0]} without a description`, fix: FIX.bypass });
          }
        }
        const disable = /eslint-disable(?:-next-line|-line)?\b(.*)$/.exec(raw);
        if (disable && isComment(line, disable.index) && !disable[1].includes("--")) out.push({ line, message: "eslint-disable without a description", fix: FIX.bypass });
        if (/^\s*except[^:]*:\s*pass\s*$/.test(code) || (/^\s*pass\s*$/.test(code) && previous !== null && /^\s*except[^:]*:\s*$/.test(previous))) {
          out.push({ line, message: "swallowed exception (except: pass)", fix: FIX.catch });
        }
        if (PROMISE_LOG.test(code)) out.push({ line, message: "swallowed promise rejection (.catch that only logs)", fix: FIX.catch });
        const guard = /^\s*if\s*\(\s*!\s*([\w$.]+)\s*\)\s*(?:return|throw|continue)/.exec(code);
        if (guard) {
          // `x!` anywhere before, or `const x = …!;` (the value is asserted, then immediately doubted)
          const asserted = ASSERTED(guard[1].replace(/\.$/, ""));
          const before = added.filter((l) => l.line < line && l.line >= line - 5).some((l) => asserted.test(codeLines[l.line - 1] ?? ""));
          if (before) out.push({ line, message: "`if (!x) return` right after a non-null assertion on x", fix: FIX.assert });
        }
        // the snapshot flag is a string on a command line, so comments are masked but strings kept
        if (SNAPSHOTS.test(maskLine(text, line))) out.push({ line, message: "blanket snapshot update (--update-snapshots / -u / --update)", fix: FIX.snapshots });
        previous = code;
      }
      // A catch block whose body is empty or only console.*: judged on the whole file, reported when the change
      // touched it — its line was added, or lines were deleted inside its body (the handler removed).
      for (const m of structure.matchAll(/\bcatch\s*(?:\([^)]*\))?\s*\{/g)) {
        const line = structure.slice(0, m.index).split("\n").length;
        let depth = 0;
        let end = -1;
        for (let i = m.index + m[0].length - 1; i < structure.length; i++) {
          if (structure[i] === "{") depth++;
          else if (structure[i] === "}" && --depth === 0) {
            end = i;
            break;
          }
        }
        const body = structure.slice(m.index + m[0].length, end === -1 ? undefined : end);
        if (!/^\s*$/.test(body) && !LOG_ONLY.test(body)) continue;
        // a body that is only a comment ("best effort: private mode throws") is a deliberate swallow
        if (/\/[/*]/.test(text.slice(m.index + m[0].length, end === -1 ? undefined : end))) continue;
        const closeLine = structure.slice(0, end === -1 ? structure.length : end).split("\n").length;
        // a pure-deletion hunk sits after its newStart line: the handler lines were between the catch line and the closing brace
        const emptied = hunks.some((h) => h.newCount === 0 && h.newStart >= line && h.newStart < closeLine);
        if (addedLines.has(line) || emptied) out.push({ line, message: "swallowed error (catch body empty or only console.*)", fix: FIX.catch });
      }
      return out;
    },
  },
  {
    id: "fix.defensive-fallback",
    severity: "warn",
    scan({ added }) {
      return added.flatMap(({ line, text }) => {
        const code = stripStrings(text);
        if (/\.\w[\w.]*\s*(?:\|\|\s*\{\s*\}|\|\|\s*\[\s*\]|\?\?\s*\{\s*\})/.test(code)) {
          return [{ line, message: "defensive fallback on a member access (|| {} / || [] / ?? {}): a judgment call, fine on a genuinely optional value, a symptom fix when it hides a required one", fix: FIX.fallback }];
        }
        if (PROMISE_SWALLOW.test(code)) return [{ line, message: "swallowed promise rejection (.catch(() => {})): a judgment call, fine for fire-and-forget, a symptom fix when the caller needs to know", fix: FIX.swallowed }];
        return [];
      });
    },
  },
  {
    id: "fix.narrative-comment",
    severity: "warn",
    scan({ file, added }) {
      if (PROSE.test(file)) return [];
      const out = [];
      for (const { line, text } of added) {
        const m = /^\s*(\/\/+|\/\*+|\*|#|<!--|%)\s*(.*?)\s*(?:\*\/|-->)?\s*$/.exec(text);
        if (!m) continue;
        const body = m[2];
        if (/^(?:added|fixed|removed|new|changed|updated|deleted)\b(?!\s+(?:to|in)\b)/i.test(body)) {
          out.push({ line, message: "comment narrates the change", fix: FIX.narrative });
          continue;
        }
        if (m[1] === "#" || m[1] === "%") continue;
        if (/\b(?:const|let|var|import|export|return|await|throw|if|for|while|function|class|else|try|switch)\b.*[;{}]$|^\w[\w.]*\([^)]*\);\s*$|^\w[\w.[\]]*\s*=\s*[^=].*;$/.test(body)) out.push({ line, message: "commented-out code", fix: FIX.commented });
      }
      return out;
    },
  },
  {
    id: "fix.deep-nesting",
    severity: "warn",
    scan({ text, added }) {
      const out = [];
      const addedLines = new Set(added.map((l) => l.line));
      // regex quantifiers (`{2,3}`) are not braces
      const structure = mask(text, { strings: true }).replace(/\{\d+(?:,\d*)?\}/g, "");
      const lineOf = (index) => structure.slice(0, index).split("\n").length;
      for (const m of structure.matchAll(/\bfunction\b[\w$\s]*\(|=>\s*\{/g)) {
        const line = lineOf(m.index);
        if (!addedLines.has(line)) continue;
        // the body brace: the `{` of `=> {`, else the first `{` after the parameter list's closing `)` (defaults may hold braces)
        let open = -1;
        if (m[0].endsWith("{")) open = m.index + m[0].length - 1;
        else {
          const params = structure.indexOf("(", m.index);
          let parens = 0;
          for (let i = params; i < structure.length && open === -1; i++) {
            if (structure[i] === "(") parens++;
            else if (structure[i] === ")" && --parens === 0) open = structure.indexOf("{", i);
          }
        }
        if (open === -1) continue;
        // only control-flow blocks nest (a `{` after `)`, `else`, `try`, `finally`, `do`); object literals do not
        const control = (i) => /(?:\)|\belse|\btry|\bfinally|\bdo)\s*$/.test(structure.slice(Math.max(0, i - 12), i));
        const stack = [];
        let max = 0;
        for (let i = open; i < structure.length; i++) {
          if (structure[i] === "{") {
            stack.push(i > open && control(i));
            max = Math.max(max, stack.filter(Boolean).length);
          } else if (structure[i] === "}") {
            stack.pop();
            if (stack.length === 0) break;
          }
        }
        if (max > 3) out.push({ line, message: `nesting depth ${max} inside an added function (> 3)`, fix: FIX.nesting });
      }
      return out;
    },
  },
];

/** The line with comments blanked and strings kept (a flag inside a command string must still be seen). */
function maskLine(text, line) {
  return mask(text).split("\n")[line - 1] ?? "";
}

/**
 * The fix.* findings of one file: scanFixer({ file, text, added, hunks? }) -> [{ line, rule, severity, message, fix, snippet }],
 * sorted by line then rule. `added` are the file's `+` lines against the base (an empty list: nothing is judged).
 */
export function scanFixer({ file, text, added, hunks = [] }) {
  const isTest = isTestFile(file);
  const browserTest = isTest && BROWSER_RUNNER.test(text);
  const lines = text.split("\n");
  return rules
    .flatMap((rule) => rule.scan({ file, text, added, hunks, isTest, browserTest }).map((f) => ({ ...f, rule: rule.id, severity: rule.severity, snippet: (lines[f.line - 1] ?? "").trim().slice(0, 160) })))
    .sort((a, b) => a.line - b.line || a.rule.localeCompare(b.rule));
}
