import type { ClientMessage, ServerMessage } from './protocol.ts';
import { generateRoomCode, normalizeCode } from './room.ts';
import type { GameServer, Outbound } from './server.ts';
import type { Transport } from './transport.ts';

/*
 * 인터넷 대전 통로(PeerJS, 무료 공개 신호 서버 · 계정 없음). 방을 만든 브라우저(방장)가 방 로직(GameServer)을
 * 돌리는 서버이고, 손님은 PeerJS DataConnection으로 방장에게 메시지를 보낸다.
 * 방장의 peer id = PEER_PREFIX + 방 코드. 방장은 손님의 메시지를 믿지 않는다:
 * 정해진 종류만 받고, 한 연결은 한 playerId로 묶고, 방장 흉내는 버린다. 팀은 방 로직이 validate.ts로 검사한다.
 */

export const PEER_PREFIX = 'oddie-world-';
export const NETWORK_FAIL = '연결이 안 돼요 — 같은 와이파이가 막혀 있으면 휴대폰 데이터로 해 보세요';
export const NO_ROOM = '방을 찾을 수 없어요. 코드를 다시 확인해 주세요.';
export const HOST_GONE = '방장이 나가서 대전이 끝났어요.';
const RECONNECTING = '연결이 끊겨서 다시 잇는 중…';
const GUEST_KEY = 'oddie-peer-guest';
const CODE_TRIES = 5;
const REJOIN_TRIES = 5;
const GUEST_TYPES: readonly string[] = ['join', 'team', 'action', 'hello', 'leave'];

/** PeerJS의 DataConnection 중 쓰는 부분 */
export interface ConnLike {
  on(event: string, cb: (arg?: unknown) => void): unknown;
  send(data: unknown): unknown;
  close(): void;
}
/** PeerJS의 Peer 중 쓰는 부분 */
export interface PeerLike {
  on(event: string, cb: (arg?: unknown) => void): unknown;
  connect(id: string, options?: Record<string, unknown>): ConnLike;
  destroy(): void;
  reconnect(): void;
  readonly destroyed: boolean;
}
/** id가 없으면 신호 서버가 무작위 id를 준다 */
export type PeerFactory = (id?: string) => PeerLike | Promise<PeerLike>;

const peerjsFactory: PeerFactory = async (id) => {
  const { Peer } = await import('peerjs'); // 대전을 열 때만 내려받는다
  return (id ? new Peer(id, { debug: 0 }) : new Peer({ debug: 0 })) as unknown as PeerLike;
};

export interface PeerOptions {
  factory?: PeerFactory;
  tickMs?: number;
  /** 방 코드 난수 */
  rng?: () => number;
  /** 신호 서버·연결이 이 안에 안 열리면 실패 */
  openTimeoutMs?: number;
  /** 손님이 끊긴 뒤 다시 잇기 전에 기다리는 시간 */
  rejoinDelayMs?: number;
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
}

export interface PeerConnection {
  transport: Transport;
  dispose(): void;
}

function sessionStore(): PeerOptions['storage'] {
  try { return globalThis.sessionStorage ?? null; } catch { return null; }
}

/** 새로고침한 손님이 다시 들어갈 방(같은 탭에서만) */
export function savedGuest(storage = sessionStore()): { code: string; playerId: string } | null {
  try {
    const value = JSON.parse(storage?.getItem(GUEST_KEY) ?? 'null') as { code?: unknown; playerId?: unknown } | null;
    return value && typeof value.code === 'string' && typeof value.playerId === 'string' ? { code: value.code, playerId: value.playerId } : null;
  } catch { return null; }
}

/** 손님이 보낸 것이 방장이 받을 수 있는 메시지인지 */
function isGuestMessage(raw: unknown): raw is ClientMessage {
  if (typeof raw !== 'object' || raw === null) return false;
  const { t, playerId, code } = raw as Record<string, unknown>;
  return typeof t === 'string' && GUEST_TYPES.includes(t) && typeof playerId === 'string'
    && playerId.length > 0 && playerId.length <= 64 && typeof code === 'string' && code.length <= 16;
}

function isServerMessage(raw: unknown): raw is ServerMessage {
  if (typeof raw !== 'object' || raw === null) return false;
  const { t, view } = raw as Record<string, unknown>;
  return (t === 'state' && typeof view === 'object' && view !== null) || t === 'error';
}

