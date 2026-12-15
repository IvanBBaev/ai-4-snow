// B-919 item 8 and AC 7: the runner's POST hooks and the trailer's story fields. Without hooks
// every request and outcome is today's; a test fill of each hook is called at its point (before
// the POST, once it is sent, every 500 ms while it is pending); the story fields stay empty until
// B-917, and the run, discover and probe trailers keep their bytes but for B-020's tag.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DATASETS } from "../../build/knowledge/extract.js";
import { discover } from "../../build/knowledge/discover.js";
import * as protocol from "../../build/protocol.js";
import { runExit, storyExit } from "../../build/cli.js";
import { EXIT } from "../../build/errors.js";
import { HookRefusal, probe, runScript, withExecutor } from "../../build/runner.js";
import { UiSession } from "../../build/session.js";
import { FORM, fakeFetch, nonceOf, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { keysetPage } from "../support/knowledge.mjs";
import { tempDir } from "../support/tmp.mjs";

const profile = { name: "dev", baseUrl: "https://example.service-now.com", user: "admin", password: "pw", protected: false, file: "" };
const TRAILER = "// ai-4-snow 1.2.3 run r1";
const POST = "POST sys.scripts.do";
const SESSION = ["POST login.do", "GET sys.scripts.do"];

/** Lets pending promise callbacks run (setImmediate is never mocked here). */
const settle = () => new Promise((resolve) => setImmediate(resolve));

/** A test that holds a request or a hook open fails within seconds if a change leaves it hanging. */
const HELD = { timeout: 10_000 };

const hangUntilAbort = (call) => new Promise((_resolve, reject) => call.signal.addEventListener("abort", () => reject(new Error("aborted"))));

/** An answer that, as a real transport does, refuses a request whose signal was aborted before it was sent. */
const unlessAborted = (build) => (call) => (call.signal.aborted ? Promise.reject(new Error("aborted")) : build(call));

/** A fake instance whose requests land in `events` beside the hooks' calls, so a test reads their order. */
function tracked(answers, events) {
  const instance = fakeFetch(answers);
  return {
    ...instance,
    fetchImpl: (url, init = {}) => {
      events.push(`${init.method ?? "GET"} ${new URL(url).pathname.slice(1)}`);
      return instance.fetchImpl(url, init);
    },
  };
}

/** Test fills of the three hooks: each logs its call into `events` (and its PostInfo into `infos`), then does what `fill` says. */
function logged(events, fill = {}) {
  const infos = [];
  const hooks = {
    beforePost: (post) => {
      events.push("beforePost");
      infos.push(["beforePost", post]);
      return fill.beforePost?.(post);
    },
    onPostSent: (post) => {
      events.push("onPostSent");
      infos.push(["onPostSent", post]);
    },
    pollStop: () => {
      events.push("pollStop");
      return fill.pollStop ? fill.pollStop() : false;
    },
  };
  return { hooks, infos };
}

/**
 * An answer that holds its request open: `reached` resolves once the request is at fetch,
 * `release(build)` answers it with an answer builder such as scriptResult(1), and an abort of
 * the session rejects it, as on a hung instance.
 */
function held() {
  let arrive;
  let answer;
  const reached = new Promise((resolve) => (arrive = resolve));
  const handler = (call) =>
    new Promise((resolve, reject) => {
      answer = (build) => resolve(build(call));
      call.signal.addEventListener("abort", () => reject(new Error("aborted")));
      arrive(call);
    });
  return { handler, reached, release: (build) => answer(build) };
}

// --- (a) without a fill nothing changes ---

/** The requests of a scenario with the run's random nonce masked, and its outcome without the duration. */
function trace(instance, result) {
  const requests = instance.calls.map(({ key, cookie, userAgent, body }) => {
    const form = body ? Object.fromEntries(body) : undefined;
    if (form?.script?.includes('"nonce":"')) form.script = form.script.replaceAll(nonceOf(form.script), "<nonce>");
    return { key, cookie, userAgent, form };
  });
  const { durationMs: _duration, ...outcome } = result;
  return { requests, outcome };
}

const SCENARIOS = {
  "a run": () => ({
    answers: scriptsBackground(scriptResult({ n: 1 }, ["hi"])),
    run: (fetchImpl, extra) => runScript(profile, "return {n: 1};", { rollback: true, trailer: TRAILER, fetchImpl, ...extra }),
  }),
  "a CSRF rejection": () => ({
    answers: scriptsBackground({ status: 403, body: "not authorized" }),
    run: (fetchImpl, extra) => runScript(profile, "return 1;", { trailer: TRAILER, fetchImpl, ...extra }),
  }),
  "a timed-out POST and its cancel": () => ({
    answers: scriptsBackground(hangUntilAbort, { "GET cancel_my_transaction.do": { body: "" } }),
    run: (fetchImpl, extra) => runScript(profile, "return 1;", { trailer: TRAILER, fetchImpl, timeoutMs: 30, ...extra }),
  }),
  "an interrupt during the POST": () => {
    const interrupt = new AbortController();
    const answer = (call) => {
      setTimeout(() => interrupt.abort(), 10);
      return hangUntilAbort(call);
    };
    return {
      answers: scriptsBackground(answer, { "GET cancel_my_transaction.do": { body: "" } }),
      run: (fetchImpl, extra) => runScript(profile, "return 1;", { trailer: TRAILER, fetchImpl, signal: interrupt.signal, ...extra }),
    };
  },
  "a probe": () => ({
    answers: scriptsBackground(undefined),
    run: (fetchImpl, extra) => probe(profile, { fetchImpl, ...extra }),
  }),
  "a capability probe": () => ({
    answers: scriptsBackground(scriptResult("1")),
    run: (fetchImpl, extra) => probe(profile, { script: "return '1';", trailer: TRAILER, fetchImpl, ...extra }),
  }),
  "two scripts in one session": () => ({
    answers: scriptsBackground([scriptResult(1), scriptResult(2)]),
    run: (fetchImpl, extra) =>
      withExecutor(profile, { fetchImpl, ...extra }, async (executor) => [
        await executor.exec("return 1;", { trailer: TRAILER }),
        await executor.exec("return 2;", { trailer: TRAILER }),
      ]),
  }),
};

test("without hooks, with an empty set and with no-op fills, every request and outcome is today's (AC 7)", async () => {
  for (const [label, scenario] of Object.entries(SCENARIOS)) {
    const asked = { beforePost: 0, onPostSent: 0, pollStop: 0 };
    const noop = {
      beforePost: () => void asked.beforePost++,
      onPostSent: () => void asked.onPostSent++,
      pollStop: () => (asked.pollStop++, false),
    };
    const traces = [];
    for (const extra of [{}, { postHooks: {} }, { postHooks: noop }]) {
      const { answers, run } = scenario();
      const instance = fakeFetch(answers);
      traces.push(trace(instance, await run(instance.fetchImpl, extra)));
    }
    assert.deepEqual(traces[1], traces[0], `${label}: an empty set of hooks`);
    assert.deepEqual(traces[2], traces[0], `${label}: no-op fills`);
    const posts = traces[0].requests.filter((request) => request.key === POST).length;
    assert.deepEqual(asked, { beforePost: posts, onPostSent: posts, pollStop: 0 }, `${label}: the fills were asked at each of its ${posts} POST(s)`);
  }
});

// --- (b) beforePost ---

test("beforePost is asked once, right before the POST reaches fetch, with the instance and the session clock's time", async () => {
  const events = [];
  const { hooks, infos } = logged(events);
  let clock = 1_000;
  const instance = tracked(scriptsBackground(scriptResult(1)), events);
  const result = await runScript(profile, "return 1;", { trailer: TRAILER, fetchImpl: instance.fetchImpl, now: () => clock++, postHooks: hooks });
  assert.deepEqual([result.ok, result.ran, result.result], [true, "yes", 1]);
  assert.deepEqual(events, [...SESSION, "beforePost", POST, "onPostSent", "GET logout.do"]);
  assert.deepEqual(infos, [
    ["beforePost", { instance: "dev", at: 1_000 }],
    ["onPostSent", { instance: "dev", at: 1_001 }],
  ]);
});

test("a beforePost that throws or rejects refuses the POST: nothing is sent, ran no, and its message is in the outcome", async () => {
  const fills = {
    "a throw": () => {
      throw new Error("story S1 is stopped");
    },
    "a rejection": async () => {
      throw new Error("story S1 is stopped");
    },
  };
  for (const [label, beforePost] of Object.entries(fills)) {
    const events = [];
    const instance = tracked(scriptsBackground(scriptResult(1)), events);
    const result = await runScript(profile, "return 1;", { trailer: TRAILER, fetchImpl: instance.fetchImpl, postHooks: logged(events, { beforePost }).hooks });
    assert.deepEqual(
      [result.ok, result.failure, result.ran, result.message],
      [false, "transport", "no", "refused before the POST: story S1 is stopped; the script did not run"],
      label,
    );
    assert.deepEqual(events, [...SESSION, "beforePost", "GET logout.do"], `${label}: no POST, no onPostSent, no poll`);
  }
});

test("a refused POST ends the session: the capability probe and a later script of a session send nothing more", async () => {
  const refuse = () => {
    throw new Error("another run holds the lock");
  };
  const probed = fakeFetch(scriptsBackground(scriptResult("1")));
  const result = await probe(profile, { script: "return '1';", trailer: TRAILER, fetchImpl: probed.fetchImpl, postHooks: { beforePost: refuse } });
  assert.deepEqual([result.ok, result.failure, result.ran, result.exec], [false, "transport", "no", undefined]);
  assert.match(result.message, /^refused before the POST: another run holds the lock; /);
  assert.deepEqual(probed.log(), [...SESSION, "GET logout.do"]);

  // FIX-080: the second POST is refused after the first was handed over, so what the session did is unknown.
  let asked = 0;
  const instance = fakeFetch(scriptsBackground([scriptResult(1), scriptResult(2), scriptResult(3)]));
  const beforePost = () => {
    if (asked++ === 1) refuse();
  };
  const outcome = await withExecutor(profile, { fetchImpl: instance.fetchImpl, postHooks: { beforePost } }, async (executor) => {
    for (const script of ["return 1;", "return 2;", "return 3;"]) await executor.exec(script, { trailer: TRAILER });
    return "all three ran";
  });
  assert.deepEqual([outcome.ok, outcome.failure, outcome.ran, outcome.cancel, asked], [false, "transport", "unknown", undefined, 2]);
  assert.match(
    outcome.message,
    /^refused before the POST: another run holds the lock; the next script was not sent, but an earlier one of the session was: the script may have run/,
  );
  assert.deepEqual(instance.log(), [...SESSION, POST, "GET logout.do"]);
});

test("a typed refusal keeps its failure and its reason: exit 3 before the first POST, with no script POST; ran unknown and exit 4 after one (FIX-080)", async () => {
  const rows = [
    [{ failure: "stopped" }, {}],
    [{ failure: "budget" }, {}],
    [{ failure: "never" }, {}],
    [{ failure: "frame", reason: "expired" }, { reason: "expired" }],
    [{ failure: "precondition", kind: "policy" }, { precondition: { kind: "policy", message: "story S1 says no" } }],
  ];
  for (const [refusal, detail] of rows) {
    const label = JSON.stringify(refusal);
    const refuse = async () => {
      throw new HookRefusal(refusal, "story S1 says no");
    };
    const instance = fakeFetch(scriptsBackground(scriptResult(1)));
    const result = await runScript(profile, "return 1;", { trailer: TRAILER, fetchImpl: instance.fetchImpl, postHooks: { beforePost: refuse } });
    const { reason, precondition } = result;
    assert.deepEqual([result.ok, result.failure, result.ran], [false, refusal.failure, "no"], label);
    assert.deepEqual({ ...(reason ? { reason } : {}), ...(precondition ? { precondition } : {}) }, detail, label);
    assert.equal(result.message, "refused before the POST: story S1 says no; the script did not run", label);
    assert.deepEqual([runExit(result), storyExit(result)], [EXIT.notSent, EXIT.notSent], label);
    assert.deepEqual(instance.log(), [...SESSION, "GET logout.do"], label);

    let asked = 0;
    const second = fakeFetch(scriptsBackground([scriptResult(1), scriptResult(2)]));
    const outcome = await withExecutor(
      profile,
      { fetchImpl: second.fetchImpl, postHooks: { beforePost: () => (asked++ === 0 ? undefined : refuse()) } },
      async (executor) => {
        await executor.exec("return 1;", { trailer: TRAILER });
        await executor.exec("return 2;", { trailer: TRAILER });
      },
    );
    assert.deepEqual([outcome.failure, outcome.ran, runExit(outcome), storyExit(outcome)], [refusal.failure, "unknown", EXIT.unknown, EXIT.unknown], label);
    assert.deepEqual(second.log(), [...SESSION, POST, "GET logout.do"], label);
  }
  // Only a proven "no" exits 3.
  assert.deepEqual([runExit({ ok: false, failure: "stopped" }), runExit({ ok: false, failure: "stopped", ran: "unknown" })], [EXIT.notRun, EXIT.unknown]);
  // An error that only looks like one is any other throw.
  const lookalike = () => {
    throw Object.assign(new Error("no"), { refusal: { failure: "stopped" } });
  };
  const plain = fakeFetch(scriptsBackground(scriptResult(1)));
  const result = await runScript(profile, "return 1;", { trailer: TRAILER, fetchImpl: plain.fetchImpl, postHooks: { beforePost: lookalike } });
  assert.deepEqual([result.failure, result.ran, runExit(result)], ["transport", "no", EXIT.notRun]);
});

test("the refusal after an earlier POST keeps the hook's own text, also one that says the script did not run (FIX-080)", async () => {
  let asked = 0;
  const beforePost = () => {
    if (asked++ === 1) throw new HookRefusal({ failure: "stopped" }, "story S1 is stopped; the script did not run");
  };
  const instance = fakeFetch(scriptsBackground([scriptResult(1), scriptResult(2)]));
  const outcome = await withExecutor(profile, { fetchImpl: instance.fetchImpl, postHooks: { beforePost } }, async (executor) => {
    for (const script of ["return 1;", "return 2;"]) await executor.exec(script, { trailer: TRAILER });
  });
  assert.equal(
    outcome.message,
    "refused before the POST: story S1 is stopped; the script did not run; the next script was not sent, but an earlier one of the session was: " +
      "the script may have run (partially); check its effects before re-running a write",
  );
});

test("a refusal ends the session's POSTs: a work that catches it gets it again, unasked, and its own value stands (FIX-080)", async () => {
  let asked = 0;
  const beforePost = () => {
    if (asked++ === 1) throw new HookRefusal({ failure: "stopped" }, "story S1 is stopped");
  };
  const instance = fakeFetch(scriptsBackground([scriptResult(1), scriptResult(2), scriptResult(3)]));
  const outcome = await withExecutor(profile, { fetchImpl: instance.fetchImpl, postHooks: { beforePost } }, async (executor) => {
    const seen = [];
    for (const script of ["return 1;", "return 2;", "return 3;"]) {
      seen.push(
        await executor.exec(script, { trailer: TRAILER }).then(
          (result) => result.result,
          () => "refused",
        ),
      );
    }
    return seen;
  });
  assert.deepEqual([outcome, asked], [{ ok: true, value: [1, "refused", "refused"] }, 2]);
  assert.deepEqual(instance.log(), [...SESSION, POST, "GET logout.do"]);
});

test("a hook that throws a value nothing can describe changes no more than any other throw (FIX-080)", HELD, async (t) => {
  const odd = {
    "no prototype": () => Object.create(null),
    "a message that is no text": () => Object.assign(new Error("x"), { code: "E1", message: undefined }),
  };
  for (const [label, value] of Object.entries(odd)) {
    for (const onPostSent of [
      () => {
        throw value();
      },
      async () => {
        throw value();
      },
    ]) {
      const instance = fakeFetch(scriptsBackground(scriptResult(1)));
      const result = await runScript(profile, "return 1;", { trailer: TRAILER, fetchImpl: instance.fetchImpl, postHooks: { onPostSent } });
      assert.deepEqual([result.ok, result.ran, result.warnings?.length], [true, "yes", 1], label);
      assert.deepEqual(instance.log(), [...SESSION, POST, "GET logout.do"], label);
    }
    const refused = fakeFetch(scriptsBackground(scriptResult(1)));
    const beforePost = () => {
      throw value();
    };
    const result = await runScript(profile, "return 1;", { trailer: TRAILER, fetchImpl: refused.fetchImpl, postHooks: { beforePost } });
    assert.deepEqual([result.failure, result.ran], ["transport", "no"], label);
  }
  t.mock.timers.enable({ apis: ["setInterval"] });
  const post = held();
  const instance = fakeFetch(scriptsBackground(post.handler, { "GET cancel_my_transaction.do": { body: "" } }));
  const pollStop = () => {
    throw Object.create(null);
  };
  const run = runScript(profile, "return 1;", { trailer: TRAILER, fetchImpl: instance.fetchImpl, postHooks: { pollStop } });
  await post.reached;
  t.mock.timers.tick(500);
  assert.match((await run).message, /^Interrupted during post \(the stop poll failed: an error without a message\)/);
});

test("beforePost never outlasts the session: an abort before or while it runs sends nothing, ran no, no cancel", HELD, async () => {
  const cases = {
    "--timeout while it runs": () => ({ extra: { timeoutMs: 50 }, beforePost: () => new Promise(() => {}), failure: "timeout" }),
    "an interrupt while it runs": () => {
      const interrupt = new AbortController();
      const beforePost = () => {
        setTimeout(() => interrupt.abort(), 10);
        return new Promise(() => {});
      };
      return { extra: { signal: interrupt.signal }, beforePost, failure: "interrupted" };
    },
    "an interrupt it raises itself": () => {
      const interrupt = new AbortController();
      const beforePost = () => {
        interrupt.abort();
        return new Promise(() => {});
      };
      return { extra: { signal: interrupt.signal }, beforePost, failure: "interrupted" };
    },
  };
  for (const [label, made] of Object.entries(cases)) {
    const { extra, beforePost, failure } = made();
    const events = [];
    const instance = tracked(scriptsBackground(scriptResult(1), { "GET cancel_my_transaction.do": { body: "" } }), events);
    const result = await runScript(profile, "return 1;", {
      trailer: TRAILER,
      fetchImpl: instance.fetchImpl,
      postHooks: logged(events, { beforePost }).hooks,
      ...extra,
    });
    assert.deepEqual([result.ok, result.failure, result.ran], [false, failure, "no"], label);
    assert.deepEqual(events, [...SESSION, "beforePost", "GET logout.do"], label);
  }
  // A session aborted before the script's exec does not ask the hook at all.
  const interrupt = new AbortController();
  const events = [];
  const instance = tracked(scriptsBackground(scriptResult(1)), events);
  const outcome = await withExecutor(profile, { fetchImpl: instance.fetchImpl, signal: interrupt.signal, postHooks: logged(events).hooks }, (executor) => {
    interrupt.abort();
    return executor.exec("return 1;", { trailer: TRAILER });
  });
  assert.deepEqual([outcome.ok, outcome.failure, outcome.ran], [false, "interrupted", "no"]);
  assert.deepEqual(events, [...SESSION, "GET logout.do"]);
});

// --- (c) onPostSent ---

test("onPostSent comes after the POST reached fetch and before its answer, once", HELD, async () => {
  const events = [];
  const post = held();
  const instance = tracked(scriptsBackground(post.handler), events);
  let settled = false;
  const run = runScript(profile, "return 1;", { trailer: TRAILER, fetchImpl: instance.fetchImpl, postHooks: { onPostSent: logged(events).hooks.onPostSent } });
  void run.finally(() => (settled = true));
  await post.reached;
  await settle();
  assert.deepEqual(events, [...SESSION, POST, "onPostSent"], "sent, then reported");
  assert.equal(settled, false, "while the POST is still open");
  events.push("answer");
  post.release(scriptResult(1));
  const result = await run;
  assert.deepEqual([result.ok, result.ran, result.result], [true, "yes", 1]);
  assert.deepEqual(events, [...SESSION, POST, "onPostSent", "answer", "GET logout.do"]);
});

test("onPostSent only reports: its throw, or an async fill's rejection, is a warning and leaves the POST's outcome as it is", async () => {
  const fills = {
    "a throw": () => {
      throw new Error("stderr is closed");
    },
    "a rejection": async () => {
      throw new Error("stderr is closed");
    },
  };
  for (const [label, onPostSent] of Object.entries(fills)) {
    let asked = 0;
    const instance = fakeFetch(scriptsBackground(scriptResult(1)));
    const report = (post) => (asked++, onPostSent(post));
    const result = await runScript(profile, "return 1;", { trailer: TRAILER, fetchImpl: instance.fetchImpl, postHooks: { onPostSent: report } });
    assert.deepEqual([result.ok, result.ran, result.result, asked], [true, "yes", 1, 1], label);
    assert.deepEqual(result.warnings, ["the script was sent, but its report (onPostSent) failed: stderr is closed"], label);
    assert.deepEqual(instance.log(), [...SESSION, POST, "GET logout.do"], label);

    // Nothing else of the result changes, and a probe and a session that fails carry the warning too.
    const quiet = fakeFetch(scriptsBackground(scriptResult(1)));
    const { durationMs: _a, warnings: _w, ...told } = result;
    const { durationMs: _b, ...untold } = await runScript(profile, "return 1;", { trailer: TRAILER, fetchImpl: quiet.fetchImpl });
    assert.deepEqual(told, untold, label);
    const probed = fakeFetch(scriptsBackground(scriptResult("1")));
    const options = { script: "return '1';", trailer: TRAILER, fetchImpl: probed.fetchImpl, postHooks: { onPostSent } };
    assert.deepEqual((await probe(profile, options)).warnings, result.warnings, label);
    const hung = fakeFetch(scriptsBackground(hangUntilAbort, { "GET cancel_my_transaction.do": { body: "" } }));
    const late = await runScript(profile, "return 1;", { trailer: TRAILER, fetchImpl: hung.fetchImpl, timeoutMs: 30, postHooks: { onPostSent } });
    assert.deepEqual([late.failure, late.ran, late.warnings], ["timeout", "unknown", result.warnings], label);
  }
});

test("onPostSent is never called when the send threw at once; a transport that fails after the handover still reports it", async () => {
  const original = UiSession.prototype.send;
  UiSession.prototype.send = function (method, page, ...rest) {
    if (method === "POST" && page === "sys.scripts.do") throw new Error("the transport refused the request at once");
    return original.call(this, method, page, ...rest);
  };
  try {
    const events = [];
    const instance = tracked(scriptsBackground(scriptResult(1)), events);
    const result = await runScript(profile, "return 1;", { trailer: TRAILER, fetchImpl: instance.fetchImpl, postHooks: logged(events).hooks });
    assert.equal(result.ok, false);
    assert.deepEqual(events, [...SESSION, "beforePost", "GET logout.do"]);
  } finally {
    UiSession.prototype.send = original;
  }
  const reset = () => {
    throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
  };
  const events = [];
  const instance = tracked(scriptsBackground(reset, { "GET cancel_my_transaction.do": { body: "" } }), events);
  const result = await runScript(profile, "return 1;", { trailer: TRAILER, fetchImpl: instance.fetchImpl, postHooks: logged(events).hooks });
  assert.deepEqual([result.failure, result.ran, result.cancel], ["unknown", "unknown", "requested"]);
  // B-233: the transport failed after the handover, so the POST may be running: its cancel goes before the logout.
  assert.deepEqual(events, [...SESSION, "beforePost", POST, "onPostSent", "GET cancel_my_transaction.do", "GET logout.do"]);
});

// --- (d) pollStop ---

test("pollStop is asked every 500 ms while the POST is pending, and never before or after it", HELD, async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const events = [];
  const polls = () => events.filter((event) => event === "pollStop").length;
  const form = held();
  const post = held();
  const instance = tracked(scriptsBackground(post.handler, { "GET sys.scripts.do": form.handler }), events);
  const run = runScript(profile, "return 1;", { trailer: TRAILER, fetchImpl: instance.fetchImpl, postHooks: logged(events).hooks });
  await form.reached;
  t.mock.timers.tick(2_000);
  await settle();
  assert.equal(polls(), 0, "no POST pending during the form");
  form.release(() => ({ body: FORM }));
  await post.reached;
  for (const [ms, expected] of [
    [499, 0],
    [1, 1],
    [500, 2],
    [500, 3],
  ]) {
    t.mock.timers.tick(ms);
    await settle();
    assert.equal(polls(), expected, `+${ms} ms`);
  }
  post.release(scriptResult(1));
  const result = await run;
  assert.deepEqual([result.ok, result.ran], [true, "yes"]);
  t.mock.timers.tick(5_000);
  await settle();
  assert.equal(polls(), 3, "the answer ends the polls");
  assert.deepEqual(events, [...SESSION, "beforePost", POST, "onPostSent", "pollStop", "pollStop", "pollStop", "GET logout.do"]);

  const plain = [];
  const bare = tracked(scriptsBackground(undefined), plain);
  const probed = probe(profile, { fetchImpl: bare.fetchImpl, postHooks: logged(plain).hooks });
  t.mock.timers.tick(5_000);
  assert.equal((await probed).ok, true);
  assert.deepEqual(plain, [...SESSION, "GET logout.do"], "a probe without a script: no POST, no hook");
});

