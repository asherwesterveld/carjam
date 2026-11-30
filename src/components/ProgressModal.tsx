import React, { useEffect, useMemo, useState } from 'react';
import {
  computeProgressSummary,
  exportProgressString,
  formatProgressPct,
  getAllSolves,
  getNonOptimalSolves,
  getSolvesForMoves,
  getSolvesForTier,
  importProgressString,
  mergeProgress,
  type ProgressData,
  type SolveRecord,
} from '../engine/progress';
import { loadDbIndex, type PuzzleDbIndex } from '../engine/puzzleDb';
import type { DifficultyTier } from '../engine/types';

interface ProgressModalProps {
  progress: ProgressData;
  skipSolvedOnNewGame: boolean;
  setSkipSolvedOnNewGame: (v: boolean) => void;
  onPlaySavedBoard: (record: SolveRecord) => void;
  onPlayDbBoard: (moves: number, dbIndex: number) => Promise<void>;
  onReplaceProgress: (next: ProgressData) => void;
  onResetProgress: () => void;
  onClose: () => void;
}

type BrowseScope =
  | { kind: 'all' }
  | { kind: 'tier'; tier: DifficultyTier; label: string }
  | { kind: 'moves'; moves: number };

type BrowseFilter = 'all' | 'needs-optimal' | 'optimal' | 'unsolved';
type BrowseSort = 'needs-optimal' | 'hardest' | 'easiest' | 'extra-moves' | 'index';

const PAGE_SIZE = 25;

