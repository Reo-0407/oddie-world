import { describe, expect, it } from 'vitest';
import { decodeSaveCode, encodeSaveCode } from './saveCode.ts';
import { cleanupLegacyKeys, LEGACY_KEYS, loadSave, newSave, SAVE_KEY, writeSave } from './save.ts';

const sample = { ...newSave('준우', 2), team: [{ speciesId: 4, level: 12, exp: 3, shiny: true }], badges: ['meadow'], coins: 777 };

describe('저장 코드', () => {
  it('압축·비압축 모두 그대로 돌아오고, 줄바꿈·공백이 섞여도 읽는다', async () => {
    for (const compress of [true, false]) {
      const code = await encodeSaveCode(sample, { compress });
      expect(code.startsWith(compress ? 'ODW1.z.' : 'ODW1.b.')).toBe(true);
      expect(await decodeSaveCode(code)).toEqual({ ok: true, save: sample });
      expect(await decodeSaveCode(` ${code.slice(0, 20)}\n${code.slice(20)} `)).toEqual({ ok: true, save: sample });
    }
  });

  it('한 글자라도 바뀌거나 잘리면 거절한다', async () => {
    for (const compress of [true, false]) {
      const code = await encodeSaveCode(sample, { compress });
      const last = code.length - 10;
      const flipped = code.slice(0, last) + (code[last] === 'A' ? 'B' : 'A') + code.slice(last + 1);
      for (const bad of [flipped, code.slice(0, -5), code.replace('ODW1', 'ODW2'), '', 'hello', code.replace(/\.[0-9a-f]{8}\./, '.00000000.')]) {
        expect((await decodeSaveCode(bad)).ok).toBe(false);
      }
    }
  });

  it('형식이 맞아도 이 게임의 저장이 아니면 거절한다', async () => {
    const notSave = await encodeSaveCode({ name: '' } as never, { compress: false });
    expect(await decodeSaveCode(notSave)).toMatchObject({ ok: false });
  });
});

describe('로그인 시절 표식 정리', () => {
  it('표식만 지우고 저장은 그대로 남는다', () => {
    const map = new Map<string, string>();
    const storage = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); }, removeItem: (k: string) => { map.delete(k); } };
    writeSave(sample, storage);
    for (const key of LEGACY_KEYS) map.set(key, 'x');
    cleanupLegacyKeys(storage);
    expect([...map.keys()]).toEqual([SAVE_KEY]);
    expect(loadSave(storage)).toEqual(sample);
  });
});