test("pollStop's true, throw, rejection or any answer but false stops the session as an interrupt does: interrupted, ran unknown", HELD, async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const fills = {
    true: [() => true, "found a stop"],
    "a throw": [
      () => {
        throw new Error("the stop sentinel cannot be read");
      },
      "failed: the stop sentinel cannot be read",
    ],
    "a rejection": [
      async () => {
        throw new Error("the stop sentinel cannot be read");
      },
      "failed: the stop sentinel cannot be read",
    ],
    "no boolean": [() => undefined, "answered neither true nor false"],
  };
  for (const [label, [answer, cause]] of Object.entries(fills)) {
    let asked = 0;
    const post = held();
    const instance = fakeFetch(scriptsBackground(post.handler, { "GET cancel_my_transaction.do": { body: "" } }));
    const pollStop = () => (asked++ === 0 ? false : answer());
    const run = runScript(profile, "return 1;", { trailer: TRAILER, fetchImpl: instance.fetchImpl, postHooks: { pollStop } });
    await post.reached;
    t.mock.timers.tick(500);
    await settle();
    assert.deepEqual([asked, instance.log()], [1, [...SESSION, POST]], `${label}: false goes on`);
    t.mock.timers.tick(500);
    const result = await run;
    assert.deepEqual([result.ok, result.failure, result.ran, result.cancel, asked], [false, "interrupted", "unknown", "requested", 2], label);
    // FIX-080: the message names the poll.
    assert.ok(
      result.message.startsWith(`Interrupted during post (the stop poll ${cause}); the script may have run (partially)`),
      `${label}: ${result.message}`,
    );
    assert.deepEqual(instance.log(), [...SESSION, POST, "GET cancel_my_transaction.do", "GET logout.do"], `${label}: B-033's cancel, then the logout`);
  }
});

