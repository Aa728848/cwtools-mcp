import { expect } from 'chai';
import type { DiagnosticsQueryResult } from 'cwtools-shared';
import { applyDiagnosticIgnoreList } from '../hosts/projectSettings';

function makeRng(seed: number) {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number): number => min + Math.floor(next() * (max - min + 1));
  const pick = <T>(xs: readonly T[]): T => xs[int(0, xs.length - 1)]!;
  return { int, pick };
}

describe('Bug-derived property tests (cwtools-node)', () => {
  it('[commit 9caa698] applyDiagnosticIgnoreList preserves totalCount independent of page limit, conserves counts, and is idempotent', () => {
    const rng = makeRng(0x09caa698);
    const keyPool = ['CW100', 'CW226', 'CW240', 'CW999', 'unknown_key', 'missing_loc', 'extra_tok'];
    const severities: Array<'error' | 'warning' | 'info' | 'hint'> = ['error', 'warning', 'info', 'hint'];

    for (let trial = 0; trial < 200; trial++) {
      const serverTotal = rng.int(0, 600);
      const pageSize = rng.int(0, Math.min(80, serverTotal));
      const baseSuppressed = rng.int(0, 15);
      const diagnostics = Array.from({ length: pageSize }, (_, idx) => ({
        file: `events/f_${idx % 5}.txt`,
        line: idx + 1,
        column: 1,
        code: rng.pick(['CW100', 'CW226', 'CW999']),
        severity: rng.pick(severities),
        message: `msg_${idx} ${rng.pick(keyPool)} tail`,
      }));
      const ignoredCount = rng.int(0, 4);
      const ignored = Array.from({ length: ignoredCount }, () => rng.pick(keyPool));

      const page: DiagnosticsQueryResult = {
        ok: true,
        status: 'ok',
        diagnostics,
        totalCount: serverTotal,
        truncated: pageSize < serverTotal,
        suppressedCount: baseSuppressed > 0 ? baseSuppressed : undefined,
      };

      const out1 = applyDiagnosticIgnoreList(page, ignored);
      // 1. Server totalCount invariant (independent of pageSize / limit)
      expect(out1.totalCount).to.equal(serverTotal);
      // 2. Per-page conservation law
      const addedSuppressed = (out1.suppressedCount ?? 0) - (page.suppressedCount ?? 0);
      expect(out1.diagnostics.length + addedSuppressed).to.equal(page.diagnostics.length);
      // 3. No kept diagnostic matches any ignored substring
      for (const d of out1.diagnostics) {
        expect(ignored.some(k => d.message.includes(k))).to.equal(false);
      }
      // 4. Idempotence
      const out2 = applyDiagnosticIgnoreList(out1, ignored);
      expect(out2).to.deep.equal(out1);
    }
  });
});
