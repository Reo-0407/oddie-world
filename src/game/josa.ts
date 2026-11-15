/** 이름 뒤 조사를 받침에 맞춘다: josa('Pippo', '이/가') → 'Pippo가', josa('새싹', '은/는') → '새싹은' */

export type JosaPair = '이/가' | '을/를' | '은/는' | '과/와' | '으로/로';

/** 끝소리: 받침 없음, ㄹ 받침, 다른 받침 */
type Final = 'none' | 'rieul' | 'other';

// 숫자 끝소리: 영 일 이 삼 사 오 육 칠 팔 구(10·100…은 십·백·천이라 0도 받침)
const DIGIT: Final[] = ['other', 'rieul', 'none', 'other', 'none', 'none', 'other', 'rieul', 'rieul', 'none'];
const VOWELS = 'aeiou';
/** 철자로는 못 맞추는 끝 단어(묵음 e 등): CORRUPTED ONE(원), LOST FILE(파일) */
const LAST_WORD: Record<string, Final> = { one: 'other', file: 'rieul' };

function finalOf(word: string): Final {
  const w = word.replace(/[^0-9A-Za-z가-힣]+$/, '');
  const ch = w.charCodeAt(w.length - 1);
  if (ch >= 0xac00 && ch <= 0xd7a3) {
    const jong = (ch - 0xac00) % 28;
    return jong === 0 ? 'none' : jong === 8 ? 'rieul' : 'other';
  }
  const last = LAST_WORD[w.slice(w.lastIndexOf(' ') + 1).toLowerCase()];
  if (last) return last;
  const c = w.slice(-1).toLowerCase();
  const p = w.slice(-2, -1).toLowerCase();
  if (c >= '0' && c <= '9') return DIGIT[Number(c)];
  // 영어 이름은 읽는 소리로 어림한다: -l(ㄹ), -m·-n·-ng, 짧은 모음 뒤 -k·-p·-t(빽·캡·렛)
  if (c === 'l') return 'rieul';
  if (c === 'm' || c === 'n' || (c === 'g' && p === 'n')) return 'other';
  if ('kcpt'.includes(c) && c !== '' && (VOWELS.includes(p) || (c === 'k' && p === 'c'))) return 'other';
  return 'none';
}

export function josa(word: string, pair: JosaPair): string {
  const f = finalOf(word);
  const [withFinal, without] = pair.split('/');
  if (pair === '으로/로') return word + (f === 'other' ? withFinal : without);
  return word + (f === 'none' ? without : withFinal);
}