test(
  "a poll that never answers stops the held POST when the next one is due: 1 s after the send, one cancel, named in the message (FIX-080)",
  HELD,
  async (t) => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    let asked = 0;
    const post = held();
    const instance = fakeFetch(scriptsBackground(post.handler, { "GET cancel_my_transaction.do": { body: "" } }));
    const pollStop = () => (asked++, new Promise(() => {}));
    const run = runScript(profile, "return 1;", { trailer: TRAILER, fetchImpl: instance.fetchImpl, postHooks: { pollStop } });
    await post.reached;
    t.mock.timers.tick(999);
    await settle();
    assert.deepEqual([asked, instance.log()], [1, [...SESSION, POST]], "500 ms for its answer");
    t.mock.timers.tick(1);
    const result = await run;
    assert.deepEqual([result.ok, result.failure, result.ran, result.cancel, asked], [false, "interrupted", "unknown", "requested", 1]);
    assert.match(result.message, /^Interrupted during post \(the stop poll did not answer within 500 ms\); the script may have run/);
    assert.deepEqual(instance.log(), [...SESSION, POST, "GET cancel_my_transaction.do", "GET logout.do"]);
  },
);

test("a slow poll holds no later one back once it answered, and an answer that comes after the POST's own is ignored", HELD, async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let asked = 0;
  let answer;
  const pollStop = () => {
    asked++;
    return new Promise((resolve) => (answer = resolve));
  };
  const first = held();
  const instance = fakeFetch(scriptsBackground([first.handler, unlessAborted(scriptResult(2))]));
  const seen = [];
  const outcome = await withExecutor(profile, { fetchImpl: instance.fetchImpl, postHooks: { pollStop } }, async (executor) => {
    const one = executor.exec("return 1;", { trailer: TRAILER });
    await first.reached;
    t.mock.timers.tick(500);
    await settle();
    t.mock.timers.tick(499);
    await settle();
    seen.push(asked);
    // The answer is in as the next poll falls due, its callback not yet run (a blocked event loop): it counts.
    answer(false);
    t.mock.timers.tick(1);
    await settle();
    seen.push(asked);
    t.mock.timers.tick(500);
    await settle();
    seen.push(asked);
    first.release(scriptResult(1));
    const ran = await one;
    answer(true);
    await settle();
    const two = await executor.exec("return 2;", { trailer: TRAILER });
    return [ran.result, two.result];
  });
  assert.deepEqual(seen, [1, 1, 2], "one poll at a time");
  assert.deepEqual(outcome, { ok: true, value: [1, 2] }, "the late true stopped nothing");
  assert.deepEqual(instance.log(), [...SESSION, POST, POST, "GET logout.do"]);
});

