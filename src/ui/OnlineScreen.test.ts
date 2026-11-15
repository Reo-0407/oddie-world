import { expect, test } from 'vitest';
import { MOVES, SPECIES } from '../data/index.ts';
import { validateTeam } from '../online/validate.ts';
import { toTeamSpec } from './OnlineScreen.tsx';

test('지금 저장 모양(반짝이·강화 Lv.50·박스)으로 만든 팀은 서버 검사를 모든 종·레벨에서 통과한다', () => {
  const bad: string[] = [];
  for (const s of SPECIES) {
    for (const level of [1, 5, 15, 34, 50]) {
      const team = toTeamSpec([{ speciesId: s.id, level, exp: 0, shiny: true }, { speciesId: s.id, level, exp: 3 }, { speciesId: 1, level, exp: 0 }]);
      const r = validateTeam(team, SPECIES, MOVES);
      if (!r.ok) bad.push(`${s.name} Lv.${level}: ${r.errors[0]}`);
    }
  }
  expect(bad).toEqual([]);
});
