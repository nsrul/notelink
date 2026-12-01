import { defineConfig } from "vitest/config";

/** Tests that start a real Notes host, a real Jazz core, and the generated
 *  function bundles. They are slower than the unit suite and run in CI as
 *  their own step, so `npm test` stays quick. */
export default defineConfig({
  test: {
    include: ["server/**/*.e2e.ts"],
    testTimeout: 60_000,
    hookTimeout: 120_000,
    fileParallelism: false,
  },
});
