import { DIFFICULTY_META, getDifficultyTier } from './catalog';
import { canonicalBoardKey } from './generator';
import type { PuzzleDbIndex } from './puzzleDb';
import type { DifficultyTier, PuzzleCard } from './types';

const PROGRESS_STORAGE_KEY = 'carjam_progress_v1';

export interface ProgressData {
  version: 1;
  /** Solved permanent DB record indices per move count (e.g. "24": [12, 804]) */
  solvedDb: Record<string, number[]>;
  /** Optimal-solved DB record indices (exact optimal moves, 0 hints, no solution peek) */
  optimalDb: Record<string, number[]>;
  /** Solved non-DB (live-generated / custom) canonical board keys per move count */
  solvedCustom: Record<string, string[]>;
  /** Optimal-solved non-DB canonical board keys per move count */
  optimalCustom: Record<string, string[]>;
}

export interface MoveProgressRow {
  moves: number;
  solved: number;
  optimal: number;
  total: number;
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
  byMove: MoveProgressRow[];
}

export interface OverallProgressSummary {
  totalSolved: number;
  totalOptimal: number;
  totalPuzzles: number;
  tiers: TierProgressSummary[];
}

export function createEmptyProgress(): ProgressData {
  return {
    version: 1,
    solvedDb: {},
    optimalDb: {},
    solvedCustom: {},
    optimalCustom: {},
  };
}

function sanitizeNumberMap(raw: unknown): Record<string, number[]> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, number[]> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const mv = Number(k);
    if (!Number.isInteger(mv) || mv < 1 || mv > 51 || !Array.isArray(v)) continue;
    const nums = Array.from(
      new Set(v.filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0))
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
    if (!Number.isInteger(mv) || mv < 1 || mv > 51 || !Array.isArray(v)) continue;
    const strs = Array.from(
      new Set(v.filter((s): s is string => typeof s === 'string' && s.length > 0))
    ).sort();
    if (strs.length > 0) out[String(mv)] = strs;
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

function addUniqueNumber(map: Record<string, number[]>, key: string, val: number): Record<string, number[]> {
  const existing = map[key] ?? [];
  if (existing.includes(val)) return map;
  const next = [...existing, val].sort((a, b) => a - b);
  return { ...map, [key]: next };
}

function addUniqueString(map: Record<string, string[]>, key: string, val: string): Record<string, string[]> {
  const existing = map[key] ?? [];
  if (existing.includes(val)) return map;
  const next = [...existing, val].sort();
  return { ...map, [key]: next };
}

/**
 * Records a solved puzzle immutably and returns the updated ProgressData.
 */
export function recordSolve(
  current: ProgressData,
  card: PuzzleCard,
  isCleanOptimal: boolean
): ProgressData {
  const mvKey = String(card.moveCount);
  if (typeof card.dbIndex === 'number' && card.dbIndex >= 0) {
    const nextSolved = addUniqueNumber(current.solvedDb, mvKey, card.dbIndex);
    const nextOptimal = isCleanOptimal
      ? addUniqueNumber(current.optimalDb, mvKey, card.dbIndex)
      : current.optimalDb;
    if (nextSolved === current.solvedDb && nextOptimal === current.optimalDb) {
      return current;
    }
    return {
      ...current,
      solvedDb: nextSolved,
      optimalDb: nextOptimal,
    };
  }

  const canon = canonicalBoardKey(card.board);
  const nextSolved = addUniqueString(current.solvedCustom, mvKey, canon);
  const nextOptimal = isCleanOptimal
    ? addUniqueString(current.optimalCustom, mvKey, canon)
    : current.optimalCustom;
  if (nextSolved === current.solvedCustom && nextOptimal === current.optimalCustom) {
    return current;
  }
  return {
    ...current,
    solvedCustom: nextSolved,
    optimalCustom: nextOptimal,
  };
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

  return {
    version: 1,
    solvedDb: mergeNumMaps(a.solvedDb, b.solvedDb),
    optimalDb: mergeNumMaps(a.optimalDb, b.optimalDb),
    solvedCustom: mergeStrMaps(a.solvedCustom, b.solvedCustom),
    optimalCustom: mergeStrMaps(a.optimalCustom, b.optimalCustom),
  };
}

export function getSolvedDbIndices(progress: ProgressData, moves: number): Set<number> {
  return new Set(progress.solvedDb[String(moves)] ?? []);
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

  for (let m = 1; m <= 51; m++) {
    const key = String(m);
    const total = dbIndex?.counts[key] ?? 0;
    const solved =
      (progress.solvedDb[key]?.length ?? 0) +
      (progress.solvedCustom[key]?.length ?? 0);
    const optimal =
      (progress.optimalDb[key]?.length ?? 0) +
      (progress.optimalCustom[key]?.length ?? 0);
    const tier = getDifficultyTier(m);
    byTier[tier].push({ moves: m, solved, optimal, total });
  }

  let totalSolved = 0;
  let totalOptimal = 0;
  let totalPuzzles = dbIndex?.total ?? 443267;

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
      minMoves: tier === 'beginner' ? 1 : meta.minMoves,
      maxMoves: meta.maxMoves,
      solved,
      optimal,
      total,
      byMove: rows,
    };
  });

  if (dbIndex) {
    totalPuzzles = dbIndex.total;
  }

  return {
    totalSolved,
    totalOptimal,
    totalPuzzles,
    tiers,
  };
}
