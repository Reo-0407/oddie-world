import { useEffect, useRef } from 'react';
import { PLAYER_LOOKS, drawCharacter } from '../overworld/sprites.ts';
import type { Dir } from '../overworld/maps/types.ts';

const SCALE = 3;
const DIRS: Dir[] = ['down', 'right', 'up', 'left'];

/** 캐릭터 그림이 제자리에서 걷는 미리보기(월드와 같은 그리기 함수) */
function LookPreview({ index }: { index: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current?.getContext('2d');
    if (!c) return;
    let t = 0;
    const draw = () => {
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.clearRect(0, 0, 32 * SCALE, 40 * SCALE);
      c.setTransform(SCALE, 0, 0, SCALE, 0, 0);
      c.imageSmoothingEnabled = false;
      drawCharacter(c, PLAYER_LOOKS[index], DIRS[Math.floor(t / 8) % 4], 1 + (t % 2), 0, 4);
      t += 1;
    };
    draw();
    const id = window.setInterval(draw, 180);
    return () => window.clearInterval(id);
  }, [index]);
  return <canvas ref={ref} className="look-preview" width={32 * SCALE} height={40 * SCALE} aria-label="캐릭터 미리보기" />;
}

/** 6색 캐릭터 고르기 + 미리보기 */
export function LookPicker({ value, onChange }: { value: number; onChange: (i: number) => void }) {
  return (
    <div>
      <LookPreview index={value} />
      <div className="look-pick" role="radiogroup" aria-label="캐릭터 색">
        {PLAYER_LOOKS.map((look, i) => (
          <button
            key={i} type="button" role="radio" aria-checked={value === i} aria-label={`캐릭터 ${i + 1}`}
            className={value === i ? 'selected' : ''} onClick={() => onChange(i)}
          >
            <span style={{ display: 'block', width: 28, height: 28, borderRadius: '50%', background: `linear-gradient(${look.hair} 0 40%, ${look.shirt} 40% 100%)` }} />
          </button>
        ))}
      </div>
    </div>
  );
}
