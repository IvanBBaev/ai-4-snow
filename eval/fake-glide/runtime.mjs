// The fake Glide runtime: evaluates a posted background script (whatever the
// wrapper produced) in a fresh Node `vm` context per run, over one Database that
// keeps its state across runs, and renders the Scripts - Background answer page.
//
// Rhino in the global scope evaluates ES5 ("Script ES Level: 0"), so a script
// that does not parse as ES5 is a compilation error, and the ES2015+ built-ins
// (Array.prototype.includes, Object.assign, Map, ...) are removed from the context.
// Clock and Math.random are fixed, so every run is deterministic.
// Test infrastructure only: never shipped (not in package.json "files").

import { readFileSync } from "node:fs";
import vm from "node:vm";
import { parse } from "../../vendor/acorn/acorn.mjs";
import { Database, formatTime, hashId, toValue } from "./db.mjs";
import { createGlideApi } from "./glide.mjs";

export const DEFAULT_SEED_FILE = new URL("./seed.json", import.meta.url);
export const PRINT_PREFIX = "*** Script: ";
export const DEFAULT_NOW = Date.parse("2026-01-02T03:04:05Z");

/** The seed (JSON) of a fake instance; the default is eval/fake-glide/seed.json. */
export function loadSeed(file = DEFAULT_SEED_FILE) {
  return JSON.parse(readFileSync(file, "utf8"));
}

// Runs once in each fresh context, before the script. ES5 itself, so it runs
// before the built-ins it removes are gone. Stacks keep only the script's frames
// ("at script:<line>"), so no host path leaks into a result and runs stay identical.
const SETUP = `(function (global, now, es5Only, check) {
  Error.prepareStackTrace = function (error, frames) {
    var out = [String(error)];
    for (var i = 0; i < frames.length; i++) {
      if (frames[i].getFileName() === 'script' || frames[i].isEval()) { out.push('    at script:' + frames[i].getLineNumber()); }
    }
    return out.join('\\n');
  };
  Object.defineProperty(Error.prototype, 'lineNumber', { configurable: true, get: function () {
    var m = /\\bscript:(\\d+)/.exec(String(this.stack || ''));
    return m ? Number(m[1]) : 0;
  } });
  // The wrapper compiles the script's text (B-279): its syntax is checked as Rhino's global scope
  // would, with the line the platform reports. The wrapper's eval stays the real one.
  var RealFunction = Function;
  var CheckedFunction = function Function() {
    var body = arguments.length ? String(arguments[arguments.length - 1]) : '';
    var problem = check(body);
    if (problem) {
      var error = new SyntaxError(problem.message);
      Object.defineProperty(error, 'lineNumber', { value: problem.line, configurable: true });
      throw error;
    }
    return RealFunction.apply(this, arguments);
  };
  CheckedFunction.prototype = RealFunction.prototype;
  global.Function = CheckedFunction;
  var seed = 42;
  Math.random = function () { seed = seed * 16807 % 2147483647; return (seed - 1) / 2147483646; };
  var RealDate = Date, construct = Reflect.construct;
  var FakeDate = function Date() {
    if (!(this instanceof FakeDate)) { return new RealDate(now).toString(); }
    return construct(RealDate, arguments.length ? arguments : [now], FakeDate);
  };
  FakeDate.prototype = RealDate.prototype;
  FakeDate.UTC = RealDate.UTC;
  FakeDate.parse = RealDate.parse;
  FakeDate.now = function () { return now; };
  Object.defineProperty(RealDate.prototype, 'constructor', { value: FakeDate, writable: true, configurable: true });
  global.Date = FakeDate;
  if (!es5Only) { return; }
  var drop = {
    Object: ['assign', 'entries', 'values', 'fromEntries', 'is', 'setPrototypeOf', 'getOwnPropertySymbols', 'getOwnPropertyDescriptors', 'groupBy', 'hasOwn'],
    Array: ['from', 'of'],
    'Array.prototype': ['includes', 'find', 'findIndex', 'findLast', 'findLastIndex', 'fill', 'copyWithin', 'entries', 'keys', 'values', 'flat', 'flatMap', 'at', 'toReversed', 'toSorted', 'toSpliced', 'with'],
    String: ['fromCodePoint', 'raw'],
    'String.prototype': ['includes', 'startsWith', 'endsWith', 'repeat', 'padStart', 'padEnd', 'codePointAt', 'normalize', 'trimStart', 'trimEnd', 'trimLeft', 'trimRight', 'at', 'replaceAll', 'matchAll', 'isWellFormed', 'toWellFormed'],
    Number: ['isInteger', 'isFinite', 'isNaN', 'isSafeInteger', 'parseFloat', 'parseInt', 'EPSILON', 'MAX_SAFE_INTEGER', 'MIN_SAFE_INTEGER'],
    Math: ['trunc', 'sign', 'cbrt', 'log10', 'log2', 'log1p', 'expm1', 'hypot', 'fround', 'imul', 'clz32', 'sinh', 'cosh', 'tanh', 'asinh', 'acosh', 'atanh']
  };
  for (var owner in drop) {
    var path = owner.split('.'), target = global;
    for (var i = 0; i < path.length; i++) { target = target[path[i]]; }
    for (var j = 0; j < drop[owner].length; j++) { delete target[drop[owner][j]]; }
  }
  var globals = ['Promise', 'Map', 'Set', 'WeakMap', 'WeakSet', 'WeakRef', 'FinalizationRegistry', 'Symbol', 'Proxy', 'Reflect', 'BigInt', 'BigInt64Array', 'BigUint64Array', 'Atomics', 'SharedArrayBuffer', 'Intl', 'globalThis', 'queueMicrotask', 'structuredClone', 'AggregateError', 'Iterator'];
  for (var k = 0; k < globals.length; k++) { delete global[globals[k]]; }
})`;

