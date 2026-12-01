import { describe, expect, it, vi } from 'vitest';
import { MOVES, SPECIES } from '../data/index.ts';
import { toTeamSpec } from '../ui/OnlineScreen.tsx';
import { OnlineClient } from './client.ts';
import { loadRecord, recordMatch, saveRecord } from './localRecord.ts';
import { createPeerConnection, HOST_GONE, NETWORK_FAIL, NO_ROOM, PEER_PREFIX, savedGuest, type ConnLike, type PeerLike } from './peerTransport.ts';
import { GameServer } from './server.ts';

/* PeerJS 흉내: 신호 서버(id 목록)와 DataConnection 쌍. 메시지는 JSON으로 복사해 다음 틱에 전달한다 */

class Emitter {
  private handlers = new Map<string, ((arg?: unknown) => void)[]>();
  on(event: string, cb: (arg?: unknown) => void) { this.handlers.set(event, [...(this.handlers.get(event) ?? []), cb]); }
  emit(event: string, arg?: unknown) { for (const h of [...(this.handlers.get(event) ?? [])]) h(arg); }
}

class FakeConn extends Emitter implements ConnLike {
  other: FakeConn | null = null;
  closed = false;
  constructor(readonly peer: string) { super(); }
  send(data: unknown) {
    const copy = JSON.parse(JSON.stringify(data)) as unknown;
    const to = this.other;
    if (!this.closed) setTimeout(() => { if (to && !to.closed) to.emit('data', copy); }, 0);
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.emit('close');
    this.other?.close();
  }
}

class FakeNet {
  peers = new Map<string, FakePeer>();
  conns: FakeConn[] = [];
  down = false;
  private n = 0;
  factory = (id?: string): PeerLike => new FakePeer(this, id ?? `random-${(this.n += 1)}`);
}

class FakePeer extends Emitter implements PeerLike {
  destroyed = false;
  constructor(private net: FakeNet, readonly id: string) {
    super();
    setTimeout(() => {
      if (net.down) return this.emit('error', { type: 'network' });
      if (net.peers.has(id)) return this.emit('error', { type: 'unavailable-id' });
      net.peers.set(id, this);
      this.emit('open', id);
    }, 0);
  }
  connect(id: string): ConnLike {
    const local = new FakeConn(id);
    this.net.conns.push(local);
    setTimeout(() => {
      const remote = this.net.peers.get(id);
      if (!remote || remote.destroyed) return this.emit('error', { type: 'peer-unavailable' });
      const other = new FakeConn(this.id);
      local.other = other;
      other.other = local;
      this.net.conns.push(other);
      remote.emit('connection', other);
      other.emit('open');
      local.emit('open');
    }, 0);
    return local;
  }
  destroy() {
    this.destroyed = true;
    if (this.net.peers.get(this.id) === this) this.net.peers.delete(this.id);
    for (const c of this.net.conns) if (c.peer === this.id || c.other?.peer === this.id) c.close();
  }
  reconnect() {}
}

const makeServer = (code?: string) => new GameServer({ species: SPECIES, moves: MOVES, rng: Math.random, now: () => Date.now(), roomCode: code });

function memoryStorage() {
  const map = new Map<string, string>();
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); }, removeItem: (k: string) => { map.delete(k); } };
}

function player(net: FakeNet, id: string, extra: Record<string, unknown> = {}) {
  const conn = createPeerConnection(id, makeServer, { factory: net.factory, openTimeoutMs: 200, rejoinDelayMs: 5, storage: memoryStorage(), ...extra });
  return { conn, client: new OnlineClient(id, conn.transport) };
}

const team = toTeamSpec([1, 4, 7].map((speciesId) => ({ speciesId, level: 20, exp: 0 })));

async function hostAndGuest(net = new FakeNet()) {
  const a = player(net, 'host-id');
  const b = player(net, 'guest-id');
  a.client.create('방장');
  await vi.waitFor(() => expect(a.client.view?.phase).toBe('waiting'));
  b.client.join(a.client.view!.code.toLowerCase(), '손님');
  await vi.waitFor(() => expect(b.client.view?.phase).toBe('teams'));
  return { net, a, b };
}

