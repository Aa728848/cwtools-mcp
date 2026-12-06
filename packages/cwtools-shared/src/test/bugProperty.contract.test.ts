import { expect } from 'chai';
import * as path from 'path';
import { isPathInsideOrEqual } from '../safety/paths';
import { upsertLocalisationText } from '../safety/localisation';
import { buildTypedPdxCandidate } from '../tools/pdxWriteCore';
import { computeTargetingChain, VANILLA_TARGETING_DEFINES } from '../tools/targetingWeights';
import { annotateReadiness, LOAD_DEPENDENT_TOOLS } from '../host/readiness';
import { diffSnapshots, toFileUri, WriteLockQueue } from '../tools/pdxWrites';
import { formatPdxId } from '../editors/staticGalaxyEditBuilder';
import { tokenize, TokenType } from '../editors/pdxTokenizer';
import { PdxTokenParser } from '../editors/guiParser';
import { countBraces } from '../tools/symbols';

function makeRng(seed: number) {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number): number => min + Math.floor(next() * (max - min + 1));
  const float = (min: number, max: number): number => min + next() * (max - min);
  const bool = (): boolean => next() < 0.5;
  const pick = <T>(items: readonly T[]): T => items[int(0, items.length - 1)]!;
  const str = (alphabet: string, minLen: number, maxLen: number): string => {
    const len = int(minLen, maxLen);
    let out = '';
    for (let i = 0; i < len; i++) out += alphabet[int(0, alphabet.length - 1)]!;
    return out;
  };
  return { next, int, float, bool, pick, str };
}

const SEG = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-';

