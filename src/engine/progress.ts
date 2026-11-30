import { DIFFICULTY_META, getDifficultyTier } from './catalog';
import { canonicalBoardKey } from './generator';
import type { PuzzleDbIndex } from './puzzleDb';
import type { Board, DifficultyTier, PuzzleCard } from './types';

const PROGRESS_STORAGE_KEY = 'carjam_progress_v1';
export const MIN_TRACKED_MOVES = 4;
export const TOTAL_TRACKED_PUZZLES = 443130; // Sum of m04..m51 in public/db/index.json

export interface SolveRecord {
  moves: number;
  bestMoves: number;
  optimal: boolean;
  code: string;
  dbIndex?: number;
}

export interface ProgressData {
  version: 1;
  /** Solved permanent DB record indices per move count (4..51) */
  solvedDb: Record<string, number[]>;
  /** Optimal-solved DB record indices (exact optimal moves, 0 hints, no solution peek) */
  optimalDb: Record<string, number[]>;
  /** Solved non-DB (live-generated / custom) canonical board keys per move count */
  solvedCustom: Record<string, string[]>;
  /** Optimal-solved non-DB canonical board keys per move count */
  optimalCustom: Record<string, string[]>;
  /** Personal best record keyed by canonicalBoardKey (enables instant share recognition & replay) */
  bestByKey: Record<string, SolveRecord>;
}

export interface MoveProgressRow {
  moves: number;
  solved: number;
  optimal: number;
  total: number;
  pct: number;
}

export interface TierProgressSummary {
  tier: DifficultyTier;
  label: string;
  color: string;
  minMoves: number;
  maxMoves: number;
  solved: number;
  optimal: number;
  total: number;
  pct: number;
  byMove: MoveProgressRow[];
}

export interface OverallProgressSummary {
  totalSolved: number;
  totalOptimal: number;
  totalPuzzles: number;
  pct: number;
  tiers: TierProgressSummary[];
}

export function formatProgressPct(solved: number, total: number): string {
  if (solved <= 0 || total <= 0) return '0%';
  if (solved >= total) return '100%';
  return `${Math.round((solved / total) * 100)}%`;
}

export function createEmptyProgress(): ProgressData {
  return {
    version: 1,
    solvedDb: {},
    optimalDb: {},
    solvedCustom: {},
    optimalCustom: {},
    bestByKey: {},
  };
}

function sanitizeNumberMap(raw: unknown): Record<string, number[]> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, number[]> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const mv = Number(k);
    if (!Number.isInteger(mv) || mv < MIN_TRACKED_MOVES || mv > 51 || !Array.isArray(v)) {
      continue;
    }
    const nums = Array.from(
      new Set(
        v.filter(
          (n): n is number =>
            typeof n === 'number' && Number.isInteger(n) && n >= 0
        )
      )
    ).sort((a, b) => a - b);
    if (nums.length > 0) out[String(mv)] = nums;
  }
  return out;
}

function sanitizeStringMap(raw: unknown): Record<string, string[]> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const mv = Number(k);
    if (!Number.isInteger(mv) || mv < MIN_TRACKED_MOVES || mv > 51 || !Array.isArray(v)) {
      continue;
    }
    const strs = Array.from(
      new Set(v.filter((s): s is string => typeof s === 'string' && s.length > 0))
    ).sort();
    if (strs.length > 0) out[String(mv)] = strs;
  }
  return out;
}

function sanitizeBestByKey(raw: unknown): Record<string, SolveRecord> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, SolveRecord> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!k || !v || typeof v !== 'object') continue;
    const rec = v as Record<string, unknown>;
    const moves = Number(rec.moves);
    const bestMoves = Number(rec.bestMoves);
    const code = typeof rec.code === 'string' ? rec.code : '';
    if (
      !Number.isInteger(moves) ||
      moves < MIN_TRACKED_MOVES ||
      moves > 51 ||
      !Number.isInteger(bestMoves) ||
      bestMoves < 1 ||
      !code
    ) {
      continue;
    }
    const dbIndex =
      typeof rec.dbIndex === 'number' &&
      Number.isInteger(rec.dbIndex) &&
      rec.dbIndex >= 0
        ? rec.dbIndex
        : undefined;
    out[k] = {
      moves,
      bestMoves,
      optimal: Boolean(rec.optimal) || bestMoves <= moves,
      code,
      ...(dbIndex !== undefined ? { dbIndex } : {}),
    };
  }
  return out;
}