// --- (e) probe's capability POST and discover's pages ---

test("probe's capability POST asks the hooks around it", async () => {
  const events = [];
  const instance = tracked(scriptsBackground(scriptResult("1")), events);
  const result = await probe(profile, { script: "return '1';", trailer: TRAILER, fetchImpl: instance.fetchImpl, postHooks: logged(events).hooks });
  assert.deepEqual([result.ok, result.ran], [true, "yes"]);
  assert.deepEqual(events, [...SESSION, "beforePost", POST, "onPostSent", "GET logout.do"]);
});

const INFO = { instanceName: "example", build: "glide-test", war: "", timeZone: "UTC", dateFormat: "", timeFormat: "" };

test("every script a discover posts through withExecutor, its pages included, asks beforePost and onPostSent around its POST", async () => {
  process.env.AI4SNOW_HOME = tempDir("ai4snow-hooks-");
  const tables = DATASETS.find((spec) => spec.file === "tables");
  const rows = [
    ["t1", "incident", "Incident", "", "global", "0"],
    ["t2", "task", "Task", "", "global", "0"],
    ["t3", "sys_user", "User", "", "global", "0"],
  ];
  const events = [];
  const instance = tracked(
    scriptsBackground((call) => {
      const script = call.body.get("script");
      return scriptResult(script.includes("glide.sys.default.tz") ? INFO : keysetPage(rows, script))(call);
    }),
    events,
  );
  const postHooks = logged(events).hooks;
  const session = (work) => withExecutor(profile, { fetchImpl: instance.fetchImpl, postHooks }, work);
  const result = await discover(profile, { datasets: [{ ...tables, pageSize: 2 }], session });
  // Three tables are no plausible knowledge: the discover fails after its POSTs, which are what this test is about.
  assert.deepEqual([result.ok, result.failure], [false, "extract"], result.message);
  const posted = instance.calls
    .filter((call) => call.key === POST)
    .map((call) => /\n\/\/ ai-4-snow \S+ discover \S+ ([^\n]+)\n/.exec(call.body.get("script"))?.[1]);
  assert.deepEqual(posted, ["info", "tables p1", "tables p2"]);
  assert.deepEqual(events, [...SESSION, ...posted.flatMap(() => ["beforePost", POST, "onPostSent"]), "GET logout.do"]);
});