export const ProgressModal: React.FC<ProgressModalProps> = ({
  progress,
  skipSolvedOnNewGame,
  setSkipSolvedOnNewGame,
  onPlaySavedBoard,
  onPlayDbBoard,
  onReplaceProgress,
  onResetProgress,
  onClose,
}) => {
  const [dbIndex, setDbIndex] = useState<PuzzleDbIndex | null>(null);
  const [expandedTier, setExpandedTier] = useState<DifficultyTier | null>(null);
  const [browseScope, setBrowseScope] = useState<BrowseScope | null>(null);
  const [browseFilter, setBrowseFilter] = useState<BrowseFilter>('all');
  const [browseSort, setBrowseSort] = useState<BrowseSort>('needs-optimal');
  const [page, setPage] = useState(0);
  const [loadingIdx, setLoadingIdx] = useState<number | null>(null);

  const [showTransfer, setShowTransfer] = useState(false);
  const [copied, setCopied] = useState(false);
  const [importText, setImportText] = useState('');
  const [importStatus, setImportStatus] = useState<{
    type: 'ok' | 'err';
    msg: string;
  } | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);

  useEffect(() => {
    let alive = true;
    loadDbIndex().then((idx) => {
      if (alive) setDbIndex(idx);
    });
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (browseScope) setBrowseScope(null);
        else onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      alive = false;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [browseScope, onClose]);

  const summary = useMemo(
    () => computeProgressSummary(progress, dbIndex),
    [progress, dbIndex]
  );

  const nonOptimalCount = useMemo(
    () => getNonOptimalSolves(progress).length,
    [progress]
  );

  const openBrowser = (
    scope: BrowseScope,
    initialFilter: BrowseFilter = 'all',
    initialSort?: BrowseSort
  ) => {
    setBrowseScope(scope);
    setBrowseFilter(initialFilter);
    setBrowseSort(
      initialSort ?? (scope.kind === 'moves' ? 'index' : 'needs-optimal')
    );
    setPage(0);
  };

  // Build sortable/filterable list for 'all' or 'tier' solved views
  const solvedBrowserRows = useMemo<SolveRecord[]>(() => {
    if (!browseScope || browseScope.kind === 'moves') return [];
    let list =
      browseScope.kind === 'all'
        ? getAllSolves(progress)
        : getSolvesForTier(progress, browseScope.tier);

    if (browseFilter === 'needs-optimal') {
      list = list.filter((r) => !r.optimal);
    } else if (browseFilter === 'optimal') {
      list = list.filter((r) => r.optimal);
    }

    const sorted = [...list];
    sorted.sort((a, b) => {
      if (browseSort === 'needs-optimal') {
        return (
          Number(a.optimal) - Number(b.optimal) ||
          b.moves - a.moves ||
          b.bestMoves - a.bestMoves
        );
      }
      if (browseSort === 'hardest') {
        return b.moves - a.moves || Number(a.optimal) - Number(b.optimal);
      }
      if (browseSort === 'easiest') {
        return a.moves - b.moves || Number(a.optimal) - Number(b.optimal);
      }
      // extra-moves
      return (
        b.bestMoves - b.moves - (a.bestMoves - a.moves) || b.moves - a.moves
      );
    });
    return sorted;
  }, [browseScope, browseFilter, browseSort, progress]);

  // Build paginated browser rows for a specific move count (supports ALL DB boards #1..N!)
  const moveBrowserData = useMemo(() => {
    if (!browseScope || browseScope.kind !== 'moves') return null;
    const mv = browseScope.moves;
    const totalInDb = dbIndex?.counts[String(mv)] ?? 0;
    const solvedSet = new Set(progress.solvedDb[String(mv)] ?? []);
    const optimalSet = new Set(progress.optimalDb[String(mv)] ?? []);
    const savedByIdx = new Map<number, SolveRecord>();
    for (const rec of getSolvesForMoves(progress, mv)) {
      if (rec.dbIndex !== undefined) savedByIdx.set(rec.dbIndex, rec);
    }

    // For filtered views of solved/needs-optimal/optimal, build exact matching indices
    if (browseFilter === 'needs-optimal' || browseFilter === 'optimal') {
      const indices: number[] = [];
      for (const idx of solvedSet) {
        const isOpt = optimalSet.has(idx);
        if (browseFilter === 'optimal' && isOpt) indices.push(idx);
        if (browseFilter === 'needs-optimal' && !isOpt) indices.push(idx);
      }
      indices.sort((a, b) => {
        if (browseSort === 'extra-moves') {
          const ra = savedByIdx.get(a);
          const rb = savedByIdx.get(b);
          const da = ra ? ra.bestMoves - ra.moves : 0;
          const db = rb ? rb.bestMoves - rb.moves : 0;
          return db - da || a - b;
        }
        return a - b;
      });
      return {
        moves: mv,
        totalMatches: indices.length,
        slice: indices.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map((idx) => ({
          dbIndex: idx,
          solved: true,
          optimal: optimalSet.has(idx),
          record: savedByIdx.get(idx) ?? null,
        })),
      };
    }

    if (browseFilter === 'unsolved') {
      // Collect PAGE_SIZE unsolved indices starting from page * PAGE_SIZE
      const startRank = page * PAGE_SIZE;
      const slice: Array<{
        dbIndex: number;
        solved: boolean;
        optimal: boolean;
        record: SolveRecord | null;
      }> = [];
      let seenUnsolved = 0;
      for (let idx = 0; idx < totalInDb && slice.length < PAGE_SIZE; idx++) {
        if (solvedSet.has(idx)) continue;
        if (seenUnsolved >= startRank) {
          slice.push({ dbIndex: idx, solved: false, optimal: false, record: null });
        }
        seenUnsolved++;
      }
      return {
        moves: mv,
        totalMatches: Math.max(0, totalInDb - solvedSet.size),
        slice,
      };
    }

    // browseFilter === 'all'
    if (browseSort === 'needs-optimal') {
      // Put non-optimal solved first, then optimal solved, then remaining DB indices
      const nonOpt: number[] = [];
      const opt: number[] = [];
      for (const idx of solvedSet) {
        if (optimalSet.has(idx)) opt.push(idx);
        else nonOpt.push(idx);
      }
      nonOpt.sort((a, b) => a - b);
      opt.sort((a, b) => a - b);
      const priority = [...nonOpt, ...opt];
      const start = page * PAGE_SIZE;
      const slice: Array<{
        dbIndex: number;
        solved: boolean;
        optimal: boolean;
        record: SolveRecord | null;
      }> = [];

      // Take from priority list first
      for (let i = start; i < priority.length && slice.length < PAGE_SIZE; i++) {
        const idx = priority[i];
        slice.push({
          dbIndex: idx,
          solved: true,
          optimal: optimalSet.has(idx),
          record: savedByIdx.get(idx) ?? null,
        });
      }
      // Fill remainder from unsolved DB indices
      if (slice.length < PAGE_SIZE) {
        const unsolvedSkip = Math.max(0, start - priority.length);
        let skipped = 0;
        for (let idx = 0; idx < totalInDb && slice.length < PAGE_SIZE; idx++) {
          if (solvedSet.has(idx)) continue;
          if (skipped < unsolvedSkip) {
            skipped++;
            continue;
          }
          slice.push({ dbIndex: idx, solved: false, optimal: false, record: null });
        }
      }
      return { moves: mv, totalMatches: totalInDb, slice };
    }

    // Default: ordered by Board #1..N directly
    const start = page * PAGE_SIZE;
    const end = Math.min(totalInDb, start + PAGE_SIZE);
    const slice = [];
    for (let idx = start; idx < end; idx++) {
      slice.push({
        dbIndex: idx,
        solved: solvedSet.has(idx),
        optimal: optimalSet.has(idx),
        record: savedByIdx.get(idx) ?? null,
      });
    }
    return { moves: mv, totalMatches: totalInDb, slice };
  }, [browseScope, browseFilter, browseSort, page, dbIndex, progress]);

  const handleCopyBackup = async () => {
    const str = exportProgressString(progress);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(str);
      } else {
        throw new Error('no clipboard');
      }
    } catch {
      const el = document.createElement('textarea');
      el.value = str;
      el.setAttribute('readonly', '');
      el.style.position = 'fixed';
      el.style.opacity = '0';
      document.body.appendChild(el);
      el.select();
      el.setSelectionRange(0, str.length);
      document.execCommand('copy');
      document.body.removeChild(el);
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const handleDownloadBackup = () => {
    const str = exportProgressString(progress);
    const blob = new Blob([str], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'carjam-progress.txt';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleImportSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = importProgressString(importText);
    if (!parsed) {
      setImportStatus({
        type: 'err',
        msg: 'Invalid backup code. Paste the full CARJAM-PROGRESS-V1 text.',
      });
      return;
    }
    const merged = mergeProgress(progress, parsed);
    onReplaceProgress(merged);
    setImportText('');
    setImportStatus({
      type: 'ok',
      msg: 'Progress merged! All solved boards from both devices are now combined.',
    });
  };

  const handleFileImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    file.text().then((txt) => {
      const parsed = importProgressString(txt);
      if (!parsed) {
        setImportStatus({
          type: 'err',
          msg: 'Could not read progress from that file.',
        });
        return;
      }
      const merged = mergeProgress(progress, parsed);
      onReplaceProgress(merged);
      setImportStatus({
        type: 'ok',
        msg: 'Backup file merged cleanly!',
      });
    });
    e.target.value = '';
  };

  const browserTitle = browseScope
    ? browseScope.kind === 'all'
      ? 'All Solved Games'
      : browseScope.kind === 'tier'
        ? `${browseScope.label} — Solved`
        : `${browseScope.moves}-Move Games`
    : 'Your Progress';

  const totalPages =
    browseScope?.kind === 'moves' && moveBrowserData
      ? Math.max(1, Math.ceil(moveBrowserData.totalMatches / PAGE_SIZE))
      : Math.max(1, Math.ceil(solvedBrowserRows.length / PAGE_SIZE));

  return (
    <div className="modal-backdrop no-print" onClick={onClose}>
      <div
        className="modal-dialog modal-progress"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={browserTitle}
      >
        <div className="modal-header">
          <div className="modal-title-group">
            {browseScope && (
              <button
                type="button"
                className="modal-back-btn"
                onClick={() => setBrowseScope(null)}
                aria-label="Back to progress overview"
              >
                ←
              </button>
            )}
            <h2>{browserTitle}</h2>
          </div>
          <button
            type="button"
            className="modal-close"
            onClick={onClose}
            aria-label="Close progress dialog"
          >
            ✕
          </button>
        </div>

        {browseScope ? (
          <div className="progress-body">
            {/* Filter pills + Sort dropdown */}
            <div className="browser-toolbar">
              <div className="browser-filters" role="group" aria-label="Filter games">
                {(
                  [
                    { id: 'all', label: 'All' },
                    ...(browseScope.kind === 'moves'
                      ? [{ id: 'unsolved', label: 'Unsolved' }]
                      : []),
                    { id: 'needs-optimal', label: 'Needs ★' },
                    { id: 'optimal', label: '★ Optimal' },
                  ] as Array<{ id: BrowseFilter; label: string }>
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    className={`browser-chip ${browseFilter === f.id ? 'active' : ''}`}
                    onClick={() => {
                      setBrowseFilter(f.id);
                      setPage(0);
                    }}
                  >
                    {f.label}
                  </button>
                ))}
              </div>

              <select
                className="browser-sort-select"
                value={browseSort}
                onChange={(e) => {
                  setBrowseSort(e.target.value as BrowseSort);
                  setPage(0);
                }}
                aria-label="Sort games"
              >
                {browseScope.kind === 'moves' ? (
                  <>
                    <option value="index">Board #</option>
                    <option value="needs-optimal">Needs ★ first</option>
                    <option value="extra-moves">Most extra moves</option>
                  </>
                ) : (
                  <>
                    <option value="needs-optimal">Needs ★ first</option>
                    <option value="hardest">Hardest first</option>
                    <option value="easiest">Easiest first</option>
                    <option value="extra-moves">Most extra moves</option>
                  </>
                )}
              </select>
            </div>

            {/* Game Rows */}
            {browseScope.kind === 'moves' && moveBrowserData ? (
              moveBrowserData.slice.length === 0 ? (
                <p className="browser-empty">
                  No games match this filter for {browseScope.moves} moves yet.
                </p>
              ) : (
                <div className="browser-list">
                  {moveBrowserData.slice.map((item) => (
                    <div key={item.dbIndex} className="progress-replay-row">
                      <div className="progress-replay-info">
                        <strong>#{item.dbIndex + 1}</strong>
                        {item.optimal ? (
                          <span className="browser-badge is-opt">★ Optimal</span>
                        ) : item.solved ? (
                          <span className="browser-badge is-solved">
                            ✓{' '}
                            {item.record
                              ? `Best: ${item.record.bestMoves} mv (+${
                                  item.record.bestMoves - item.record.moves
                                })`
                              : 'Solved (needs ★)'}
                          </span>
                        ) : (
                          <span className="browser-badge">Unsolved</span>
                        )}
                      </div>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={loadingIdx === item.dbIndex}
                        onClick={async () => {
                          if (item.record) {
                            onPlaySavedBoard(item.record);
                          } else {
                            setLoadingIdx(item.dbIndex);
                            await onPlayDbBoard(moveBrowserData.moves, item.dbIndex);
                            setLoadingIdx(null);
                          }
                        }}
                      >
                        {loadingIdx === item.dbIndex ? '…' : 'Play'}
                      </button>
                    </div>
                  ))}
                </div>
              )
            ) : solvedBrowserRows.length === 0 ? (
              <p className="browser-empty">
                No solved games match this filter yet.
              </p>
            ) : (
              <div className="browser-list">
                {solvedBrowserRows
                  .slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)
                  .map((rec) => {
                    const rowKey =
                      rec.code || `${rec.moves}:${rec.dbIndex ?? 'custom'}`;
                    const isLoadingThis =
                      !rec.code &&
                      rec.dbIndex !== undefined &&
                      loadingIdx === rec.dbIndex;
                    return (
                      <div key={rowKey} className="progress-replay-row">
                        <div className="progress-replay-info">
                          <strong>
                            {rec.moves} mv
                            {rec.dbIndex !== undefined
                              ? ` · #${rec.dbIndex + 1}`
                              : ''}
                          </strong>
                          {rec.optimal ? (
                            <span className="browser-badge is-opt">
                              ★ Optimal
                            </span>
                          ) : rec.bestMoves > 0 ? (
                            <span className="browser-badge is-solved">
                              Best: {rec.bestMoves} mv (+
                              {rec.bestMoves - rec.moves})
                            </span>
                          ) : (
                            <span className="browser-badge is-solved">
                              Solved (needs ★)
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={isLoadingThis}
                          onClick={async () => {
                            if (rec.code) {
                              onPlaySavedBoard(rec);
                            } else if (rec.dbIndex !== undefined) {
                              setLoadingIdx(rec.dbIndex);
                              await onPlayDbBoard(rec.moves, rec.dbIndex);
                              setLoadingIdx(null);
                            }
                          }}
                        >
                          {isLoadingThis ? '…' : 'Play'}
                        </button>
                      </div>
                    );
                  })}
              </div>
            )}

            {/* Pagination */}
            {totalPages > 1 && (
              <div className="browser-pagination">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={page === 0}
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                >
                  ← Prev
                </button>
                <span className="browser-page-label">
                  Page {page + 1} / {totalPages.toLocaleString()}
                </span>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={page + 1 >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                >
                  Next →
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="progress-body">
            {/* Overall Hero Stats (tappable to browse solved / non-optimal games) */}
            <div className="progress-hero">
              <button
                type="button"
                className="progress-stat-card tappable"
                onClick={() => openBrowser({ kind: 'all' }, 'all')}
              >
                <span className="progress-stat-value">
                  {summary.totalSolved.toLocaleString()}
                </span>
                <span className="progress-stat-label">
                  of {summary.totalPuzzles.toLocaleString()} (
                  {formatProgressPct(summary.totalSolved, summary.totalPuzzles)})
                </span>
                <span className="progress-stat-cta">Browse solved ›</span>
              </button>
              <button
                type="button"
                className="progress-stat-card tappable"
                onClick={() =>
                  openBrowser(
                    { kind: 'all' },
                    nonOptimalCount > 0 ? 'needs-optimal' : 'optimal'
                  )
                }
              >
                <span className="progress-stat-value optimal">
                  ★ {summary.totalOptimal.toLocaleString()}
                </span>
                <span className="progress-stat-label">Optimal (unassisted)</span>
                <span className="progress-stat-cta">
                  {nonOptimalCount > 0
                    ? `Replay ${nonOptimalCount} for ★ ›`
                    : 'View optimal ›'}
                </span>
              </button>
            </div>

            {/* Skip Solved Toggle */}
            <label className="progress-setting-row">
              <span>Only deal unsolved puzzles on New Game</span>
              <input
                type="checkbox"
                checked={skipSolvedOnNewGame}
                onChange={(e) => setSkipSolvedOnNewGame(e.target.checked)}
              />
            </label>

            {/* Per-Tier Progress Bars (click to expand move counts & browse any game) */}
            <div className="progress-tier-list">
              {summary.tiers.map((t) => {
                const isOpen = expandedTier === t.tier;
                const tierPct = formatProgressPct(t.solved, t.total);
                return (
                  <div key={t.tier} className="progress-tier-item">
                    <button
                      type="button"
                      className="progress-tier-btn"
                      onClick={() => setExpandedTier(isOpen ? null : t.tier)}
                      aria-expanded={isOpen}
                    >
                      <div className="progress-tier-top">
                        <span className="progress-tier-name">
                          <span
                            className="preset-dot"
                            style={{ background: t.color }}
                          />
                          {t.label}
                          <span className="progress-tier-range">
                            ({t.minMoves}–{t.maxMoves})
                          </span>
                        </span>
                        <span className="progress-tier-nums">
                          <strong>{t.solved.toLocaleString()}</strong> /{' '}
                          {t.total.toLocaleString()} ({tierPct})
                          <span className="progress-chevron">
                            {isOpen ? '▴' : '▾'}
                          </span>
                        </span>
                      </div>
                      <div className="progress-tier-bar">
                        <div
                          className="progress-tier-fill"
                          style={{
                            width: `${t.solved > 0 ? Math.max(t.pct, 1.5) : 0}%`,
                            background: t.color,
                          }}
                        />
                      </div>
                    </button>

                    {isOpen && (
                      <div className="progress-tier-expanded">
                        <div className="progress-move-grid">
                          {t.byMove.map((row) => (
                            <button
                              key={row.moves}
                              type="button"
                              onClick={() =>
                                openBrowser(
                                  { kind: 'moves', moves: row.moves },
                                  'all',
                                  row.solved > 0 ? 'needs-optimal' : 'index'
                                )
                              }
                              className={`progress-move-cell clickable ${
                                row.solved > 0 ? 'has-solved' : ''
                              } ${
                                row.total > 0 && row.solved >= row.total
                                  ? 'completed'
                                  : ''
                              }`}
                            >
                              <span className="pm-moves">
                                {row.moves} mv ·{' '}
                                {formatProgressPct(row.solved, row.total)}
                              </span>
                              <span className="pm-count">
                                {row.solved.toLocaleString()}/
                                {row.total.toLocaleString()}
                                {row.optimal > 0 ? ` ★${row.optimal}` : ''}
                              </span>
                            </button>
                          ))}
                        </div>
                        {t.solved > 0 && (
                          <div className="progress-tier-footer-bar">
                            <button
                              type="button"
                              className="link-btn-muted"
                              onClick={() =>
                                openBrowser(
                                  { kind: 'tier', tier: t.tier, label: t.label },
                                  'all'
                                )
                              }
                            >
                              Browse all {t.solved} solved in {t.label} ›
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Transfer / Backup Section */}
            <div className="progress-transfer">
              <button
                type="button"
                className="progress-transfer-toggle"
                onClick={() => {
                  setShowTransfer((s) => !s);
                  setImportStatus(null);
                }}
              >
                <span>Transfer / Backup Progress</span>
                <span>{showTransfer ? '▴' : '▾'}</span>
              </button>

              {showTransfer && (
                <div className="progress-transfer-panel">
                  <p className="progress-transfer-hint">
                    Saved locally on this device. Export a backup code or file to
                    transfer your solved boards to another phone or browser.
                  </p>

                  <div className="progress-transfer-actions">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={handleCopyBackup}
                    >
                      {copied ? '✓ Copied Backup' : 'Copy Backup Code'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={handleDownloadBackup}
                    >
                      Download File
                    </button>
                    <label className="btn btn-secondary btn-sm progress-file-btn">
                      Load File
                      <input
                        type="file"
                        accept=".txt,.json,text/plain,application/json"
                        onChange={handleFileImport}
                        style={{ display: 'none' }}
                      />
                    </label>
                  </div>

                  <form
                    onSubmit={handleImportSubmit}
                    className="progress-import-form"
                  >
                    <input
                      type="text"
                      placeholder="Paste CARJAM-PROGRESS-V1:... backup code"
                      value={importText}
                      onChange={(e) => {
                        setImportText(e.target.value);
                        if (importStatus) setImportStatus(null);
                      }}
                    />
                    <button
                      type="submit"
                      className="btn btn-primary btn-sm"
                      disabled={!importText.trim()}
                    >
                      Merge
                    </button>
                  </form>

                  {importStatus && (
                    <p
                      className={`progress-status-msg ${
                        importStatus.type === 'err' ? 'is-err' : 'is-ok'
                      }`}
                    >
                      {importStatus.msg}
                    </p>
                  )}

                  {summary.totalSolved > 0 && (
                    <div className="progress-reset-row">
                      {!confirmReset ? (
                        <button
                          type="button"
                          className="link-btn"
                          onClick={() => setConfirmReset(true)}
                        >
                          Reset Local Progress
                        </button>
                      ) : (
                        <div className="progress-reset-confirm">
                          <span>Clear all {summary.totalSolved} solved boards?</span>
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            onClick={() => {
                              onResetProgress();
                              setConfirmReset(false);
                            }}
                          >
                            Yes, Reset
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => setConfirmReset(false)}
                          >
                            Cancel
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
