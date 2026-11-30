import {
  BOARD_SIZE,
  CAR_IDS,
  HERO_ID,
  TRUCK_IDS,
  getDifficultyTier,
} from './catalog';
import { encodeBoard } from './codec';
import { canonicalBoardKey, computeStratifiedRanges } from './generator';
import { solveBoard } from './solver';
import type { Board, PuzzleCard, Vehicle } from './types';

export interface PuzzleDbIndex {
  recordSize: number;
  total: number;
  counts: Record<string, number>;
}

const RECORD_SIZE = 16;
const CHUNK_RECORDS = 256; // 4,096 bytes per HTTP Range request

let indexPromise: Promise<PuzzleDbIndex | null> | null = null;
let cachedIndex: PuzzleDbIndex | null = null;

interface IndexedRecord {
  index: number;
  bytes: Uint8Array;
}

// Per-move-count shuffled queue of indexed 16-byte records ready to deal in 0ms
const recordPools = new Map<number, IndexedRecord[]>();
// Track which chunk indices were already fetched per move count so we cycle the whole file
const fetchedChunks = new Map<number, Set<number>>();
// Small files (<= 256 records) are cached in full after 1 fetch
const fullFileCache = new Map<number, Uint8Array>();

function shuffleInPlace<T>(arr: T[]): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

export function decodeRecordToBoard(record: Uint8Array): Board {
  const carIds = shuffleInPlace([...CAR_IDS]);
  const truckIds = shuffleInPlace([...TRUCK_IDS]);
  let carIdx = 0;
  let truckIdx = 0;

  const vehicles: Vehicle[] = [];
  for (let i = 0; i < RECORD_SIZE; i++) {
    const b = record[i];
    if (b === 0xff) break;
    const isTruck = (b & 0x80) !== 0;
    const isVert = (b & 0x40) !== 0;
    const cell = b & 0x3f;
    const row = Math.floor(cell / BOARD_SIZE);
    const col = cell % BOARD_SIZE;

    if (i === 0) {
      vehicles.push({
        id: HERO_ID,
        row,
        col,
        length: 2,
        orientation: 'H',
      });
    } else if (isTruck) {
      vehicles.push({
        id: truckIds[truckIdx++],
        row,
        col,
        length: 3,
        orientation: isVert ? 'V' : 'H',
      });
    } else {
      vehicles.push({
        id: carIds[carIdx++],
        row,
        col,
        length: 2,
        orientation: isVert ? 'V' : 'H',
      });
    }
  }

  return { vehicles };
}

export async function loadDbIndex(): Promise<PuzzleDbIndex | null> {
  if (cachedIndex) return cachedIndex;
  if (!indexPromise) {
    indexPromise = fetch('/db/index.json')
      .then((res) => (res.ok ? (res.json() as Promise<PuzzleDbIndex>) : null))
      .then((data) => {
        cachedIndex = data;
        return data;
      })
      .catch(() => null);
  }
  return indexPromise;
}

function moveFileUrl(moves: number): string {
  return `/db/m${String(moves).padStart(2, '0')}.bin`;
}

function splitRecords(bytes: Uint8Array, startRecordIndex: number): IndexedRecord[] {
  const count = Math.floor(bytes.byteLength / RECORD_SIZE);
  const out: IndexedRecord[] = new Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = {
      index: startRecordIndex + i,
      bytes: bytes.subarray(i * RECORD_SIZE, (i + 1) * RECORD_SIZE),
    };
  }
  return shuffleInPlace(out);
}

async function refillPool(moves: number, totalCount: number): Promise<boolean> {
  if (totalCount <= 0) return false;

  // Small files (<= 4 KB): fetch once and cache in memory
  if (totalCount <= CHUNK_RECORDS) {
    let buf = fullFileCache.get(moves);
    if (!buf) {
      try {
        const res = await fetch(moveFileUrl(moves));
        if (!res.ok) return false;
        buf = new Uint8Array(await res.arrayBuffer());
        fullFileCache.set(moves, buf);
      } catch {
        return false;
      }
    }
    recordPools.set(moves, splitRecords(buf, 0));
    return true;
  }

  // Large files: fetch a random 4 KB (256-puzzle) slice via HTTP Range request
  const numChunks = Math.ceil(totalCount / CHUNK_RECORDS);
  let used = fetchedChunks.get(moves);
  if (!used || used.size >= numChunks) {
    used = new Set<number>();
    fetchedChunks.set(moves, used);
  }

  let chunkIdx = Math.floor(Math.random() * numChunks);
  for (let tries = 0; tries < 12 && used.has(chunkIdx); tries++) {
    chunkIdx = Math.floor(Math.random() * numChunks);
  }
  if (used.has(chunkIdx)) {
    for (let c = 0; c < numChunks; c++) {
      if (!used.has(c)) {
        chunkIdx = c;
        break;
      }
    }
  }
  used.add(chunkIdx);

  const startRecord = chunkIdx * CHUNK_RECORDS;
  const endRecord = Math.min(totalCount, startRecord + CHUNK_RECORDS);
  const startByte = startRecord * RECORD_SIZE;
  const endByte = endRecord * RECORD_SIZE - 1;

  try {
    const res = await fetch(moveFileUrl(moves), {
      headers: { Range: `bytes=${startByte}-${endByte}` },
    });
    if (!res.ok && res.status !== 206) return false;
    const raw = new Uint8Array(await res.arrayBuffer());
    // If server ignored Range and returned the full file (200 OK), slice the requested window
    const slice =
      res.status === 200 && raw.byteLength > endByte - startByte + 1
        ? raw.subarray(startByte, endByte + 1)
        : raw;
    recordPools.set(moves, splitRecords(slice, startRecord));
    return true;
  } catch {
    return false;
  }
}

