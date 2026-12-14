// The contract-test helper. Each module's contract test runs the same cases against its fake now and against the real module
// once the filling item removes `todo`: until then the real half is marked todo and does not fail the build.
import { test } from "node:test";
import assert from "node:assert/strict";

/**
 * @param {{ module: string, item: string, todo: boolean, real: Record<string, Function>, fake: Record<string, Function>,
 *   cases: Record<string, (api: any) => unknown> }} spec
 */
export function contract({ module, item, todo, real, fake, cases }) {
  for (const [name, check] of Object.entries(cases)) {
    test(`${module}: the fake honours the contract: ${name}`, async () => {
      assert.ok(await check(fake));
    });
    test(`${module}: the real module honours the contract: ${name}`, todo ? { todo: item } : {}, async () => {
      assert.ok(await check(real));
    });
  }
}
