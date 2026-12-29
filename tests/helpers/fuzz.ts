/**
 * How many random inputs each property in tests/fuzz gets. Set FUZZ_RUNS to look longer:
 * `FUZZ_RUNS=100000 npx vitest run tests/fuzz`. When a property fails, fast-check prints the
 * smallest input it found, with a seed and a path that repeat it as arguments of fc.assert().
 */
export const runs = () => ({ numRuns: Number(process.env.FUZZ_RUNS ?? 200) });