export function normalizeProgress(raw: unknown): ProgressData {
  if (!raw || typeof raw !== 'object') return createEmptyProgress();
  const obj = raw as Record<string, unknown>;
  return {
    version: 1,
    solvedDb: sanitizeNumberMap(obj.solvedDb),
    optimalDb: sanitizeNumberMap(obj.optimalDb),
    solvedCustom: sanitizeStringMap(obj.solvedCustom),
    optimalCustom: sanitizeStringMap(obj.optimalCustom),
    bestByKey: sanitizeBestByKey(obj.bestByKey),
  };
}

export function loadProgress(): ProgressData {
  try {
    const raw = window.localStorage.getItem(PROGRESS_STORAGE_KEY);
    if (!raw) return createEmptyProgress();
    return normalizeProgress(JSON.parse(raw));
  } catch {
    return createEmptyProgress();
  }
}

export function saveProgress(data: ProgressData): void {
  try {
    window.localStorage.setItem(PROGRESS_STORAGE_KEY, JSON.stringify(data));
  } catch {
    // Ignore storage quota / private mode errors
  }
}

function addUniqueNumber(
  map: Record<string, number[]>,
  key: string,
  val: number
): Record<string, number[]> {
  const existing = map[key] ?? [];
  if (existing.includes(val)) return map;
  const next = [...existing, val].sort((a, b) => a - b);
  return { ...map, [key]: next };
}

function addUniqueString(
  map: Record<string, string[]>,
  key: string,
  val: string
): Record<string, string[]> {
  const existing = map[key] ?? [];
  if (existing.includes(val)) return map;
  const next = [...existing, val].sort();
  return { ...map, [key]: next };
}

/**
 * Records a clean (unassisted) solve immutably and updates personal best move count.
 * Boards below MIN_TRACKED_MOVES (4) are ignored.
 */
export function recordSolve(
  current: ProgressData,
  card: PuzzleCard,
  playerMoves: number,
  isCleanOptimal: boolean
): ProgressData {
  if (card.moveCount < MIN_TRACKED_MOVES) return current;

  const mvKey = String(card.moveCount);
  const canon = canonicalBoardKey(card.board);
  const prevBest = current.bestByKey[canon];

  const effectiveDbIndex = card.dbIndex ?? prevBest?.dbIndex;
  const nextBestMoves = prevBest
    ? Math.min(prevBest.bestMoves, playerMoves)
    : playerMoves;
  const nextOptimalFlag =
    Boolean(prevBest?.optimal) || isCleanOptimal || nextBestMoves <= card.moveCount;

  const nextBestRec: SolveRecord = {
    moves: card.moveCount,
    bestMoves: nextBestMoves,
    optimal: nextOptimalFlag,
    code: prevBest?.code || card.code,
    ...(effectiveDbIndex !== undefined ? { dbIndex: effectiveDbIndex } : {}),
  };

  const bestChanged =
    !prevBest ||
    prevBest.bestMoves !== nextBestRec.bestMoves ||
    prevBest.optimal !== nextBestRec.optimal ||
    prevBest.dbIndex !== nextBestRec.dbIndex;

  const nextBestByKey = bestChanged
    ? { ...current.bestByKey, [canon]: nextBestRec }
    : current.bestByKey;

  if (typeof effectiveDbIndex === 'number' && effectiveDbIndex >= 0) {
    const nextSolved = addUniqueNumber(current.solvedDb, mvKey, effectiveDbIndex);
    const nextOptimal = nextOptimalFlag
      ? addUniqueNumber(current.optimalDb, mvKey, effectiveDbIndex)
      : current.optimalDb;
    if (
      nextSolved === current.solvedDb &&
      nextOptimal === current.optimalDb &&
      nextBestByKey === current.bestByKey
    ) {
      return current;
    }
    return {
      ...current,
      solvedDb: nextSolved,
      optimalDb: nextOptimal,
      bestByKey: nextBestByKey,
    };
  }

  const nextSolved = addUniqueString(current.solvedCustom, mvKey, canon);
  const nextOptimal = nextOptimalFlag
    ? addUniqueString(current.optimalCustom, mvKey, canon)
    : current.optimalCustom;
  if (
    nextSolved === current.solvedCustom &&
    nextOptimal === current.optimalCustom &&
    nextBestByKey === current.bestByKey
  ) {
    return current;
  }
  return {
    ...current,
    solvedCustom: nextSolved,
    optimalCustom: nextOptimal,
    bestByKey: nextBestByKey,
  };
}

