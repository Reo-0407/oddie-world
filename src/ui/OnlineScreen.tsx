import { useEffect, useReducer, useRef, useState } from 'react';
import { MOVES, SPECIES, speciesById } from '../data/index.ts';
import type { BattleEvent } from '../engine/types.ts';
import { createBattlePokemon } from '../game/factory.ts';
import type { OwnedOddie } from '../game/owned.ts';
import { OnlineClient } from '../online/client.ts';
import { createLocalBus } from '../online/localServer.ts';
import type { PublicMon, RoomView, TeamSpec } from '../online/protocol.ts';
import { GameServer } from '../online/server.ts';
import { createPeerConnection, savedGuest } from '../online/peerTransport.ts';
import { loadRecord, recordMatch, saveRecord, totals } from '../online/localRecord.ts';
import type { Transport } from '../online/transport.ts';
import { MAX_LEVEL, TEAM_SIZE } from '../online/validate.ts';
import { eventMessage } from './messages.ts';
import { OddieArt, typeColor } from './OddieArt.tsx';

interface Props {
  name: string;
  /** 내 팀과 박스: 여기서 3마리를 고른다 */
  owned: OwnedOddie[];
  onClose: () => void;
}

const END_TEXT = { ko: '쓰러뜨렸다', timeout: '시간 초과', forfeit: '기권', disconnect: '연결이 끊김' } as const;

/** 메시지는 "내가 0번 쪽"이라고 보고 만들어져 있어서, 1번 자리면 쪽을 뒤집는다 */
function flip(event: BattleEvent): BattleEvent {
  return 'side' in event ? ({ ...event, side: event.side === 0 ? 1 : 0 } as BattleEvent) : event;
}

export function toTeamSpec(picked: OwnedOddie[]): TeamSpec {
  return picked.map((oddie) => {
    const level = Math.min(oddie.level, MAX_LEVEL);
    const pokemon = createBattlePokemon(speciesById(oddie.speciesId), level, MOVES);
    return { speciesId: oddie.speciesId, level, moveIds: pokemon.moves.map((move) => move.id) };
  });
}

/** 대전 무대의 한쪽. turn이 바뀔 때마다 다시 마운트돼서 맞는 연출이 한 번씩 돈다 */
function Fighter({ side, mon, hpPct, events, turn }: {
  side: 0 | 1; mon: PublicMon; hpPct: number; events: BattleEvent[]; turn: number;
}) {
  const hits = events.flatMap((e) => (
    (e.t === 'damage' || e.t === 'confusionHit' || e.t === 'delayedHit' || e.t === 'recoil' || e.t === 'statusDamage') && e.side === side ? [e.amount] : []
  ));
  const attacked = events.some((e) => e.t === 'move' && e.side === side);
  return (
    <div className={`pvp-side pvp-${side === 0 ? 'me' : 'foe'}`}>
      <div className="pvp-plate">
        <strong>{mon.name} <small>Lv.{mon.level}</small></strong>
        <div className="hp-bar"><div className={`hp-fill ${hpPct < 25 ? 'low' : ''}`} style={{ width: `${hpPct}%` }} /></div>
      </div>
      <div key={turn} className={`pvp-mon${attacked ? ' lunge' : ''}${hits.length ? ' hurt' : ''}${mon.fainted ? ' down' : ''}`} style={{ filter: `drop-shadow(0 0 8px ${typeColor(mon.types[0])})` }}>
        <OddieArt speciesId={mon.speciesId} name={mon.name} types={mon.types} size={side === 0 ? 120 : 140} />
        {/* 상대 쪽 피해량은 서버가 퍼센트로 보낸다 */}
        {hits.map((amount, i) => <span key={i} className="pvp-dmg" style={{ animationDelay: `${0.2 + i * 0.25}s` }}>-{amount}{side === 1 ? '%' : ''}</span>)}
      </div>
    </div>
  );
}

type Mode = 'internet' | 'local';