/**
 * A fake instance. Options: `seed` (default seed.json), `now` (epoch ms of the
 * fixed clock), `timeoutMs` (a run that takes longer is stopped), `es5Builtins`
 * (false keeps the ES2015+ built-ins), `ecmaVersion` (the syntax that compiles; default 5, as
 * Rhino's global scope; 2021 plays an instance whose global scope accepts ES2021, B-613),
 * `glideQuery` (true adds GlideQuery's writes, B-029; by default there is no GlideQuery).
 */
export function createRuntime({ seed = loadSeed(), now = DEFAULT_NOW, timeoutMs = 5000, es5Builtins = true, ecmaVersion = 5, glideQuery = false } = {}) {
  const db = new Database(seed, { now });
  const runs = [];
  // B-905: the next run's hang (hangAfter), the run that hangs now and its waiting POSTs, and a locked account.
  let hang = null;
  let hanging = null;
  let locked = false;

  /** Evaluates one posted script. Returns the printed lines and what went wrong, if anything. */
  function run(script, asUserName, options = {}) {
    const runUser = db.user;
    if (asUserName) db.user = userNamed(asUserName);
    try {
      return evaluate(script, options);
    } finally {
      db.user = runUser;
    }
  }

  function evaluate(script, { rollback = false, outOfBand = false } = {}) {
    db.run += 1;
    const started = formatTime(db.now);
    const firstWrite = db.writes.length;
    const result = { run: db.run, lines: [], warnings: [] };
    db.unmodelled = undefined;
    if (hang) {
      db.haltAt = firstWrite + hang.after;
      hang = null;
    }
    if (rollback) db.openContext(hashId("rollback", result.run));
    const finish = () => {
      const hung = db.halted;
      db.haltAt = undefined;
      db.halted = false;
      db.closeContext();
      result.writes = db.writes.slice(firstWrite);
      // B-972: a script that catches the throw of a write the fake does not model must not end as a clean run.
      if (db.unmodelled) result.error ??= { message: db.unmodelled };
      if (hung) {
        // Its page does not come back: what it printed and threw after its point is lost with it.
        result.hung = true;
        result.lines = [];
        delete result.error;
      }
      result.output = result.lines.join("\n");
      // B-028, B-905: the execution-history row of every POST: the script as posted (the CLI's trailer in it), its
      // result, start and end, and a rollback context when the run recorded for rollback (PF-a-16, PF-a-26).
      const history = db.place("sys_script_execution_history", {
        sys_id: hashId("history", result.run),
        script,
        result: hung ? "" : outputLines(result, script).join("\n"),
        started,
        finished: hung ? "" : formatTime(db.now),
        executed_by: db.user.user_name,
        rollback_context: rollback ? hashId("rollback", result.run) : "",
        state: hung ? "running" : "complete",
      });
      result.history = history.sys_id;
      runs.push({ run: result.run, script, ...(outOfBand ? { outOfBand: true } : {}) });
      if (hung) hanging = { history: history.sys_id, waiters: [] };
      return result;
    };
    try {
      parse(script, { ecmaVersion, allowReserved: ecmaVersion === 5 ? "never" : true, sourceType: "script", locations: true });
    } catch (error) {
      result.compileError = { message: String(error.message).replace(/ \(\d+:\d+\)$/, ""), line: error.loc?.line ?? 1 };
      return finish();
    }
    const context = vm.createContext({});
    const check = (body) => {
      try {
        parse(`(function (A4S) {${body}\n})`, { ecmaVersion, allowReserved: ecmaVersion === 5 ? "never" : true, sourceType: "script", locations: true });
        return null;
      } catch (error) {
        return { message: String(error.message).replace(/ \(\d+:\d+\)$/, ""), line: error.loc?.line ?? 1 };
      }
    };
    vm.runInContext(SETUP, context)(vm.runInContext("this", context), db.now, es5Builtins, check);
    const realm = vm.runInContext("({ Error: Error, TypeError: TypeError, Array: Array })", context);
    const api = createGlideApi({ db, realm, warnings: result.warnings, print: (text) => result.lines.push(PRINT_PREFIX + text) });
    // GlideQuery's writes only where the runtime asks for them (B-029): by default the fake has no GlideQuery, as tests rely on.
    const { GlideQuery, ...rest } = api;
    Object.assign(context, glideQuery ? api : rest);
    try {
      new vm.Script(script, { filename: "script" }).runInContext(context, { timeout: timeoutMs });
    } catch (error) {
      if (error?.code === "ERR_SCRIPT_EXECUTION_TIMEOUT") result.timedOut = true;
      else {
        const line = Number(/\bscript:(\d+)/.exec(String(error?.stack ?? ""))?.[1] ?? 0);
        result.error = { message: String(error?.message ?? error), ...(line ? { line } : {}) };
      }
    }
    return finish();
  }

  // --- B-904: users, edits by others, rules, planned ids, the session's application and set, properties ---

  const userNamed = (name) => db.findBy("sys_user", "user_name", name) ?? { sys_id: hashId("user", name), user_name: name, name };
  const rowOf = (table, sysId) => {
    const row = db.findById(table, sysId);
    if (!row) throw new Error(`no ${table} row ${sysId}`);
    return row;
  };
  const values = (changes) => Object.fromEntries(Object.entries(changes).map(([field, value]) => [field, toValue(value)]));

  const api = {
    db,
    run: (script, options) => run(script, undefined, options),
    /** B-905: a script the run user's own account runs outside the CLI (the UI's Scripts - Background): no trailer of the CLI's. */
    runOutOfBand: (script) => run(script, undefined, { outOfBand: true }),
    /** The same instance with scripts running as another user (its own application and update set). */
    asUser: (userName) =>
      Object.assign(Object.create(api), {
        run: (script, options) => run(script, userName, options),
        runOutOfBand: (script) => run(script, userName, { outOfBand: true }),
        useApplication: (scope, options) => api.useApplication(scope, { user: userName, ...options }),
        useUpdateSet: (name, options) => api.useUpdateSet(name, { user: userName, ...options }),
      }),
    /**
     * B-905: the next run hangs at its first write past `writes`: that write and every later one do not happen, and its
     * POST waits for cancel(). The next run uses it up either way: one that writes `writes` times or fewer ends as usual.
     */
    hangAfter(writes = 0) {
      hang = { after: Math.max(0, Number(writes) || 0) };
    },
    /** B-905: cancels the run that hangs (cancel_my_transaction.do): its writes so far stay, and its history row is marked cancelled. */
    cancel() {
      if (!hanging) return false;
      const { history, waiters } = hanging;
      hanging = null;
      const row = db.tables.get("sys_script_execution_history")?.rows.find((other) => other.sys_id === history);
      if (row) Object.assign(row, { state: "cancelled", finished: formatTime(db.now) });
      for (const waiter of waiters) waiter();
      return true;
    },
    /** Calls `done` once the run that hangs is cancelled (at once when none hangs). */
    onCancel(done) {
      if (hanging) hanging.waiters.push(done);
      else done();
    },
    /** B-905: locks the run user's account (or unlocks it, false): every sign-in fails (loginPageAnswer). */
    lockAccount(on = true) {
      locked = Boolean(on);
    },
    get locked() {
      return locked;
    },
    /** B-905: restores the rollback context of a run that recorded for rollback; see Database.rollback. */
    rollback: (contextId) => db.rollback(contextId),
    /** Moves the instance's clock on (the execution history's retention reads it). */
    advanceClock(ms) {
      db.now += Number(ms);
    },
    /** Someone else's edit of a record between runs: a write by that user, no script, no rules. */
    editAsOtherUser(table, sysId, changes, { user = db.rows("sys_user").find((row) => row.user_name !== db.user.user_name)?.user_name } = {}) {
      return { ...db.edit(rowOf(table, sysId), values(changes), { user }) };
    },
    /** The run user's own account editing through the UI: no script, so no run and no history row. */
    editInUi: (table, sysId, changes) => ({ ...db.edit(rowOf(table, sysId), values(changes), { user: db.user.user_name, ui: true }) }),
    /**
     * A business rule: `{ table, when: "before" | "after", operation?, abortIf?, setFields?, name? }`. `operation` is one or
     * more of insert, update, delete (default insert and update). `abortIf` is an object of field values or a function of
     * the record's values: a before rule that matches aborts the operation. `setFields` set values before the write, or,
     * for an after rule, update the same record again.
     */
    seedRule(rule) {
      db.rules.push({ ...rule, operation: rule.operation === undefined ? undefined : [].concat(rule.operation) });
    },
    /** Puts a record on a planned id, as a test's setup (no write is logged). */
    placeRecord: (table, sysId, fieldValues = {}) => ({ ...db.place(table, { ...values(fieldValues), sys_id: sysId }) }),
    /** Selects the application (a scope name) of a user (default: the run user). */
    useApplication(scope, { user = db.user.user_name } = {}) {
      const row = db.findBy("sys_scope", "scope", scope);
      if (!row) throw new Error(`no application ${scope}`);
      db.session(user).application = row.sys_id;
    },
    /** Selects the update set (by name) that a user has current in its application (default: the run user). */
    useUpdateSet(name, { user = db.user.user_name } = {}) {
      const named = db.rows("sys_update_set").filter((set) => set.name === name);
      const row = named.find((set) => set.application === db.session(user).application) ?? named[0];
      if (!row) throw new Error(`no update set ${name}`);
      db.session(user).sets[row.application] = row.sys_id;
    },
    /** Sets a property, or removes it (undefined): the property is then absent. */
    setProperty(name, value) {
      if (value === undefined) delete db.properties[name];
      else db.properties[name] = toValue(value);
    },
    /** Makes the run user's read of a property fail (or readable again). */
    unreadable(name, on = true) {
      db.unreadable[on ? "add" : "delete"](name);
    },
    /** Every write so far: insert, update, delete, setProperty, event; each names its run. */
    get writes() {
      return db.writes;
    },
    /** Every evaluated script, in order: { run, script }. */
    get runs() {
      return runs;
    },
    /** Copies of the current rows of a table (and the tables that extend it). */
    rows(table) {
      return db.rows(table).map((row) => ({ ...row }));
    },
    property(name) {
      return db.properties[name] ?? null;
    },
  };
  return api;
}