/**
 * Looks up whether the player has already solved this board (color-independent).
 */
export function getPreviousSolve(
  progress: ProgressData,
  board: Board
): SolveRecord | null {
  const canon = canonicalBoardKey(board);
  return progress.bestByKey[canon] ?? null;
}

/**
 * Returns all solved boards, including legacy solvedDb entries recorded before bestByKey existed.
 */
export function getAllSolves(progress: ProgressData): SolveRecord[] {
  const byKey = Object.values(progress.bestByKey).filter(
    (r) => r.moves >= MIN_TRACKED_MOVES
  );
  const coveredDb = new Set<string>();
  for (const r of byKey) {
    if (r.dbIndex !== undefined) {
      coveredDb.add(`${r.moves}:${r.dbIndex}`);
    }
  }

  const out: SolveRecord[] = [...byKey];
  for (const [mvStr, indices] of Object.entries(progress.solvedDb)) {
    const moves = Number(mvStr);
    if (!Number.isInteger(moves) || moves < MIN_TRACKED_MOVES || moves > 51) continue;
    const optSet = new Set(progress.optimalDb[mvStr] ?? []);
    for (const dbIndex of indices) {
      if (coveredDb.has(`${moves}:${dbIndex}`)) continue;
      const optimal = optSet.has(dbIndex);
      out.push({
        moves,
        bestMoves: optimal ? moves : 0, // 0 indicates legacy solve without recorded move count
        optimal,
        code: '',
        dbIndex,
      });
    }
  }
  return out;
}

/**
 * Returns all saved solve records belonging to a specific difficulty tier.
 */
export function getSolvesForTier(
  progress: ProgressData,
  tier: DifficultyTier
): SolveRecord[] {
  return getAllSolves(progress).filter(
    (r) => getDifficultyTier(r.moves) === tier
  );
}

/**
 * Returns solved boards that haven't achieved ★ Optimal yet (hardest first).
 */
export function getNonOptimalSolves(progress: ProgressData): SolveRecord[] {
  return getAllSolves(progress)
    .filter((r) => !r.optimal)
    .sort((a, b) => b.moves - a.moves || b.bestMoves - a.bestMoves);
}

/**
 * Returns all saved solve records for a specific move count (non-optimal first).
 */
export function getSolvesForMoves(
  progress: ProgressData,
  moves: number
): SolveRecord[] {
  return Object.values(progress.bestByKey)
    .filter((r) => r.moves === moves)
    .sort((a, b) => Number(a.optimal) - Number(b.optimal) || b.bestMoves - a.bestMoves);
}

/**
 * Pure set-union merge of two ProgressData snapshots (used for backup import
 * and ready for future Apple/Google cloud sync with zero conflict loss).
 */
export function mergeProgress(a: ProgressData, b: ProgressData): ProgressData {
  const mergeNumMaps = (
    m1: Record<string, number[]>,
    m2: Record<string, number[]>
  ): Record<string, number[]> => {
    const keys = new Set([...Object.keys(m1), ...Object.keys(m2)]);
    const out: Record<string, number[]> = {};
    for (const k of keys) {
      out[k] = Array.from(new Set([...(m1[k] ?? []), ...(m2[k] ?? [])])).sort(
        (x, y) => x - y
      );
    }
    return out;
  };

  const mergeStrMaps = (
    m1: Record<string, string[]>,
    m2: Record<string, string[]>
  ): Record<string, string[]> => {
    const keys = new Set([...Object.keys(m1), ...Object.keys(m2)]);
    const out: Record<string, string[]> = {};
    for (const k of keys) {
      out[k] = Array.from(new Set([...(m1[k] ?? []), ...(m2[k] ?? [])])).sort();
    }
    return out;
  };

  const mergedBest: Record<string, SolveRecord> = { ...a.bestByKey };
  for (const [k, rec] of Object.entries(b.bestByKey)) {
    const prev = mergedBest[k];
    if (!prev) {
      mergedBest[k] = rec;
    } else {
      const bestMoves = Math.min(prev.bestMoves, rec.bestMoves);
      mergedBest[k] = {
        moves: prev.moves,
        bestMoves,
        optimal: prev.optimal || rec.optimal || bestMoves <= prev.moves,
        code: prev.code || rec.code,
        ...(prev.dbIndex !== undefined
          ? { dbIndex: prev.dbIndex }
          : rec.dbIndex !== undefined
            ? { dbIndex: rec.dbIndex }
            : {}),
      };
    }
  }

  return {
    version: 1,
    solvedDb: mergeNumMaps(a.solvedDb, b.solvedDb),
    optimalDb: mergeNumMaps(a.optimalDb, b.optimalDb),
    solvedCustom: mergeStrMaps(a.solvedCustom, b.solvedCustom),
    optimalCustom: mergeStrMaps(a.optimalCustom, b.optimalCustom),
    bestByKey: mergedBest,
  };
}