const makeServer = (roomCode?: string) => new GameServer({
  species: SPECIES, moves: MOVES, rng: Math.random, now: () => Date.now(), replyUnknownRoom: false, roomCode,
});

/**
 * 친구 대전. 기본은 인터넷(PeerJS: 방을 만든 브라우저가 서버). 연결이 안 되면 같은 브라우저의 다른 탭끼리 하는
 * 로컬 모드로 바꿀 수 있다. 어느 쪽이든 화면은 OnlineClient만 본다. 전적은 이 기기에만 남는다.
 */
export function OnlineScreen({ name, owned, onClose }: Props) {
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const [nameInput, setNameInput] = useState(name);
  const [code, setCode] = useState('');
  const [picked, setPicked] = useState<number[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const [client, setClient] = useState<OnlineClient | null>(null);
  const [mode, setMode] = useState<Mode>('internet');
  const [record, setRecord] = useState(loadRecord);
  const recorded = useRef<string | null>(null);

  // StrictMode에서 효과가 두 번 돌아도 안전하도록 통로와 클라이언트는 효과 안에서 만들고 거기서 정리한다
  useEffect(() => {
    let transport: Transport;
    let disposeTransport: () => void;
    // 새로고침한 손님이면 같은 id로 저장해 둔 방에 다시 들어간다
    const saved = mode === 'internet' ? savedGuest() : null;
    const playerId = saved?.playerId ?? crypto.randomUUID(); // 통로와 클라이언트가 같은 id를 써야 메시지가 맞게 전달된다
    if (mode === 'internet') {
      const connection = createPeerConnection(playerId, makeServer);
      transport = connection.transport;
      disposeTransport = connection.dispose;
    } else {
      const bus = createLocalBus(playerId, () => makeServer());
      transport = bus.transport;
      disposeTransport = bus.dispose;
    }
    const created = new OnlineClient(playerId, transport);
    const off = created.subscribe(rerender);
    setClient(created);
    setPicked([]);
    if (saved) created.reconnect(saved.code);
    const clock = setInterval(() => setNow(Date.now()), 500);
    return () => {
      off();
      clearInterval(clock);
      created.leave();
      created.dispose();
      disposeTransport();
    };
  }, [mode]);

  // 전투까지 간 판이 끝나면 이 기기의 전적에 한 번 더한다(방장·손님이 각자 자기 기기에)
  const view: RoomView | null = client?.view ?? null;
  useEffect(() => {
    if (!view || view.phase !== 'finished' || view.you.team.length === 0 || recorded.current === view.code) return;
    recorded.current = view.code;
    const foeName = view.names[view.seat === 0 ? 1 : 0] ?? '';
    const next = recordMatch(loadRecord(), foeName, view.winner === null ? 0.5 : view.winner === view.seat ? 1 : 0);
    saveRecord(next);
    setRecord(next);
  }, [view]);
  // 방이 생기면 "연결하는 중" 안내를 지운다
  const roomCode = view?.code;
  useEffect(() => { if (roomCode) setNotice(null); }, [roomCode]);

  // 박스까지 다 보여 주되 강한 순으로
  const candidates = owned.filter((oddie) => oddie.level >= 1).sort((a, b) => b.level - a.level);
  // 팀을 냈는지는 서버가 정한다(재접속해도 맞고, 서버가 팀을 거절하면 다시 고를 수 있다)
  const submittedTeam = view?.teamsReady[view.seat] ?? false;

  const createRoom = () => {
    if (client) client.error = null;
    if (mode === 'internet') setNotice('방을 만드는 중…');
    client?.create(nameInput.trim() || name);
  };
  const joinRoom = () => {
    if (client) client.error = null;
    if (mode === 'internet') {
      setNotice('연결하는 중…');
      client?.join(code, nameInput.trim() || name);
      return;
    }
    setNotice(null);
    client?.join(code, nameInput.trim() || name);
    setTimeout(() => {
      if (!client?.view && !client?.error) setNotice('방을 찾을 수 없어요. 같은 브라우저의 다른 탭에서 만든 방만 들어갈 수 있어요.');
      rerender();
    }, 1500);
  };
  const sum = totals(record);
  const games = (r: { wins: number; losses: number; draws: number }) => r.wins + r.losses + r.draws;
  const foes = Object.entries(record.opponents).sort((a, b) => games(b[1]) - games(a[1])).slice(0, 10);
  const recordBox = (
    <div className="ranking" aria-label="이 기기의 전적">
      <p className="online-note">이 기기의 전적 · 점수 {record.rating} · {sum.wins}승 {sum.losses}패{sum.draws ? ` ${sum.draws}무` : ''}</p>
      {foes.length > 0 && <ol>{foes.map(([foe, r]) => <li key={foe}>{foe} · {r.wins}승 {r.losses}패{r.draws ? ` ${r.draws}무` : ''}</li>)}</ol>}
    </div>
  );

  const togglePick = (index: number) => {
    setPicked((current) => current.includes(index)
      ? current.filter((i) => i !== index)
      : current.length < TEAM_SIZE ? [...current, index] : current);
  };

  let body;
  if (!view) {
    body = (
      <>
        <div className="menu-row" role="group" aria-label="연결 방식">
          <button className={mode === 'internet' ? 'selected' : ''} aria-pressed={mode === 'internet'} onClick={() => { setNotice(null); setMode('internet'); }}>인터넷</button>
          <button className={mode === 'local' ? 'selected' : ''} aria-pressed={mode === 'local'} onClick={() => { setNotice(null); setMode('local'); }}>같은 브라우저 탭</button>
        </div>
        <label className="name-field">
          이름
          <input value={nameInput} maxLength={12} onChange={(event) => setNameInput(event.target.value)} />
        </label>
        <button className="wide" onClick={createRoom}>방 만들기</button>
        <label className="name-field">
          방 코드로 참가
          <input value={code} maxLength={6} placeholder="6자리 코드" onChange={(event) => setCode(event.target.value.toUpperCase())} />
        </label>
        <button className="wide" disabled={code.trim().length !== 6} onClick={joinRoom}>참가</button>
        {mode === 'internet' ? (
          <p className="online-note">인터넷으로 어디서든 친구와 대전해요. 방을 만들고 코드를 알려 주세요. 방을 만든 사람이 창을 닫으면 대전이 끝나요.</p>
        ) : (
          <p className="online-note">같은 브라우저의 다른 탭끼리만 대전할 수 있어요. 한 탭에서 방을 만들고, 다른 탭에서 코드를 입력하세요.</p>
        )}
        {recordBox}
      </>
    );
  } else if (view.phase === 'waiting') {
    body = (
      <>
        <p>친구에게 이 코드를 알려 주세요</p>
        <p className="room-code">{view.code}</p>
        <p className="online-note">기다리는 중…</p>
      </>
    );
  } else if (view.phase === 'teams') {
    body = (
      <>
        <p>방 {view.code} · {view.names[0]} vs {view.names[1] ?? '…'}</p>
        <p>대전에 나갈 오디 {TEAM_SIZE}마리를 골라 주세요 ({picked.length}/{TEAM_SIZE})</p>
        {submittedTeam ? <p className="online-note">상대가 팀을 고르는 중…</p> : (
          <>
            <div className="team">
              {candidates.map((oddie, index) => (
                <button
                  key={index}
                  className={picked.includes(index) ? 'selected' : ''}
                  aria-pressed={picked.includes(index)}
                  onClick={() => togglePick(index)}
                >
                  <OddieArt speciesId={oddie.speciesId} name={speciesById(oddie.speciesId).name} types={speciesById(oddie.speciesId).types} size={40} />
                  {oddie.shiny && '✨'}{speciesById(oddie.speciesId).name} Lv.{Math.min(oddie.level, MAX_LEVEL)}
                </button>
              ))}
            </div>
            <button
              className="wide"
              disabled={picked.length !== TEAM_SIZE}
              onClick={() => client?.submitTeam(toTeamSpec(picked.map((i) => candidates[i])))}
            >
              이 팀으로 준비
            </button>
            {candidates.length < TEAM_SIZE && <p className="online-note">오디가 {TEAM_SIZE}마리 이상 있어야 해요. 월드에서 더 잡아 오세요.</p>}
          </>
        )}
      </>
    );
  } else {
    const me = view.you.team[view.you.active];
    const foe = view.foe.team[view.foe.active];
    const seconds = view.deadline ? Math.max(0, Math.ceil((view.deadline - now) / 1000)) : null;
    const events = view.lastEvents.map((event) => (view.seat === 0 ? event : flip(event)));
    const lines = events.map(eventMessage).filter((text): text is string => text !== null);
    body = (
      <>
        <p className="online-note">{view.names[view.seat === 0 ? 1 : 0]} · 상대 오디 {view.foe.team.filter((mon) => mon?.fainted).length}/{TEAM_SIZE} 쓰러짐</p>
        <div className="pvp-arena">
          {foe && <Fighter side={1} mon={foe} hpPct={foe.hpPct} events={events} turn={view.turn} />}
          {me && <Fighter side={0} mon={me} hpPct={(me.hp / me.maxHp) * 100} events={events} turn={view.turn} />}
        </div>
        <p className="online-note">{me?.name} {me?.hp} / {me?.maxHp}</p>
        <div className="message" aria-live="polite">
          {view.phase === 'finished'
            ? (view.winner === null ? '무승부' : view.winner === view.seat ? '이겼다!' : '졌다…') + ` (${view.endReason ? END_TEXT[view.endReason] : ''})`
            : lines.length > 0 ? lines.join(' ') : '대전 시작!'}
        </div>
        {view.phase === 'finished' && recordBox}
        {view.phase === 'battle' && (
          <>
            {seconds !== null && <p className="online-note">남은 시간 {seconds}초{view.connected[view.seat === 0 ? 1 : 0] ? '' : ' · 상대 연결 끊김'}</p>}
            {view.you.submitted && <p className="online-note">상대의 행동을 기다리는 중…</p>}
            {view.you.needsAction && (
              <>
                {!view.you.mustSwitch && !me.fainted && (
                  <div className="moves">
                    {me.moves.map((move, moveIndex) => (
                      <button key={move.id} className="move" style={{ borderColor: typeColor(move.type), background: `${typeColor(move.type)}55` }} onClick={() => client?.act({ kind: 'move', moveIndex })}>
                        {move.name}<small>{move.power > 0 ? `위력 ${move.power}` : '변화'}</small>
                      </button>
                    ))}
                  </div>
                )}
                <div className="team">
                  {view.you.team.map((mon, teamIndex) => teamIndex !== view.you.active && !mon.fainted && (
                    <button key={teamIndex} onClick={() => client?.act({ kind: 'switch', teamIndex })}>
                      {view.you.mustSwitch ? '내보내기' : '교체'}: {mon.name} ({mon.hp}/{mon.maxHp})
                    </button>
                  ))}
                </div>
              </>
            )}
          </>
        )}
      </>
    );
  }

  return (
    <main className="screen online">
      <h1>친구 대전</h1>
      {body}
      {mode === 'internet' && !view && client?.error?.startsWith('연결이 안 돼요') && (
        <button className="wide" onClick={() => setMode('local')}>인터넷 연결이 안 돼요: 같은 브라우저 탭 모드로 바꾸기</button>
      )}
      {(client?.error || notice) && <p className="online-error" role="alert">{client?.error ?? notice}</p>}
      <button className="wide" onClick={onClose}>{view?.phase === 'finished' ? '나가기' : '돌아가기'}</button>
    </main>
  );
}
