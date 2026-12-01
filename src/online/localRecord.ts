import { eloUpdate, START_RATING } from './elo.ts';

/** 이 기기의 친구 대전 기록(서버 랭킹 대신). 상대 이름별 전적과 간단한 점수 */
export const RECORD_KEY = 'oddie-world-record-v1';
const MAX_OPPONENTS = 100;

export interface OpponentRecord { wins: number; losses: number; draws: number }
export interface LocalRecord {
  rating: number;
  opponents: Record<string, OpponentRecord>;
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;
const defaultStorage = (): StorageLike | null => { try { return globalThis.localStorage ?? null; } catch { return null; } };
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

export function loadRecord(storage = defaultStorage()): LocalRecord {
  const empty: LocalRecord = { rating: START_RATING, opponents: {} };
  try {
    const raw = JSON.parse(storage?.getItem(RECORD_KEY) ?? 'null') as Partial<LocalRecord> | null;
    if (!raw || typeof raw !== 'object') return empty;
    // fromEntries: 상대 이름이 "__proto__"여도 그냥 키가 된다
    const opponents = Object.fromEntries(Object.entries(raw.opponents ?? {}).slice(0, MAX_OPPONENTS)
      .filter(([, r]) => r && isCount(r.wins) && isCount(r.losses) && isCount(r.draws))
      .map(([name, r]) => [name.slice(0, 12), { wins: r.wins, losses: r.losses, draws: r.draws }]));
    return { rating: isCount(raw.rating) ? raw.rating : START_RATING, opponents };
  } catch {
    return empty;
  }
}

/**
 * 한 판의 결과를 더한다. 점수는 상대를 늘 기본 점수(1000)로 보고 Elo로 올리고 내린다
 * (상대 점수는 상대 기기에만 있어서 알 수 없다).
 */
export function recordMatch(record: LocalRecord, opponent: string, score: 0 | 0.5 | 1): LocalRecord {
  const name = opponent.trim().slice(0, 12) || '이름없음';
  const prev = Object.hasOwn(record.opponents, name) ? record.opponents[name] : { wins: 0, losses: 0, draws: 0 };
  const next = {
    wins: prev.wins + (score === 1 ? 1 : 0), losses: prev.losses + (score === 0 ? 1 : 0), draws: prev.draws + (score === 0.5 ? 1 : 0),
  };
  const [rating] = eloUpdate(record.rating, START_RATING, score);
  return { rating: Math.max(0, rating), opponents: { ...record.opponents, [name]: next } };
}

export function saveRecord(record: LocalRecord, storage = defaultStorage()): void {
  try { storage?.setItem(RECORD_KEY, JSON.stringify(record)); } catch { /* 저장소를 못 써도 대전은 된다 */ }
}

export function totals(record: LocalRecord): OpponentRecord {
  return Object.values(record.opponents).reduce(
    (sum, r) => ({ wins: sum.wins + r.wins, losses: sum.losses + r.losses, draws: sum.draws + r.draws }),
    { wins: 0, losses: 0, draws: 0 },
  );
}