/** 'open'이 오거나 오류·시간 초과까지 기다린다 */
function waitOpen(target: PeerLike | ConnLike, timeoutMs: number, errorSource: PeerLike | ConnLike = target): Promise<'open' | string> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (result: string) => { if (!done) { done = true; clearTimeout(timer); resolve(result); } };
    const timer = setTimeout(() => finish('timeout'), timeoutMs);
    target.on('open', () => finish('open'));
    errorSource.on('error', (err) => finish(String((err as { type?: unknown } | undefined)?.type ?? 'error')));
  });
}

export function createPeerConnection(
  playerId: string, makeServer: (code: string) => GameServer, options: PeerOptions = {},
): PeerConnection {
  const factory = options.factory ?? peerjsFactory;
  const rng = options.rng ?? Math.random;
  const openTimeoutMs = options.openTimeoutMs ?? 15_000;
  const rejoinDelayMs = options.rejoinDelayMs ?? 2_000;
  const storage = options.storage === undefined ? sessionStore() : options.storage;
  const handlers = new Set<(message: ServerMessage) => void>();
  const emit = (message: ServerMessage) => { for (const handler of [...handlers]) handler(message); };
  const fail = (detail = NETWORK_FAIL) => emit({ t: 'error', reason: 'network', detail });

  let disposed = false;
  let peer: PeerLike | null = null;
  // ---- 방장 ----
  let server: GameServer | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  const guests = new Map<string, ConnLike>();
  // ---- 손님 ----
  let conn: ConnLike | null = null;
  let ready = false;
  let connecting = false;
  let roomCode: string | null = null;
  let finished = false;
  let queue: ClientMessage[] = [];
  /** 지금 연결을 잇는 중인 곳의 peer 오류(방이 없음 등)를 받는다 */
  let onPeerError: ((type: string) => void) | null = null;

  const remember = (code: string | null) => {
    try {
      if (code) storage?.setItem(GUEST_KEY, JSON.stringify({ code, playerId }));
      else storage?.removeItem(GUEST_KEY);
    } catch {
      // 저장소를 못 써도 대전은 된다(새로고침 뒤 재접속만 안 된다)
    }
  };

  const dispatch = (outbound: Outbound[]) => {
    for (const { to, message } of outbound) {
      if (to === playerId) emit(message);
      else guests.get(to)?.send(message);
    }
  };

  function acceptGuest(guest: ConnLike) {
    let bound: string | null = null;
    guest.on('data', (raw) => {
      if (!server || !isGuestMessage(raw) || raw.playerId === playerId) return; // 방장 흉내·이상한 메시지는 버린다
      if (bound === null) bound = raw.playerId;
      else if (raw.playerId !== bound) return; // 한 연결은 한 사람
      guests.set(bound, guest); // 다시 이은 손님은 새 연결로 받는다
      dispatch(server.handle(raw));
    });
    guest.on('close', () => {
      if (bound === null || guests.get(bound) !== guest) return;
      guests.delete(bound);
      if (server) dispatch(server.disconnect(bound)); // 제한시간 안에 돌아오지 않으면 room.ts가 기권패로 끝낸다
    });
  }

  async function host(message: ClientMessage) {
    for (let attempt = 0; attempt < CODE_TRIES; attempt += 1) {
      const code = generateRoomCode(rng);
      let candidate: PeerLike;
      try { candidate = await factory(PEER_PREFIX + code); } catch { return fail(); }
      const result = await waitOpen(candidate, openTimeoutMs);
      if (disposed) { candidate.destroy(); return; }
      if (result === 'unavailable-id') { candidate.destroy(); continue; } // 누가 쓰는 코드: 새 코드로
      if (result !== 'open') { candidate.destroy(); return fail(); }
      peer = candidate;
      server = makeServer(code);
      candidate.on('connection', (guest) => acceptGuest(guest as ConnLike));
      // 신호 서버와만 끊긴 것: 이어진 손님은 그대로이고, 다시 붙어야 새 손님·재접속을 받는다
      candidate.on('disconnected', () => { if (!disposed && !candidate.destroyed) candidate.reconnect(); });
      timer = setInterval(() => { if (server) dispatch(server.tick()); }, options.tickMs ?? 1000);
      dispatch(server.handle(message));
      return;
    }
    fail();
  }

  async function ensureGuestPeer(): Promise<PeerLike | null> {
    if (peer && !peer.destroyed) return peer;
    let candidate: PeerLike;
    try { candidate = await factory(); } catch { return null; }
    candidate.on('error', (err) => onPeerError?.(String((err as { type?: unknown } | undefined)?.type ?? 'error')));
    const result = await waitOpen(candidate, openTimeoutMs);
    if (result !== 'open' || disposed) { candidate.destroy(); return null; }
    candidate.on('disconnected', () => { if (!disposed && !candidate.destroyed) candidate.reconnect(); });
    peer = candidate;
    return candidate;
  }

  /** attempt 0은 처음 들어가기, 1 이상은 끊긴 뒤 다시 잇기 */
  async function connectGuest(attempt: number) {
    connecting = true;
    ready = false;
    const code = roomCode;
    const self = await ensureGuestPeer();
    if (disposed || code !== roomCode) return;
    if (!self) { connecting = false; return fail(); }
    const link = self.connect(PEER_PREFIX + code, { reliable: true, serialization: 'json' });
    conn = link;
    const result = await new Promise<string>((resolve) => {
      onPeerError = resolve; // 방이 없음(peer-unavailable)이나 신호 서버 문제
      void waitOpen(link, openTimeoutMs).then(resolve);
    });
    onPeerError = null;
    if (disposed || conn !== link) return;
    connecting = false;
    if (result !== 'open') {
      conn = null;
      link.close();
      if (result === 'peer-unavailable') { // 방장이 없다
        remember(null);
        roomCode = null;
        return emit(attempt === 0 ? { t: 'error', reason: 'no-room', detail: NO_ROOM } : { t: 'error', reason: 'network', detail: HOST_GONE });
      }
      if (attempt > 0 && attempt < REJOIN_TRIES) return rejoinLater(attempt + 1);
      return fail();
    }
    ready = true;
    link.on('data', (raw) => {
      if (conn !== link || !isServerMessage(raw)) return;
      if (raw.t === 'state') {
        finished = raw.view.phase === 'finished';
        remember(finished ? null : raw.view.code);
      } else if (raw.reason === 'not-seated') remember(null); // 새로고침 재접속인데 내 자리가 없다
      emit(raw);
    });
    link.on('close', () => {
      if (conn !== link) return;
      conn = null;
      ready = false;
      if (!disposed && !finished && roomCode) rejoinLater(1);
    });
    const pending = queue;
    queue = [];
    for (const message of pending) link.send(message);
  }

  function rejoinLater(attempt: number) {
    fail(RECONNECTING);
    setTimeout(() => {
      if (disposed || !roomCode || conn) return;
      queue = [{ t: 'hello', playerId, code: roomCode }];
      void connectGuest(attempt);
    }, rejoinDelayMs);
  }

  function guestSend(message: ClientMessage) {
    const target = normalizeCode(String((message as { code?: unknown }).code ?? ''));
    if (message.t === 'leave') { remember(null); finished = true; }
    if (target === roomCode && conn && ready) { conn.send(message); return; }
    if (target === roomCode && connecting) { queue.push(message); return; }
    if (message.t !== 'join' && message.t !== 'hello') return; // 이어지기 전에 보낼 것은 들어가기뿐이다
    conn?.close();
    conn = null;
    roomCode = target;
    finished = false;
    queue = [message];
    void connectGuest(0);
  }

  return {
    transport: {
      send(message) {
        if (disposed) return;
        if (server) { dispatch(server.handle(message)); return; }
        if (message.t === 'create') { if (!peer) void host(message); return; }
        guestSend(message);
      },
      onMessage(handler) {
        handlers.add(handler);
        return () => { handlers.delete(handler); };
      },
    },
    dispose() {
      disposed = true;
      clearInterval(timer);
      handlers.clear();
      const closing = peer;
      conn?.close();
      // 방장은 나가기(기권) 결과가 손님에게 닿을 시간을 조금 준 뒤 닫는다
      if (closing) setTimeout(() => closing.destroy(), server ? 500 : 0);
    },
  };
}
