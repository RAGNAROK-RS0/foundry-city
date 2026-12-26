#!/usr/bin/env node
// Tally truth tests (Gate 2 Batch 4, #31): pure source-aware tally data helper.
import { tallyBoardData, tallyTokenText } from '../src/tally.js';
let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => { if (cond) { pass++; console.log(`PASS  ${name}${detail ? ' — ' + detail : ''}`); } else { fail++; console.log(`FAIL  ${name}${detail ? ' — ' + detail : ''}`); } };
const compact = (n) => { n = Number(n || 0); if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M'; if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K'; return String(Math.round(n)); };

const sim = tallyBoardData({ source: 'sim', mode: 'live', counts: { working: 9, seats: 18, sessions: 6, tokens: 2236189, pendingGates: 2 }, simRunning: true });
ok('SIM tally shows status cells only (no real numbers)', sim.label === 'CITY OPS · SIM' && JSON.stringify(sim.cells) === JSON.stringify([['TRUTH', 'SIM'], ['FORGE', 'RUN'], ['REAL', 'ISOLATED'], ['STAGE', 'ANVIL']]), JSON.stringify(sim.cells));
ok('SIM tally never leaks real counts into cells', !JSON.stringify(sim).includes('2.24M') && !JSON.stringify(sim).includes('2236189') && !JSON.stringify(sim).includes('18'));
const simPaused = tallyBoardData({ source: 'sim', simRunning: false });
ok('SIM paused forge says PAUSE', simPaused.cells[1][1] === 'PAUSE');

const live = tallyBoardData({ source: 'live', mode: 'live', counts: { working: 3, seats: 18, sessions: 6, tokens: 2236189, pendingGates: 1 }, compact });
ok('LIVE tally shows real ledger', live.label === 'REAL LEDGER · READ-ONLY' && live.cells[0][1] === '3/18' && live.cells[1][1] === 6 && live.cells[2][1] === '2.24M' && live.cells[3][1] === 1, JSON.stringify(live.cells));
const liveNull = tallyBoardData({ source: 'live', mode: 'live', counts: { working: 0, seats: 18, sessions: null, tokens: null, pendingGates: null }, compact });
ok('LIVE tally unknown tokens/sessions/gates show — not 0', liveNull.cells[1][1] === '—' && liveNull.cells[2][1] === '—' && liveNull.cells[3][1] === '—', JSON.stringify(liveNull.cells));
ok('tallyTokenText handles null/NaN/0', tallyTokenText(null, compact) === '—' && tallyTokenText('x', compact) === '—' && tallyTokenText(0, compact) === '0' && tallyTokenText(2236189, compact) === '2.24M');

const snap = tallyBoardData({ source: 'live', mode: 'snapshot', counts: { working: 1, seats: 18, sessions: 2, tokens: null, pendingGates: 0 }, compact });
ok('SNAPSHOT tally labelled and honest', snap.label === 'SNAPSHOT · NOT LIVE' && snap.cells[2][1] === '—', JSON.stringify(snap.cells));
const off = tallyBoardData({ source: 'live', mode: 'offline', counts: { working: 0, seats: 18 } });
ok('OFFLINE tally labelled FLEET OFFLINE', off.label === 'FLEET OFFLINE' && off.cells[0][1] === 'OFF');

const rep = tallyBoardData({ source: 'replay', mode: 'live', replay: { enabled: true, rangeLabel: '15m', speed: 60 }, replayStatus: 'replay-playing', lanes: [{ rows: [1, 2, 3] }, { rows: [1, 2] }] });
ok('REPLAY tally shows rows/range/state/mode', rep.label === 'REPLAY · 15m' && JSON.stringify(rep.cells) === JSON.stringify([['ROWS', '5'], ['RANGE', '15m'], ['STATE', 'PLAY'], ['MODE', 'REPLAY']]), JSON.stringify(rep.cells));
const repPaused = tallyBoardData({ source: 'replay', replay: { enabled: true, rangeLabel: '1h' }, replayStatus: 'replay-paused', lanes: [] });
ok('REPLAY paused shows PAUSE and 0 rows', repPaused.cells[0][1] === '0' && repPaused.cells[2][1] === 'PAUSE');
const repDis = tallyBoardData({ source: 'replay', replay: { enabled: false, rangeLabel: '15m' }, replayStatus: 'disabled', lanes: [] });
ok('REPLAY disabled state is —', repDis.cells[2][1] === '—');

console.log(`\nTALLY AUDIT ${fail ? 'FAILED' : 'PASSED'}: ${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
