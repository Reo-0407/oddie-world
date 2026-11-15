import { describe, expect, it } from 'vitest';
import { josa } from './josa.ts';

describe('josa', () => {
  it('한글 받침', () => {
    expect(josa('새싹', '은/는')).toBe('새싹은');
    expect(josa('모래', '은/는')).toBe('모래는');
    expect(josa('초원 배지', '을/를')).toBe('초원 배지를');
    expect(josa('불꽃', '이/가')).toBe('불꽃이');
  });
  it('영어 이름은 읽는 소리로', () => {
    expect(josa('Pippo', '이/가')).toBe('Pippo가');
    expect(josa('Sunhorn', '이/가')).toBe('Sunhorn이');
    expect(josa('Cryowl', '을/를')).toBe('Cryowl을');
    expect(josa('Sunback', '은/는')).toBe('Sunback은');
    expect(josa('Icetusk', '은/는')).toBe('Icetusk는');
    expect(josa('Bramblet', '을/를')).toBe('Bramblet을');
    expect(josa('Cherubrute', '이/가')).toBe('Cherubrute가');
    expect(josa('[REDACTED]', '이/가')).toBe('[REDACTED]가');
  });
  it('숫자와 (으)로', () => {
    expect(josa('15', '으로/로')).toBe('15로');
    expect(josa('10', '으로/로')).toBe('10으로');
    expect(josa('17', '으로/로')).toBe('17로');
    expect(josa('Duplic8', '이/가')).toBe('Duplic8이');
    expect(josa('관장 새싹 (재도전)', '이/가')).toBe('관장 새싹 (재도전)이');
  });
});