test("a discover and a probe keep a typed refusal's failure and ran: exit 3 before any script, 4 once one was sent; a failed report is a warning (FIX-080)", async () => {
  process.env.AI4SNOW_HOME = tempDir("ai4snow-hooks-");
  const tables = DATASETS.find((spec) => spec.file === "tables");
  const rows = [
    ["t1", "incident", "Incident", "", "global", "0"],
    ["t2", "task", "Task", "", "global", "0"],
    ["t3", "sys_user", "User", "", "global", "0"],
  ];
  const onPostSent = () => {
    throw new Error("stderr is closed");
  };
  const warning = "the script was sent, but its report (onPostSent) failed: stderr is closed";
  for (const refusal of [{ failure: "stopped" }, { failure: "precondition", kind: "policy" }]) {
    for (const [allowed, ran, exit] of [
      [0, "no", EXIT.notSent],
      [2, "unknown", EXIT.unknown],
    ]) {
      const label = `${refusal.failure} at POST ${allowed + 1}`;
      let asked = 0;
      const beforePost = () => {
        if (asked++ === allowed) throw new HookRefusal(refusal, "story S1 says no");
      };
      const instance = fakeFetch(
        scriptsBackground((call) => {
          const script = call.body.get("script");
          return scriptResult(script.includes("glide.sys.default.tz") ? INFO : keysetPage(rows, script))(call);
        }),
      );
      const session = (work) => withExecutor(profile, { fetchImpl: instance.fetchImpl, postHooks: { beforePost, onPostSent } }, work);
      const result = await discover(profile, { datasets: [{ ...tables, pageSize: 2 }], session });
      assert.deepEqual(
        [result.ok, result.failure, result.ran, result.precondition?.kind, runExit(result)],
        [false, refusal.failure, ran, refusal.kind, exit],
        label,
      );
      assert.equal((result.warnings ?? []).filter((line) => line === warning).length, allowed, label);
      assert.equal(instance.log().filter((key) => key === POST).length, allowed, label);
    }
    const refuse = () => {
      throw new HookRefusal(refusal, "story S1 says no");
    };
    const probed = fakeFetch(scriptsBackground(scriptResult("1")));
    const result = await probe(profile, { script: "return '1';", trailer: TRAILER, fetchImpl: probed.fetchImpl, postHooks: { beforePost: refuse } });
    assert.deepEqual([result.failure, result.ran, runExit(result)], [refusal.failure, "no", EXIT.notSent], `probe: ${refusal.failure}`);
  }
});

