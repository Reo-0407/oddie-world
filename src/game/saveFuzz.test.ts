import { describe, expect, it } from 'vitest';
import { SPECIES } from '../data/index.ts';
import { createRng } from '../engine/rng.ts';
import { decodeSaveCode, encodeSaveCode } from './saveCode.ts';
import { MAX_LEVEL } from './growth.ts';
import { MAX_BOX, MAX_TEAM } from './owned.ts';
import { newSave, parseSave, SAVE_VERSION, type SaveData } from './save.ts';

const rich: SaveData = {
  ...newSave('준우', 2),
  team: [{ speciesId: 42, level: 50, exp: 0, shiny: true }, { speciesId: 3, level: 12, exp: 30 }],
  box: [{ speciesId: 165, level: 8, exp: 1 }],
  coins: 1234, potions: 3, ropes: { basic: 4, sturdy: 2 }, tutorialDone: true,
  dex: { seen: [3, 42, 165], caught: [3, 42, 165], shinyCaught: [42] },
  badges: ['meadow'], beaten: ['t1'], flags: ['starter'],
  quests: { list: [{ id: 1, kind: 'catchAny', goal: 3, progress: 1, reward: { coins: 100, basic: 0, sturdy: 0, potions: 0 } }], next: 2, done: 4 },
  combo: { speciesId: 3, count: 2 }, candy: { 3: 10, 42: 5 }, rareCandy: 2,
  daily: { last: '2026-11-14', streak: 3 }, rematch: { leader1: '2026-11-14' }, raid: { week: '2026-W46' },
};

const GARBAGE: unknown[] = [null, undefined, true, -1, 1.5, NaN, Infinity, 1e300, '', 'x', '<script>', [], [1, 'a', null], {}, { a: 1 }, 99999, 0];

function mutate(value: unknown, rnd: () => number, depth = 0): unknown {
  if (rnd() < 0.15 || depth > 4) return GARBAGE[Math.floor(rnd() * GARBAGE.length)];
  if (Array.isArray(value)) return value.map((v) => mutate(v, rnd, depth + 1)).filter(() => rnd() > 0.1);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) if (rnd() > 0.1) out[k] = rnd() < 0.7 ? v : mutate(v, rnd, depth + 1);
    return out;
  }
  return value;
}

function checkShape(s: SaveData) {
  expect(s.team.length).toBeLessThanOrEqual(MAX_TEAM);
  expect(s.box.length).toBeLessThanOrEqual(MAX_BOX);
  for (const o of [...s.team, ...s.box]) {
    expect(o.speciesId >= 1 && o.speciesId <= SPECIES.length).toBe(true);
    expect(o.level >= 1 && o.level <= MAX_LEVEL).toBe(true);
    expect(Number.isInteger(o.exp) && o.exp >= 0).toBe(true);
  }
  for (const n of [s.coins, s.potions, s.ropes.basic, s.ropes.sturdy, s.rareCandy ?? 0, ...Object.values(s.candy ?? {})]) {
    expect(Number.isInteger(n) && n >= 0).toBe(true);
  }
  // 다시 저장했다 읽어도 똑같다(한 번 읽은 뒤로는 아무것도 잃지 않는다)
  expect(parseSave(JSON.stringify(s))).toEqual(s);
}

describe('parseSave 퍼징', () => {
  it('부서진 문자열·JSON에도 던지지 않는다', () => {
    const raw = JSON.stringify(rich);
    for (let cut = 0; cut < raw.length; cut += 7) expect(() => parseSave(raw.slice(0, cut))).not.toThrow();
    for (const g of ['null', '0', '"s"', '[]', '{}', 'true', '{"name":null}', '{"__proto__":{"x":1}}', '\u0000']) {
      expect(parseSave(g)).toBeNull();
    }
  });
  it('필드를 무작위로 망가뜨려도 던지지 않고, 나온 저장은 올바르고 다시 읽어도 같다', () => {
    const rnd = createRng(7).next;
    for (let i = 0; i < 3000; i++) {
      const version = [undefined, 1, 2, 3, 4, SAVE_VERSION][i % 6];
      const input = { ...(mutate(rich, rnd) as object), version, name: rnd() < 0.9 ? '준우' : mutate('x', rnd), characterIndex: rnd() < 0.9 ? 2 : -1, starterId: rnd() < 0.5 ? 7 : 999 };
      let out: SaveData | null = null;
      expect(() => { out = parseSave(JSON.stringify(input)); }).not.toThrow();
      if (out) checkShape(out);
    }
  });
  it('잘 만든 저장은 그대로, 없는 종·Lv.50 넘는 값만 고친다', () => {
    expect(parseSave(JSON.stringify(rich))).toEqual(rich);
    const odd = parseSave(JSON.stringify({ ...rich, team: [{ speciesId: 900, level: 5, exp: 0 }, { speciesId: 1, level: 80, exp: 9 }] }));
    expect(odd?.team).toEqual([{ speciesId: 1, level: 50, exp: 0 }]);
  });
  it('가장 큰 저장(박스 꽉 참, 모든 목록 상한)도 저장 코드가 300KB 안이고 그대로 돌아온다', async () => {
    const long = (n: number) => Array.from({ length: n }, (_, i) => `${'f'.repeat(58)}${String(i).padStart(4, '0')}`);
    const all = SPECIES.map((s) => s.id);
    const biggest: SaveData = {
      ...rich,
      box: Array.from({ length: MAX_BOX }, (_, i) => ({ speciesId: 100 + (i % 66), level: 49, exp: 99999, shiny: true })),
      team: Array.from({ length: MAX_TEAM }, () => ({ speciesId: 165, level: 50, exp: 0, shiny: true })),
      coins: 1e12, badges: long(200), beaten: long(200), flags: long(200),
      dex: { seen: all, caught: all, shinyCaught: all },
      candy: Object.fromEntries(all.map((id) => [id, 99999])),
    };
    const parsed = parseSave(JSON.stringify({ ...biggest, box: [...biggest.box, ...biggest.box] }))!;
    expect(parsed.box.length).toBe(MAX_BOX);
    for (const compress of [true, false]) {
      const code = await encodeSaveCode(parsed, { compress });
      expect(code.length).toBeLessThan(300 * 1024);
      expect(await decodeSaveCode(code)).toEqual({ ok: true, save: parsed });
    }
  });
});