async function pickForExactMoves(
  moves: number,
  totalCount: number,
  existingKeys: Set<string>,
  cardNumber: number,
  solvedIndices?: Set<number>
): Promise<PuzzleCard | null> {
  // Try up to 2 chunk refills to find an unseen & unsolved puzzle
  for (let refill = 0; refill < 2; refill++) {
    let pool = recordPools.get(moves);
    if (!pool || pool.length === 0) {
      const ok = await refillPool(moves, totalCount);
      if (!ok) return null;
      pool = recordPools.get(moves);
      if (!pool || pool.length === 0) return null;
    }

    while (pool.length > 0) {
      const rec = pool.pop()!;
      if (solvedIndices?.has(rec.index)) continue;

      const board = decodeRecordToBoard(rec.bytes);
      const key = canonicalBoardKey(board);
      if (existingKeys.has(key)) continue;

      const sol = solveBoard(board, 150000);
      if (!sol.solvable) continue;

      existingKeys.add(key);
      const code = encodeBoard(board);
      return {
        id: `${code}-${cardNumber}`,
        cardNumber,
        code,
        board,
        moves: sol.moves,
        moveCount: sol.moveCount,
        difficulty: getDifficultyTier(sol.moveCount),
        dbIndex: rec.index,
      };
    }

    // Small file exhausted of unseen puzzles
    if (totalCount <= CHUNK_RECORDS) break;
  }

  return null;
}

/**
 * Instantly picks a random unseen & unsolved puzzle from the 443,267-puzzle static database
 * via HTTP Range requests (4 KB chunks). Returns null if offline or exhausted.
 */
export async function pickFromPuzzleDb(
  minMoves: number,
  maxMoves: number,
  existingKeys: Set<string>,
  cardNumber = 1,
  solvedByMove?: Record<string, number[]>
): Promise<PuzzleCard | null> {
  const idx = await loadDbIndex();
  if (!idx) return null;

  const lo = Math.max(1, Math.min(51, Math.floor(minMoves)));
  const hi = Math.max(lo, Math.min(51, Math.floor(maxMoves)));

  const candidates: number[] = [];
  for (let m = lo; m <= hi; m++) {
    if ((idx.counts[String(m)] ?? 0) > 0) {
      candidates.push(m);
    }
  }
  if (candidates.length === 0) return null;

  // Shuffle candidate move counts so Range mode samples uniformly across [lo, hi]
  shuffleInPlace(candidates);

  for (const m of candidates) {
    const solvedSet = solvedByMove?.[String(m)]
      ? new Set(solvedByMove[String(m)])
      : undefined;
    const card = await pickForExactMoves(
      m,
      idx.counts[String(m)],
      existingKeys,
      cardNumber,
      solvedSet
    );
    if (card) return card;
  }

  return null;
}

/**
 * Loads a specific puzzle by its permanent (moves, dbIndex) coordinate via a 16-byte Range fetch.
 */
export async function loadCardByDbIndex(
  moves: number,
  dbIndex: number
): Promise<PuzzleCard | null> {
  const idx = await loadDbIndex();
  const totalCount = idx?.counts[String(moves)] ?? 0;
  if (dbIndex < 0 || dbIndex >= totalCount) return null;

  let recBytes: Uint8Array | null = null;
  const cachedFull = fullFileCache.get(moves);
  if (cachedFull && (dbIndex + 1) * RECORD_SIZE <= cachedFull.byteLength) {
    recBytes = cachedFull.subarray(
      dbIndex * RECORD_SIZE,
      (dbIndex + 1) * RECORD_SIZE
    );
  } else {
    const startByte = dbIndex * RECORD_SIZE;
    const endByte = startByte + RECORD_SIZE - 1;
    try {
      const res = await fetch(moveFileUrl(moves), {
        headers: { Range: `bytes=${startByte}-${endByte}` },
      });
      if (!res.ok && res.status !== 206) return null;
      const raw = new Uint8Array(await res.arrayBuffer());
      recBytes =
        res.status === 200 && raw.byteLength >= endByte + 1
          ? raw.subarray(startByte, endByte + 1)
          : raw.subarray(0, RECORD_SIZE);
    } catch {
      return null;
    }
  }

  if (!recBytes || recBytes.byteLength < RECORD_SIZE) return null;
  const board = decodeRecordToBoard(recBytes);
  const sol = solveBoard(board, 150000);
  if (!sol.solvable) return null;

  const code = encodeBoard(board);
  return {
    id: `${code}-db-${dbIndex}`,
    cardNumber: dbIndex + 1,
    code,
    board,
    moves: sol.moves,
    moveCount: sol.moveCount,
    difficulty: getDifficultyTier(sol.moveCount),
    dbIndex,
  };
}

/**
 * Picks a stratified bulk deck from the static database in milliseconds.
 */
export async function pickBulkFromPuzzleDb(
  count: number,
  minMoves: number,
  maxMoves: number,
  existingKeys: Set<string>,
  startCardNumber = 1
): Promise<PuzzleCard[]> {
  const idx = await loadDbIndex();
  if (!idx) return [];

  const targets = computeStratifiedRanges(count, minMoves, maxMoves);
  const results: PuzzleCard[] = [];

  for (let i = 0; i < targets.length; i++) {
    const t = targets[i];
    let card = await pickFromPuzzleDb(
      t.min,
      t.max,
      existingKeys,
      startCardNumber + results.length
    );
    if (!card && (t.min !== minMoves || t.max !== maxMoves)) {
      card = await pickFromPuzzleDb(
        minMoves,
        maxMoves,
        existingKeys,
        startCardNumber + results.length
      );
    }
    if (card) {
      results.push(card);
    }
  }

  return results;
}