function escapeHtml(text) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** The lines of a run's answer page, in order; its execution-history row keeps them as its result. */
function outputLines(result, script) {
  const lines = [];
  if (result.compileError) {
    lines.push(`Script compilation error: ${result.compileError.message} (null.null.script; line ${result.compileError.line})`, ...script.split("\n"));
  } else {
    lines.push(...result.lines);
    if (result.error)
      lines.push(`Evaluator: org.mozilla.javascript.EcmaError: ${result.error.message}${result.error.line ? ` (script; line ${result.error.line})` : ""}`);
    if (result.timedOut) lines.push("Evaluator: script execution stopped by the fake-glide time limit");
  }
  return lines;
}

/**
 * The Scripts - Background answer page for a run, in the shape the CLI reads
 * (src/page.ts) and the recorded fixtures have: the completion line and the execution
 * history link (the platform's status header), then the output in a <pre>, one line per
 * <BR/>. A compilation error is reported with the echoed script, as the platform does. The
 * platform's wording of compilation, runtime and timeout errors is unobserved: B-138 and B-140
 * record it on a PDI.
 */
export function renderScriptsPage(result, script) {
  const pre = outputLines(result, script)
    .map((line) => escapeHtml(line).replace(/\r?\n/g, "<BR/>"))
    .join("<BR/>");
  return (
    "<HTML><BODY>Script completed in scope global: script<HR/>" +
    `<a href="sys_script_execution_history.do?sys_id=${hashId("history", result.run)}">Script execution history</a>` +
    `<PRE>${pre}${pre ? "<BR/>" : ""}</PRE></BODY></HTML>`
  );
}