const BACKUP_PREFIX = 'CARJAM-PROGRESS-V1:';

export function exportProgressString(progress: ProgressData): string {
  const json = JSON.stringify(progress);
  const bytes = new TextEncoder().encode(json);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return BACKUP_PREFIX + btoa(binary);
}

export function importProgressString(raw: string): ProgressData | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    let jsonStr = trimmed;
    if (trimmed.startsWith(BACKUP_PREFIX)) {
      const b64 = trimmed.slice(BACKUP_PREFIX.length).replace(/\s+/g, '');
      const binary = atob(b64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      jsonStr = new TextDecoder().decode(bytes);
    }
    const parsed = JSON.parse(jsonStr);
    if (!parsed || typeof parsed !== 'object' || parsed.version !== 1) {
      return null;
    }
    return normalizeProgress(parsed);
  } catch {
    return null;
  }
}

const TIER_ORDER: DifficultyTier[] = [
  'beginner',
  'intermediate',
  'advanced',
  'expert',
  'grandmaster',
];

export function computeProgressSummary(
  progress: ProgressData,
  dbIndex: PuzzleDbIndex | null
): OverallProgressSummary {
  const byTier: Record<DifficultyTier, MoveProgressRow[]> = {
    beginner: [],
    intermediate: [],
    advanced: [],
    expert: [],
    grandmaster: [],
  };

  let totalFromIndex = 0;

  for (let m = MIN_TRACKED_MOVES; m <= 51; m++) {
    const key = String(m);
    const total = dbIndex?.counts[key] ?? 0;
    totalFromIndex += total;
    const solved =
      (progress.solvedDb[key]?.length ?? 0) +
      (progress.solvedCustom[key]?.length ?? 0);
    const optimal =
      (progress.optimalDb[key]?.length ?? 0) +
      (progress.optimalCustom[key]?.length ?? 0);
    const tier = getDifficultyTier(m);
    byTier[tier].push({
      moves: m,
      solved,
      optimal,
      total,
      pct: total > 0 ? Math.min(100, (solved / total) * 100) : 0,
    });
  }

  let totalSolved = 0;
  let totalOptimal = 0;

  const tiers: TierProgressSummary[] = TIER_ORDER.map((tier) => {
    const meta = DIFFICULTY_META[tier];
    const rows = byTier[tier];
    const solved = rows.reduce((s, r) => s + r.solved, 0);
    const optimal = rows.reduce((s, r) => s + r.optimal, 0);
    const total = rows.reduce((s, r) => s + r.total, 0);
    totalSolved += solved;
    totalOptimal += optimal;
    return {
      tier,
      label: meta.label,
      color: meta.color,
      minMoves: meta.minMoves,
      maxMoves: meta.maxMoves,
      solved,
      optimal,
      total,
      pct: total > 0 ? Math.min(100, (solved / total) * 100) : 0,
      byMove: rows,
    };
  });

  const totalPuzzles = dbIndex ? totalFromIndex : TOTAL_TRACKED_PUZZLES;

  return {
    totalSolved,
    totalOptimal,
    totalPuzzles,
    pct: totalPuzzles > 0 ? Math.min(100, (totalSolved / totalPuzzles) * 100) : 0,
    tiers,
  };
}