// --- (f) the trailer ---

test("a story trailer ends with the reserved story fields, empty and in order, after reason and ticket; the run, discover and probe trailers keep their bytes but for B-020's tag", () => {
  const { attributionTrailer, STORY_TRAILER_FIELDS } = protocol;
  const story = { version: "1.2.3", command: "story", id: "r1" };
  // B-020: the reserved tag n= comes right before the story fields.
  assert.equal(attributionTrailer(story), "// ai-4-snow 1.2.3 story r1 n= story= frame= step= cp= jh= kfp=");
  assert.equal(
    attributionTrailer({ ...story, reason: "preview\n*/ S1", ticket: "CHG1" }, "preview"),
    "// ai-4-snow 1.2.3 story r1 preview reason: preview * / S1 ticket: CHG1 n= story= frame= step= cp= jh= kfp=",
  );
  // A reason that imitates the fields comes before the CLI's own, which a reader takes from the line's end.
  const imitated = attributionTrailer({ ...story, reason: "x story=S9 frame=f step=9 cp=c jh=j kfp=k" });
  const tail = new RegExp(`${STORY_TRAILER_FIELDS.map((field) => ` ${field}=(\\S*)`).join("")}$`);
  assert.deepEqual(tail.exec(imitated)?.slice(1), ["", "", "", "", "", ""]);

  const base = { version: "1.2.3", id: "r1" };
  // B-020: a run's and a probe's trailer reserve n=, and a free-text key= reads key: (B-919's FIX-NEW-trailer-field-forgery).
  const unchanged = [
    [{ ...base, command: "run" }, [], "// ai-4-snow 1.2.3 run r1 n="],
    [{ ...base, command: "run", reason: "count story= kfp=", ticket: "CHG1" }, [], "// ai-4-snow 1.2.3 run r1 reason: count story: kfp: ticket: CHG1 n="],
    [{ ...base, command: "discover" }, ["info"], "// ai-4-snow 1.2.3 discover r1 info"],
    [{ ...base, command: "discover", ticket: "CHG1" }, ["fields", "p2"], "// ai-4-snow 1.2.3 discover r1 fields p2 ticket: CHG1"],
    [
      { ...base, command: "probe", reason: "can global take ES2021?" },
      ["capabilities"],
      "// ai-4-snow 1.2.3 probe r1 capabilities reason: can global take ES2021? n=",
    ],
  ];
  for (const [attribution, detail, expected] of unchanged) assert.equal(attributionTrailer(attribution, ...detail), expected);
});