const HTML = { "content-type": "text/html;charset=UTF-8" };

/**
 * A fake-fetch answer for "POST sys.scripts.do" (test/support/fake-fetch.mjs): runs
 * the posted `script` form field on `runtime` and answers the rendered page. A run that
 * hangs (B-905) answers once it is cancelled, with its page and no line, as after a
 * cancelled transaction; an aborted request fails as fetch fails.
 */
export function scriptsPageAnswer(runtime) {
  return (call) => {
    const form = call.body instanceof URLSearchParams ? call.body : new URLSearchParams(String(call.body ?? ""));
    const script = form.get("script") ?? "";
    const rollback = form.get("record_for_rollback") === "on";
    const result = runtime.run(script, { rollback });
    const answer = (shown) => ({ status: 200, headers: HTML, body: renderScriptsPage(shown, script) });
    if (!result.hung) return answer(result);
    return new Promise((resolve, reject) => {
      if (call.signal?.aborted) return reject(call.signal.reason);
      call.signal?.addEventListener("abort", () => reject(call.signal.reason), { once: true });
      runtime.onCancel(() => resolve(answer({ run: result.run, lines: [] })));
    });
  };
}

/** The login page after a sign-in to a locked account (the shape of test/fixtures/synthetic/login-locked). */
const LOCKED_LOGIN_PAGE =
  '<html><body><form action="login.do" method="post" name="login">\n<div class="outputmsg_error">User account is locked. Contact your administrator.</div>\n' +
  '<input type="text" name="user_name">\n<input type="password" name="user_password">\n<input type="submit" value="Log in">\n</form></body></html>';

/** B-905: a fake-fetch answer for "POST login.do": a session, or the locked account's login page once runtime.lockAccount() ran. */
export function loginPageAnswer(runtime) {
  return () =>
    runtime.locked
      ? { status: 200, headers: HTML, body: LOCKED_LOGIN_PAGE }
      : { status: 302, body: "", headers: { "set-cookie": "JSESSIONID=fakeglide; Path=/; HttpOnly", location: "welcome.do" } };
}

/** B-905: a fake-fetch answer for "GET cancel_my_transaction.do": cancels the run that hangs, if any. */
export function cancelPageAnswer(runtime) {
  return () => {
    runtime.cancel();
    return { status: 200, headers: HTML, body: "<html><body></body></html>" };
  };
}
