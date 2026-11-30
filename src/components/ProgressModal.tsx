import React, { useEffect, useMemo, useState } from 'react';
import {
  computeProgressSummary,
  exportProgressString,
  formatProgressPct,
  getNonOptimalSolves,
  getSolvesForMoves,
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
  onReplaceProgress: (next: ProgressData) => void;
  onResetProgress: () => void;
  onClose: () => void;
}

export const ProgressModal: React.FC<ProgressModalProps> = ({
  progress,
  skipSolvedOnNewGame,
  setSkipSolvedOnNewGame,
  onPlaySavedBoard,
  onReplaceProgress,
  onResetProgress,
  onClose,
}) => {
  const [dbIndex, setDbIndex] = useState<PuzzleDbIndex | null>(null);
  const [expandedTier, setExpandedTier] = useState<DifficultyTier | null>(null);
  const [selectedMoves, setSelectedMoves] = useState<number | null>(null);
  const [showNonOptimal, setShowNonOptimal] = useState(false);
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
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      alive = false;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose]);

  const summary = useMemo(
    () => computeProgressSummary(progress, dbIndex),
    [progress, dbIndex]
  );

  const nonOptimalList = useMemo(
    () => getNonOptimalSolves(progress),
    [progress]
  );

  const selectedMoveSolves = useMemo(
    () => (selectedMoves !== null ? getSolvesForMoves(progress, selectedMoves) : []),
    [progress, selectedMoves]
  );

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

  return (
    <div className="modal-backdrop no-print" onClick={onClose}>
      <div
        className="modal-dialog modal-progress"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Your Car Jam Progress"
      >
        <div className="modal-header">
          <div className="modal-title-group">
            <h2>Your Progress</h2>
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

        <div className="progress-body">
          {/* Overall Hero Stats */}
          <div className="progress-hero">
            <div className="progress-stat-card">
              <span className="progress-stat-value">
                {summary.totalSolved.toLocaleString()}
              </span>
              <span className="progress-stat-label">
                of {summary.totalPuzzles.toLocaleString()} (
                {formatProgressPct(summary.totalSolved, summary.totalPuzzles)})
              </span>
            </div>
            <div className="progress-stat-card">
              <span className="progress-stat-value optimal">
                ★ {summary.totalOptimal.toLocaleString()}
              </span>
              <span className="progress-stat-label">
                Optimal (unassisted)
              </span>
            </div>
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

          {/* Replay Non-Optimal Boards */}
          {nonOptimalList.length > 0 && (
            <div className="progress-transfer">
              <button
                type="button"
                className="progress-transfer-toggle"
                onClick={() => setShowNonOptimal((s) => !s)}
              >
                <span>
                  Replay for ★ Optimal ({nonOptimalList.length})
                </span>
                <span>{showNonOptimal ? '▴' : '▾'}</span>
              </button>
              {showNonOptimal && (
                <div className="progress-replay-list">
                  {nonOptimalList.slice(0, 30).map((rec) => (
                    <div key={rec.code} className="progress-replay-row">
                      <div className="progress-replay-info">
                        <strong>{rec.moves} moves</strong>
                        <span>
                          Best: {rec.bestMoves} mv (+{rec.bestMoves - rec.moves})
                        </span>
                      </div>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => onPlaySavedBoard(rec)}
                      >
                        Play
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Per-Tier Progress Bars (click to expand move-by-move breakdown) */}
          <div className="progress-tier-list">
            {summary.tiers.map((t) => {
              const isOpen = expandedTier === t.tier;
              const tierPct = formatProgressPct(t.solved, t.total);
              return (
                <div key={t.tier} className="progress-tier-item">
                  <button
                    type="button"
                    className="progress-tier-btn"
                    onClick={() => {
                      setExpandedTier(isOpen ? null : t.tier);
                      setSelectedMoves(null);
                    }}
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
                    <>
                      <div className="progress-move-grid">
                        {t.byMove.map((row) => {
                          const canInspect = row.solved > 0;
                          const isSelected = selectedMoves === row.moves;
                          return (
                            <button
                              key={row.moves}
                              type="button"
                              disabled={!canInspect}
                              onClick={() =>
                                setSelectedMoves(isSelected ? null : row.moves)
                              }
                              className={`progress-move-cell ${
                                row.solved > 0 ? 'has-solved' : ''
                              } ${
                                row.total > 0 && row.solved >= row.total
                                  ? 'completed'
                                  : ''
                              } ${isSelected ? 'selected' : ''}`}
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
                          );
                        })}
                      </div>

                      {selectedMoves !== null &&
                        t.byMove.some((r) => r.moves === selectedMoves) &&
                        selectedMoveSolves.length > 0 && (
                          <div className="progress-replay-list in-tier">
                            <div className="progress-replay-heading">
                              Solved {selectedMoves}-move boards (tap Play to
                              replay)
                            </div>
                            {selectedMoveSolves.slice(0, 25).map((rec) => (
                              <div key={rec.code} className="progress-replay-row">
                                <div className="progress-replay-info">
                                  <strong>
                                    {rec.optimal ? '★ Optimal' : `Best: ${rec.bestMoves} mv`}
                                  </strong>
                                  <code>{rec.code.slice(0, 14)}…</code>
                                </div>
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  onClick={() => onPlaySavedBoard(rec)}
                                >
                                  Play
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                    </>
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
      </div>
    </div>
  );
};