describe('Bug-derived property tests & invariant guards (cwtools-shared)', () => {
  it('[INV-01] paths.isPathInsideOrEqual accepts ..foo filenames and rejects empty inputs, escapes, and sibling prefixes', () => {
    const rng = makeRng(0x01010101);
    const base = path.resolve(process.cwd(), '__mcp_pbt__');
    expect(isPathInsideOrEqual(base, '')).to.equal(false);
    expect(isPathInsideOrEqual('', base)).to.equal(false);

    for (let i = 0; i < 300; i++) {
      const root = path.join(base, rng.str(SEG, 2, 10));
      expect(isPathInsideOrEqual(root, root)).to.equal(true);
      const dotDotChild = path.join(root, '..' + rng.str(SEG, 1, 8));
      expect(isPathInsideOrEqual(root, dotDotChild)).to.equal(true);
      expect(isPathInsideOrEqual(root, root + rng.str(SEG, 1, 5))).to.equal(false);
      const outside = path.join(root, '..', rng.str(SEG, 1, 8));
      if (path.resolve(outside).toLowerCase() !== path.resolve(root).toLowerCase()) {
        expect(isPathInsideOrEqual(root, outside)).to.equal(false);
      }
    }
  });

  it('[INV-11] upsertLocalisationText keeps single language header, deduplicates batch keys, and preserves EOL/BOM', () => {
    const rng = makeRng(0x11111111);
    const keyAlpha = 'abcdefghijklmnopqrstuvwxyz0123456789_';
    const valAlpha = 'abcXYZ 0123_.,!?';

    for (let i = 0; i < 200; i++) {
      const useCrlf = rng.bool();
      const eol = useCrlf ? '\r\n' : '\n';
      const withBom = rng.bool();
      const leadComment = rng.bool() ? `# leading note${eol}` : '';
      const headerComment = rng.bool() ? ' # header comment' : '';
      const existing = `${withBom ? '\uFEFF' : ''}${leadComment}l_english:${headerComment}${eol} base_key:0 "init"${eol}`;

      const pool = ['base_key', 'dup_a', 'dup_b', rng.str(keyAlpha, 3, 8), rng.str(keyAlpha, 3, 8)];
      const count = rng.int(1, 10);
      const entries = Array.from({ length: count }, () => ({
        key: rng.pick(pool),
        value: rng.str(valAlpha, 0, 16),
      }));

      const res = upsertLocalisationText(existing, 'l_english', entries);
      expect(res.hasBom).to.equal(withBom);
      expect(res.content.startsWith('\uFEFF')).to.equal(withBom);

      const clean = withBom ? res.content.slice(1) : res.content;
      if (useCrlf) {
        expect(clean.includes('\r\n')).to.equal(true);
        expect(clean.replace(/\r\n/g, '').includes('\n')).to.equal(false);
      } else {
        expect(clean.includes('\r\n')).to.equal(false);
      }

      const lines = clean.split(/\r?\n/);
      const headers = lines.filter(l => /^l_[a-z_]+:/i.test(l.trim()));
      expect(headers.length).to.equal(1);

      const seenKeys = new Set<string>();
      for (const line of lines) {
        const m = line.match(/^\s*([\w.-]+):\d*\s*"/);
        if (m?.[1]) {
          expect(seenKeys.has(m[1]), `duplicate key ${m[1]}`).to.equal(false);
          seenKeys.add(m[1]);
        }
      }
      const lastByKey = new Map<string, string>();
      for (const e of entries) lastByKey.set(e.key, e.value);
      for (const [k, v] of lastByKey) {
        expect(res.content).to.include(` ${k}:0 "${v}"`);
      }
    }
  });

  it('[INV-14] pdxWriteCore.immediateId ignores nested block/quoted id = fake before real top-level id', () => {
    const rng = makeRng(0x14141414);
    const idAlpha = 'abcdefghijklmnopqrstuvwxyz0123456789_';
    for (let i = 0; i < 150; i++) {
      const fakeId = `fake.${rng.int(1, 999)}`;
      const realId = `real.${rng.str(idAlpha, 2, 6)}.${rng.int(1, 999)}`;
      const doc = [
        'country_event = {',
        `\ttrigger = { id = ${fakeId} nested = { id = ${fakeId}_2 } }`,
        `\tdesc = "id = ${fakeId}"`,
        `\tid = ${realId}`,
        '\thide_window = yes',
        '}',
        '',
      ].join('\n');

      const res = buildTypedPdxCandidate('events/test.txt', doc, {
        operation: 'add_event_option',
        target: realId,
        name: 'pbt.opt',
      });
      expect(res.content).to.include('name = pbt.opt');

      expect(() =>
        buildTypedPdxCandidate('events/test.txt', doc, {
          operation: 'add_event_option',
          target: fakeId,
          name: 'pbt.opt',
        }),
      ).to.throw();
    }
  });

  it('[commit ad1ce15] computeTargetingChain enforces unarmed/starbase mutual exclusion, recentTargetPenalizer gating, and finiteness', () => {
    const rng = makeRng(0xad1ce15);
    for (let i = 0; i < 400; i++) {
      const minDamage = rng.float(0, 500);
      const maxDamage = minDamage + rng.float(0, 1000);
      const hull = rng.float(1, 5000);
      const maxHull = hull + rng.float(0, 5000);
      const base = {
        attacker: { tracking: rng.float(0, 1), sizeMultiplier: rng.float(0.5, 32) },
        weapon: {
          minDamage,
          maxDamage,
          accuracy: rng.float(0, 1),
          tracking: rng.float(0, 1),
          shieldDamage: rng.float(0, 4),
          armorDamage: rng.float(0, 4),
          hullDamage: rng.float(0, 4),
          shieldPenetration: rng.float(0, 1),
          armorPenetration: rng.float(0, 1),
          sizeDamageFactor: rng.float(0, 2),
        },
        target: {
          sizeMultiplier: rng.float(0.5, 32),
          evasion: rng.float(0, 0.9),
          distance: rng.float(0, 300),
          hull,
          maxHull,
          shield: rng.float(0, 5000),
          armor: rng.float(0, 5000),
          armed: rng.bool(),
          isStarbase: rng.bool(),
          isCurrentMainTarget: rng.bool(),
          isRecentNonLatest: rng.bool(),
        },
        rho: rng.float(0, 0.999),
        targetWeightMultModifier: rng.float(0, 5),
        fleetHasHittable: rng.bool(),
        targetFocus: rng.bool(),
      };

      const res = computeTargetingChain(base);
      expect(Number.isFinite(res.shipChain.weight)).to.equal(true);
      expect(Number.isFinite(res.weapon.final)).to.equal(true);
      expect(res.shipChain.weight).to.be.at.least(0);
      expect(res.weapon.final).to.be.at.least(0);

      // Mutual exclusion: unarmed ships never also apply starbase penalty
      const unarmedShip = computeTargetingChain({ ...base, target: { ...base.target, armed: false, isStarbase: false } });
      const unarmedBase = computeTargetingChain({ ...base, target: { ...base.target, armed: false, isStarbase: true } });
      expect(unarmedBase.shipChain.starbaseFactor).to.equal(1);
      expect(unarmedBase.shipChain.weight).to.equal(unarmedShip.shipChain.weight);

      // Recent target penalizer gated strictly by targetFocus === true
      const focusOffA = computeTargetingChain({ ...base, targetFocus: false, target: { ...base.target, isRecentNonLatest: false } });
      const focusOffB = computeTargetingChain({ ...base, targetFocus: false, target: { ...base.target, isRecentNonLatest: true } });
      expect(focusOffB.weapon.recentTargetPenalizer).to.equal(1);
      expect(focusOffB.weapon.final).to.equal(focusOffA.weapon.final);

      const focusOnRecent = computeTargetingChain({ ...base, targetFocus: true, target: { ...base.target, isRecentNonLatest: true } });
      expect(focusOnRecent.weapon.recentTargetPenalizer).to.equal(VANILLA_TARGETING_DEFINES.recentTargetPenalizer);

      // Current main target never suffers starbase penalty
      const mainBase = computeTargetingChain({ ...base, target: { ...base.target, isCurrentMainTarget: true, isStarbase: true } });
      expect(mainBase.shipChain.starbaseFactor).to.equal(1);
    }
  });

  it('[commit 9caa698] annotateReadiness never disguises lsp_unavailable as loading for any load-dependent tool', () => {
    const tools = [...LOAD_DEPENDENT_TOOLS];
    const rng = makeRng(0x09caa698);
    for (const toolName of tools) {
      const ok = rng.bool();
      const input = { ok, status: ok ? 'ok' : 'error', warnings: rng.bool() ? ['prev'] : undefined };
      const out = annotateReadiness(toolName, input as never, { ready: false, reason: 'lsp_unavailable' }) as {
        ok?: boolean;
        status?: string;
        warnings?: string[];
      };
      expect(out.ok).to.equal(ok);
      expect(out.status).to.not.equal('loading');
      expect(Array.isArray(out.warnings) && out.warnings.length >= 1).to.equal(true);
    }
  });

  it('[INV-05] WriteLockQueue enforces per-key mutual exclusion, disjoint concurrency, and strict timeout', async () => {
    const q = new WriteLockQueue();
    const rng = makeRng(0x00010505);
    const pool = ['a.txt', 'b.txt', 'c.txt', 'd.txt', 'e.txt'];
    const active = new Set<string>();
    let overlapDetected = false;

    // 1. Disjoint keys must run concurrently without being blocked by an unrelated holder
    let releaseA!: () => void;
    const holderA = q.run(['a.txt'], 1000, () => new Promise<void>(r => { releaseA = r; }));
    let bFinishedWhileAHeld = false;
    await q.run(['b.txt'], 100, async () => { bFinishedWhileAHeld = true; });
    expect(bFinishedWhileAHeld).to.equal(true);

    // 2. Overlapping key must honor timeout strictly instead of hanging forever
    let timedOut = false;
    const t0 = Date.now();
    try {
      await q.run(['a.txt', 'c.txt'], 35, async () => 'unreachable');
    } catch (err) {
      timedOut = err instanceof Error && err.message.includes('timed out');
    }
    expect(timedOut).to.equal(true);
    expect(Date.now() - t0).to.be.lessThan(400);
    releaseA();
    await holderA;

    // 3. Randomized multi-key burst: strict pairwise mutual exclusion
    const tasks: Array<Promise<void>> = [];
    for (let i = 0; i < 40; i++) {
      const kCount = rng.int(1, 3);
      const keys = Array.from({ length: kCount }, () => rng.pick(pool));
      tasks.push(
        q.run(keys, 2000, async () => {
          const uniq = new Set(keys);
          for (const k of uniq) {
            if (active.has(k)) overlapDetected = true;
            active.add(k);
          }
          await new Promise(r => setTimeout(r, rng.int(0, 3)));
          for (const k of uniq) active.delete(k);
        }),
      );
    }
    await Promise.all(tasks);
    expect(overlapDetected).to.equal(false);
    expect(active.size).to.equal(0);
  });

  it('[commit 44b89dc2] formatPdxId always double-quotes, escapes backslashes/quotes, and round-trips via PDX tokenizer', () => {
    const rng = makeRng(0x44b89dc2);
    const alpha = 'abcABC0123_- \\"/';
    const edges = ['', '0', '42', 'sys_1', 'a"b', 'a\\b', 'a\\"b', 'with space', '\\\\"'];
    const samples = [...edges, ...Array.from({ length: 250 }, () => rng.str(alpha, 0, 20))];
    for (const raw of samples) {
      const formatted = formatPdxId(raw);
      expect(formatted.startsWith('"') && formatted.endsWith('"')).to.equal(true);
      const tokens = tokenize(`id = ${formatted}`).filter(t => t.type !== TokenType.EOF);
      expect(tokens.length).to.equal(3);
      expect(tokens[2]!.type).to.equal(TokenType.String);
      expect(tokens[2]!.value.replace(/\\([\\"])/g, '$1')).to.equal(raw);
    }
  });

  it('[INV-03] buildTypedPdxCandidate instantiate_inline_script rejects leading slash, dot, and .. traversal segments', () => {
    const rng = makeRng(0x00010303);
    const segAlpha = 'abcdefghijklmnopqrstuvwxyz0123456789_-';
    const source = 'my_event = {\n\tid = my.1\n}\n';
    const targetFile = 'events/test.txt';
    const target = 'my.1';

    for (let i = 0; i < 150; i++) {
      const a = rng.str(segAlpha, 1, 8);
      const b = rng.str(segAlpha, 1, 8);
      const unsafe = rng.pick([
        `/${a}/${b}`,
        `../${a}`,
        `${a}/../${b}`,
        `${a}/..`,
        `./${a}`,
        `${a}/./${b}`,
        `${a}/.`,
        `..`,
        `.`,
      ]);
      expect(() =>
        buildTypedPdxCandidate(targetFile, source, {
          operation: 'instantiate_inline_script',
          target,
          script: unsafe,
          arguments: [],
        }),
      ).to.throw();

      const safe = `${a}/${b}`;
      const res = buildTypedPdxCandidate(targetFile, source, {
        operation: 'instantiate_inline_script',
        target,
        script: safe,
        arguments: [],
      });
      expect(res.content).to.contain(`script = "${safe}"`);
    }
  });

  it('[INV-04] shared toFileUri encodes %, #, and ? losslessly across direct and baseDir inputs', () => {
    const rng = makeRng(0x00010404);
    const alpha = 'abcABC0123_- %#?';
    const baseDir = path.resolve('ws-root');
    for (let i = 0; i < 150; i++) {
      const name = `file_${rng.str(alpha, 1, 14)}.txt`;
      const u1 = toFileUri(path.join(baseDir, name));
      const u2 = toFileUri(name, baseDir);
      expect(u1).to.equal(u2);
      expect(u1.startsWith('file://')).to.equal(true);
      expect(u1.includes('?')).to.equal(false);
      expect(u1.includes('#')).to.equal(false);
      const parsed = new URL(u1);
      expect(parsed.search).to.equal('');
      expect(parsed.hash).to.equal('');
      expect(decodeURIComponent(parsed.pathname).endsWith(`/${name}`)).to.equal(true);
    }
  });

  it('[INV-06a] diffSnapshots satisfies multiset conservation and catches duplicate diagnostic regressions', () => {
    const rng = makeRng(0x00010601);
    const pool = [
      { file: 'a.txt', line: 1, column: 1, severity: 'error' as const, code: 'CW100', message: 'dup' },
      { file: 'a.txt', line: 2, column: 3, severity: 'warning' as const, code: 'CW200', message: 'warn' },
      { file: 'b.txt', line: 5, column: 1, severity: 'error' as const, code: 'CW300', message: 'other' },
    ];
    for (let i = 0; i < 300; i++) {
      const bCounts = pool.map(() => rng.int(0, 4));
      const cCounts = pool.map(() => rng.int(0, 4));
      const base = pool.flatMap((e, idx) => Array.from({ length: bCounts[idx]! }, () => ({ ...e })));
      const curr = pool.flatMap((e, idx) => Array.from({ length: cCounts[idx]! }, () => ({ ...e })));
      const delta = diffSnapshots(base, curr, true);
      expect(base.length - delta.removed.length + delta.added.length).to.equal(curr.length);
      for (let idx = 0; idx < pool.length; idx++) {
        const code = pool[idx]!.code;
        const addedCount = delta.added.filter(e => e.code === code).length;
        const removedCount = delta.removed.filter(e => e.code === code).length;
        expect(addedCount).to.equal(Math.max(0, cCounts[idx]! - bCounts[idx]!));
        expect(removedCount).to.equal(Math.max(0, bCounts[idx]! - cCounts[idx]!));
      }
    }
  });

  it('[INV-14b] buildTypedPdxCandidate inserts inside single-line blocks keeping balanced braces', () => {
    const rng = makeRng(0x00011402);
    const keyAlpha = 'abcdefghijklmnopqrstuvwxyz0123456789_';
    for (let i = 0; i < 100; i++) {
      const id = `ev.${i}`;
      const field = `f_${rng.str(keyAlpha, 1, 8)}`;
      const isEmptyTrigger = rng.bool();
      const source = isEmptyTrigger
        ? `country_event = {\n\tid = ${id}\n\ttrigger = {}\n}\n`
        : `country_event = {\n\tid = ${id}\n\ttrigger = { is_ai = yes }\n}\n`;
      const res = buildTypedPdxCandidate('events/single.txt', source, {
        operation: 'append_trigger_condition',
        target: id,
        condition: { key: field, value: { kind: 'boolean', value: true } },
      });
      const totals = res.content.split(/\r?\n/).reduce(
        (acc, line) => {
          const c = countBraces(line);
          return { open: acc.open + c.open, close: acc.close + c.close };
        },
        { open: 0, close: 0 },
      );
      expect(totals.open).to.equal(totals.close);
      expect(res.content).to.contain(`${field} = yes`);
      expect(res.content.indexOf(`${field} = yes`)).to.be.lessThan(res.content.lastIndexOf('}'));
    }
  });

  it('[Perf-Eq] PdxTokenParser preserves nested keys and honors preservePercent option', () => {
    const rng = makeRng(0x50445854);
    const alpha = 'abcdefghijklmnopqrstuvwxyz_';
    for (let i = 0; i < 150; i++) {
      const k1 = `b_${rng.str(alpha, 1, 6)}`;
      const k2 = `p_${rng.str(alpha, 1, 6)}`;
      const pct = rng.int(0, 100);
      const src = `${k1} = { ${k2} = ${pct}% nested = { flag = yes } }`;
      const kept = new PdxTokenParser(tokenize(src), undefined, { preservePercent: true, logErrors: false }).parse();
      const stripped = new PdxTokenParser(tokenize(src), undefined, { preservePercent: false, logErrors: false }).parse();
      expect(kept.length).to.equal(1);
      expect(stripped.length).to.equal(1);
      expect(kept[0]!.key).to.equal(k1);
      expect(kept[0]!.children?.find(c => c.key === k2)?.value).to.equal(`${pct}%`);
      expect(stripped[0]!.children?.find(c => c.key === k2)?.value).to.equal(pct);
    }
  });
});
