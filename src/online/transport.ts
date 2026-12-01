import type { ClientMessage, ServerMessage } from './protocol.ts';

/**
 * 클라이언트가 서버와 이야기하는 통로: 인터넷은 PeerJS(peerTransport.ts, 방장 브라우저가 서버),
 * 같은 브라우저 탭끼리는 BroadcastChannel(localServer.ts). 방 로직은 이 인터페이스를 모른다.
 */
export interface Transport {
  send(message: ClientMessage): void;
  /** 서버가 이 클라이언트에게 보낸 메시지를 받는다. 돌려주는 함수를 부르면 구독을 끊는다 */
  onMessage(handler: (message: ServerMessage) => void): () => void;
}
