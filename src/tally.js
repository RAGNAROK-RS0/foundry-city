// Pure, source-aware tally board data (Gate 2 Batch 4, #31).
// One number, one home: SIM never shows real fleet numbers; unknown values are an em dash.
export function tallyTokenText(tokens, compact = (n) => String(Math.round(Number(n) || 0))) {
  const n = Number(tokens);
  return tokens == null || !Number.isFinite(n) ? '—' : compact(n);
}

export function tallyBoardData({
  source = 'sim',
  mode = 'offline',
  counts = {},
  replay = {},
  replayStatus = '',
  lanes = [],
  simRunning = false,
  compact = (n) => String(Math.round(Number(n) || 0)),
} = {}) {
  const c = counts || {};
  const src = source === 'live' || source === 'replay' ? source : 'sim';
  if (src === 'sim') {
    return {
      label: 'CITY OPS · SIM',
      cells: [['TRUTH', 'SIM'], ['FORGE', simRunning ? 'RUN' : 'PAUSE'], ['REAL', 'ISOLATED'], ['STAGE', 'ANVIL']],
    };
  }
  if (src === 'replay') {
    const rp = replay || {};
    const rows = (Array.isArray(lanes) ? lanes : []).reduce((n, l) => n + ((l && l.rows) ? l.rows.length : 0), 0);
    const rlabel = rp.rangeLabel || '—';
    const play = replayStatus === 'replay-playing' ? 'PLAY' : (rp.enabled ? 'PAUSE' : '—');
    return {
      label: `REPLAY${rlabel && rlabel !== '—' ? ` · ${rlabel}` : ''}`,
      cells: [['ROWS', String(rows)], ['RANGE', rlabel], ['STATE', play], ['MODE', 'REPLAY']],
    };
  }
  const ledger = [['WORKING', `${c.working ?? '—'}/${c.seats ?? '—'}`], ['SESSIONS', c.sessions ?? '—'], ['TOKENS', tallyTokenText(c.tokens, compact)], ['GATES', c.pendingGates ?? '—']];
  if (mode === 'offline') {
    return { label: 'FLEET OFFLINE', cells: [['LIVE', 'OFF'], ['SEATS', '—'], ['WORKING', '—'], ['REPLAY', '—']] };
  }
  if (mode === 'snapshot') return { label: 'SNAPSHOT · NOT LIVE', cells: ledger };
  return { label: 'REAL LEDGER · READ-ONLY', cells: ledger };
}
