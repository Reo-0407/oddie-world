import { parseSave, type SaveData } from './save.ts';

/*
 * 저장 코드: 저장을 글자로 옮겨 다른 기기·브라우저에 붙여 넣는다.
 * 모양: ODW1.<z|b>.<검사값 8자>.<base64url>
 *   z = gzip(CompressionStream)으로 줄인 것, b = 줄이지 않은 것(CompressionStream이 없는 브라우저)
 *   검사값 = 저장 JSON(UTF-8)의 FNV-1a 32비트. 한 글자라도 바뀌면 거의 확실히 걸린다.
 */

const PREFIX = 'ODW1';
/** 풀었을 때 이보다 크면 저장이 아니다(가장 큰 저장도 이보다 훨씬 작다) */
const MAX_JSON_BYTES = 2 * 1024 * 1024;

export type DecodeResult = { ok: true; save: SaveData } | { ok: false; message: string };

function fnv1a(bytes: Uint8Array): string {
  let hash = 0x811c9dc5;
  for (const byte of bytes) hash = Math.imul(hash ^ byte, 0x01000193);
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
  try {
    const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(binary, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

/** 스트림을 끝까지 읽는다. limit를 넘으면 null(압축 폭탄 막기) */
async function readAll(stream: ReadableStream<Uint8Array>, limit: number): Promise<Uint8Array | null> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) { void reader.cancel(); return null; }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length; }
  return out;
}

const streamOf = (bytes: Uint8Array) => new Blob([bytes as BlobPart]).stream();

export async function encodeSaveCode(save: SaveData, { compress = typeof CompressionStream !== 'undefined' } = {}): Promise<string> {
  const json = new TextEncoder().encode(JSON.stringify(save));
  const sum = fnv1a(json);
  if (compress) {
    const packed = await readAll(streamOf(json).pipeThrough(new CompressionStream('gzip')), Infinity);
    if (packed) return `${PREFIX}.z.${sum}.${toBase64Url(packed)}`;
  }
  return `${PREFIX}.b.${sum}.${toBase64Url(json)}`;
}

export async function decodeSaveCode(code: string): Promise<DecodeResult> {
  const bad = (message = '저장 코드가 아니거나 잘렸어요. 처음부터 끝까지 다시 복사해 주세요.'): DecodeResult => ({ ok: false, message });
  const parts = code.replace(/\s+/g, '').split('.');
  if (parts.length !== 4 || parts[0] !== PREFIX || (parts[1] !== 'z' && parts[1] !== 'b') || !/^[0-9a-f]{8}$/.test(parts[2])) return bad();
  const body = fromBase64Url(parts[3]);
  if (!body) return bad();
  let json: Uint8Array | null = body;
  if (parts[1] === 'z') {
    if (typeof DecompressionStream === 'undefined') return bad('이 브라우저는 압축된 저장 코드를 못 읽어요. 다른 브라우저로 해 보세요.');
    try {
      json = await readAll(streamOf(body).pipeThrough(new DecompressionStream('gzip')), MAX_JSON_BYTES);
    } catch {
      return bad();
    }
  }
  if (!json || json.length > MAX_JSON_BYTES || fnv1a(json) !== parts[2]) return bad();
  const save = parseSave(new TextDecoder().decode(json));
  return save ? { ok: true, save } : bad('저장 코드는 맞는데 이 게임의 저장으로 읽을 수 없어요.');
}