describe('PeerJS 통로', () => {
  it('방장이 방을 만들고 손님이 코드로 들어와 팀을 고르고 끝까지 싸운다', async () => {
    const { net, a, b } = await hostAndGuest();
    expect(net.peers.has(PEER_PREFIX + a.client.view!.code)).toBe(true);
    expect(a.client.view!.code).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
    a.client.submitTeam(team);
    b.client.submitTeam(team);
    await vi.waitFor(() => expect(b.client.view?.phase).toBe('battle'));
    for (let i = 0; i < 400 && b.client.view?.phase !== 'finished'; i += 1) {
      for (const c of [a.client, b.client]) {
        const v = c.view;
        if (!v?.you.needsAction) continue;
        const alive = v.you.team.findIndex((m, k) => k !== v.you.active && !m.fainted);
        if (v.you.mustSwitch) c.act({ kind: 'switch', teamIndex: alive });
        else c.act({ kind: 'move', moveIndex: 0 });
      }
      await new Promise((r) => setTimeout(r, 1));
    }
    await vi.waitFor(() => expect(a.client.view?.phase).toBe('finished'));
    expect(b.client.view?.phase).toBe('finished');
    expect(a.client.view?.endReason).toBe('ko');
    expect(a.client.view?.winner).toBe(b.client.view?.winner);
    a.conn.dispose();
    b.conn.dispose();
  });

  it('코드가 이미 쓰이고 있으면 새 코드로 다시 만든다', async () => {
    const net = new FakeNet();
    net.factory(PEER_PREFIX + 'AAAAAA');
    await new Promise((r) => setTimeout(r, 5));
    let calls = 0;
    const a = player(net, 'host-id', { rng: () => (calls++ < 6 ? 0 : 0.5) });
    a.client.create('방장');
    await vi.waitFor(() => expect(a.client.view?.phase).toBe('waiting'));
    expect(a.client.view!.code).not.toBe('AAAAAA');
  });

  it('없는 방에 들어가면 친절한 문구, 신호 서버에 못 닿으면 와이파이 안내', async () => {
    const net = new FakeNet();
    const b = player(net, 'guest-id');
    b.client.join('ZZZZZZ', '손님');
    await vi.waitFor(() => expect(b.client.error).toBe(NO_ROOM));
    net.down = true;
    const a = player(net, 'host-id');
    a.client.create('방장');
    await vi.waitFor(() => expect(a.client.error).toBe(NETWORK_FAIL));
  });

  it('손님은 방장 흉내·방 새로 만들기를 못 하고, 팀은 방장이 검사한다', async () => {
    const { net, a, b } = await hostAndGuest();
    const code = a.client.view!.code;
    const raw = net.factory() as FakePeer;
    await new Promise((r) => setTimeout(r, 5));
    const link = raw.connect(PEER_PREFIX + code) as FakeConn;
    const got: unknown[] = [];
    link.on('data', (d) => got.push(d));
    await new Promise((r) => setTimeout(r, 5));
    link.send({ t: 'leave', playerId: 'host-id', code }); // 방장 흉내
    link.send({ t: 'create', playerId: 'evil', name: 'x' }); // 방 덮어쓰기
    link.send('garbage');
    await new Promise((r) => setTimeout(r, 20));
    expect(got).toEqual([]);
    expect(a.client.view?.phase).toBe('teams');
    expect(a.client.view?.code).toBe(code);
    b.client.submitTeam([{ speciesId: 1, level: 99, moveIds: [1] }, ...team.slice(1)]);
    await vi.waitFor(() => expect(b.client.error).toMatch(/^invalid-team/));
    expect(a.client.view?.teamsReady).toEqual([false, false]);
  });

  it('손님 연결이 끊기면 방장에게 끊김으로 보이고, 손님은 같은 코드로 다시 이어진다', async () => {
    const { net, a, b } = await hostAndGuest();
    const guestLink = net.conns.find((c) => c.peer === PEER_PREFIX + a.client.view!.code && !c.closed)!;
    guestLink.close();
    await vi.waitFor(() => expect(a.client.view?.connected).toEqual([true, false]));
    await vi.waitFor(() => expect(a.client.view?.connected).toEqual([true, true]));
    b.client.submitTeam(team);
    await vi.waitFor(() => expect(a.client.view?.teamsReady).toEqual([false, true]));
  });

  it('새로고침한 손님은 저장해 둔 id로 다시 들어간다', async () => {
    const net = new FakeNet();
    const a = player(net, 'host-id');
    const storage = memoryStorage();
    const b = player(net, 'guest-id', { storage });
    a.client.create('방장');
    await vi.waitFor(() => expect(a.client.view).not.toBeNull());
    b.client.join(a.client.view!.code, '손님');
    await vi.waitFor(() => expect(savedGuest(storage)).toEqual({ code: a.client.view!.code, playerId: 'guest-id' }));
    b.conn.dispose(); // 탭을 닫음(나가기 없이)
    await vi.waitFor(() => expect(a.client.view?.connected[1]).toBe(false));
    const again = createPeerConnection('guest-id', makeServer, { factory: net.factory, storage });
    const client = new OnlineClient('guest-id', again.transport);
    client.reconnect(savedGuest(storage)!.code);
    await vi.waitFor(() => expect(client.view?.phase).toBe('teams'));
    expect(a.client.view?.connected[1]).toBe(true);
  });

  it('방장이 나가면 대전이 끝난다(나가기 = 기권, 그냥 닫으면 안내)', async () => {
    const first = await hostAndGuest();
    first.a.client.submitTeam(team);
    first.b.client.submitTeam(team);
    await vi.waitFor(() => expect(first.b.client.view?.phase).toBe('battle'));
    first.a.client.leave();
    first.a.conn.dispose();
    await vi.waitFor(() => expect(first.b.client.view?.phase).toBe('finished'));
    expect(first.b.client.view?.winner).toBe(1);

    const second = await hostAndGuest();
    second.a.conn.dispose(); // 창을 닫음
    await vi.waitFor(() => expect(second.b.client.error).toBe(HOST_GONE), { timeout: 3000 });
  });
});

describe('이 기기의 전적', () => {
  it('상대별 승패와 점수를 더하고, 이상한 이름도 안전하다', () => {
    let r = loadRecord(memoryStorage());
    r = recordMatch(r, '친구', 1);
    r = recordMatch(r, '친구', 0);
    r = recordMatch(r, '__proto__', 0.5);
    expect(r.opponents['친구']).toEqual({ wins: 1, losses: 1, draws: 0 });
    expect(Object.hasOwn(r.opponents, '__proto__')).toBe(true);
    expect(r.rating).toBeGreaterThan(990);
    const s = memoryStorage();
    saveRecord(r, s);
    expect(loadRecord(s)).toEqual(r);
    s.setItem('oddie-world-record-v1', '{"rating":-5,"opponents":{"a":{"wins":"x"}}}');
    expect(loadRecord(s)).toEqual({ rating: 1000, opponents: {} });
  });
});
