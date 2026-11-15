export const MAX_TEAM = 6;
/** 박스 칸 수: 저장이 계정(200KB) 한도와 불러오기 상한(parseSave)을 넘지 않게 */
export const MAX_BOX = 1000;

/** 내가 가진 오디 한 마리 (전투 밖에서는 이 정도만 기억한다. 체력은 월드에서 항상 가득) */
export interface OwnedOddie {
  speciesId: number;
  level: number;
  /** 현재 레벨에서 모은 경험치 */
  exp: number;
  /** 반짝이 오디(금빛). 옛 저장에는 없다 */
  shiny?: boolean;
}

/** 팀이 차 있으면 박스로 보낸다. 박스도 꽉 차면 넣지 않는다(full: 부른 쪽이 박사에게 보낸다) */
export function addCaught(
  team: OwnedOddie[], box: OwnedOddie[], oddie: OwnedOddie,
): { team: OwnedOddie[]; box: OwnedOddie[]; toBox: boolean; full?: boolean } {
  if (team.length < MAX_TEAM) return { team: [...team, oddie], box, toBox: false };
  if (box.length >= MAX_BOX) return { team, box, toBox: false, full: true };
  return { team, box: [...box, oddie], toBox: true };
}

export function highestLevel(team: readonly OwnedOddie[], fallback = 1): number {
  if (team.length === 0) return fallback;
  return team.reduce((max, oddie) => Math.max(max, oddie.level), 1);
}
