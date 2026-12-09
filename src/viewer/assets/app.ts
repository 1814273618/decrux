export const VIEWER_APP_SCRIPT = `
const state = {
  runs: [],
  selectedRunId: null,
  bundle: null,
  activeTab: 'ledger',
  stepIndex: 0,
  claimFilter: 'all',
  docViewMode: 'rendered',
  graphEdgeFilter: 'all',
  graphZoom: 1,
  playing: false,
  playTimer: null,
  selectedGraphItem: null,
  sseConnected: false,
};

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtNum(n) {
  return Number(n || 0).toLocaleString('en-US');
}

function fmtDur(ms) {
  if (!ms || ms < 1000) return (ms || 0) + 'ms';
  return (ms / 1000).toFixed(1) + 's';
}

function truncate(s, max = 90) {
  const clean = String(s || '').replace(/\\s+/g, ' ').trim();
  return clean.length <= max ? clean : clean.slice(0, max - 1) + '…';
}

// Lightweight token-level LCS diff supporting both Latin words and CJK characters.
function splitDiffTokens(text) {
  return String(text || '').match(/[\\u4e00-\\u9fff]|[A-Za-z0-9_.-]+|\\s+|[^\\s\\u4e00-\\u9fffA-Za-z0-9_.-]/g) || [];
}

function renderRevisionDiff(prevText, nextText) {
  const a = splitDiffTokens(prevText);
  const b = splitDiffTokens(nextText);
  if (a.length * b.length > 40000) {
    return '<div class="diff-line"><span class="diff-del">' + esc(prevText) + '</span> → <span class="diff-ins">' + esc(nextText) + '</span></div>';
  }
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  let i = 0, j = 0;
  const parts = [];
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      parts.push({ type: 'eq', text: a[i] });
      i++; j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      parts.push({ type: 'del', text: a[i++] });
    } else {
      parts.push({ type: 'ins', text: b[j++] });
    }
  }
  while (i < m) parts.push({ type: 'del', text: a[i++] });
  while (j < n) parts.push({ type: 'ins', text: b[j++] });

  const merged = [];
  for (const p of parts) {
    const last = merged[merged.length - 1];
    if (last && last.type === p.type) last.text += p.text;
    else merged.push({ ...p });
  }
  return '<div class="diff-line">' + merged.map((p) => {
    if (p.type === 'del') return '<span class="diff-del">' + esc(p.text) + '</span>';
    if (p.type === 'ins') return '<span class="diff-ins">' + esc(p.text) + '</span>';
    return esc(p.text);
  }).join('') + '</div>';
}

// XSS-safe zero-dependency Markdown renderer (escapes all HTML first).
function formatInlineMd(escapedLine) {
  return escapedLine
    .replace(/\`([^\`]+)\`/g, '<code>$1</code>')
    .replace(/\\*\\*([^*]+)\\*\\*/g, '<strong>$1</strong>')
    .replace(/_([^_]+)_/g, '<em>$1</em>');
}

function splitMdTableRow(line) {
  const trimmed = line.trim().replace(/^\\|/, '').replace(/\\|$/, '');
  const cells = [];
  let cur = '';
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] === '\\\\' && trimmed[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (trimmed[i] === '|') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += trimmed[i];
    }
  }
  cells.push(cur.trim());
  return cells;
}

function renderMarkdownSafe(rawMd) {
  const lines = String(rawMd || '').split(/\\r?\\n/);
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }

    // Heading
    const hMatch = /^(#{1,3})\\s+(.*)$/.exec(line);
    if (hMatch) {
      const lvl = hMatch[1].length;
      out.push('<h' + lvl + '>' + formatInlineMd(esc(hMatch[2])) + '</h' + lvl + '>');
      i++;
      continue;
    }

    // Blockquote
    if (line.startsWith('> ')) {
      const qLines = [];
      while (i < lines.length && lines[i].startsWith('> ')) {
        qLines.push(formatInlineMd(esc(lines[i].slice(2))));
        i++;
      }
      out.push('<blockquote>' + qLines.join('<br/>') + '</blockquote>');
      continue;
    }

    // Table
    if (line.trim().startsWith('|') && i + 1 < lines.length && /^\\|[\\s|:-]+\\|?$/.test(lines[i + 1].trim())) {
      const headers = splitMdTableRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        rows.push(splitMdTableRow(lines[i]));
        i++;
      }
      out.push(
        '<div class="md-table-wrap"><table><thead><tr>' +
        headers.map((h) => '<th>' + formatInlineMd(esc(h)) + '</th>').join('') +
        '</tr></thead><tbody>' +
        rows.map((r) => '<tr>' + r.map((cell) => '<td>' + formatInlineMd(esc(cell)) + '</td>').join('') + '</tr>').join('') +
        '</tbody></table></div>',
      );
      continue;
    }

    // Unordered list / checklist
    if (/^\\s*-\\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\\s*-\\s+/.test(lines[i])) {
        const body = lines[i].replace(/^\\s*-\\s+/, '');
        if (body.startsWith('[ ] ')) {
          items.push('<li style="list-style:none;margin-left:-14px;">☐ ' + formatInlineMd(esc(body.slice(4))) + '</li>');
        } else if (body.startsWith('[x] ') || body.startsWith('[X] ')) {
          items.push('<li style="list-style:none;margin-left:-14px;">☑ ' + formatInlineMd(esc(body.slice(4))) + '</li>');
        } else {
          items.push('<li>' + formatInlineMd(esc(body)) + '</li>');
        }
        i++;
      }
      out.push('<ul>' + items.join('') + '</ul>');
      continue;
    }

    // Paragraph
    const pLines = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,3}\\s|>\\s|\\||\\s*-\\s)/.test(lines[i])) {
      pLines.push(formatInlineMd(esc(lines[i])));
      i++;
    }
    out.push('<p>' + pLines.join(' ') + '</p>');
  }

  return '<div class="md-rendered">' + out.join('') + '</div>';
}

function stopPlayback() {
  state.playing = false;
  if (state.playTimer) {
    clearInterval(state.playTimer);
    state.playTimer = null;
  }
}

async function fetchRuns(silent = false) {
  const res = await fetch('/api/runs');
  const data = await res.json();
  state.runs = data.runs || [];
  renderSidebar();
  if (state.runs.length > 0) {
    const keep = state.runs.find((r) => r.id === state.selectedRunId);
    if (!silent || !keep) {
      await selectRun((keep || state.runs[0]).id);
    }
  } else {
    document.getElementById('mainArea').innerHTML =
      '<div class="empty-state"><h3>No trace.json runs found</h3><p>Run <code>decrux run "&lt;question&gt;" --out ./out</code> — new runs appear automatically via live SSE.</p></div>';
  }
}

async function selectRun(runId) {
  stopPlayback();
  state.selectedRunId = runId;
  state.selectedGraphItem = null;
  renderSidebar();
  const res = await fetch('/api/runs/' + encodeURIComponent(runId) + '/bundle');
  state.bundle = await res.json();
  state.stepIndex = Math.max(0, (state.bundle.timeline.steps.length || 1) - 1);
  if (state.activeTab === 'compare' && !state.bundle.comparisonMarkdown) {
    state.activeTab = 'ledger';
  }
  renderMain();
}

function renderSidebar() {
  const liveEl = document.getElementById('liveIndicator');
  if (liveEl) {
    liveEl.style.display = state.sseConnected ? 'inline-flex' : 'none';
  }
  const el = document.getElementById('runList');
  if (!state.runs.length) {
    el.innerHTML = '<div class="empty-state">No runs discovered.</div>';
    return;
  }
  el.innerHTML = state.runs
    .map((r) => {
      const isActive = r.id === state.selectedRunId;
      const vClass = r.verdictStatus === 'CONVERGED' ? 'pill-ok' : 'pill-warn';
      const gatePill =
        r.telemetry.blockedConcessions > 0
          ? '<span class="pill pill-danger">🛡 ' + r.telemetry.blockedConcessions + '</span>'
          : '';
      return (
        '<div class="run-item ' + (isActive ? 'active' : '') + '" data-run-id="' + esc(r.id) + '">' +
        '<div class="run-item-top">' +
        '<span class="run-label">' + esc(r.label) + '</span>' +
        '<span class="pill ' + vClass + '">' + esc(r.verdictStatus === 'CONVERGED' ? 'CONVERGED' : 'SPLIT') + '</span>' +
        '</div>' +
        '<div class="run-question">' + esc(r.question) + '</div>' +
        '<div class="run-meta">' +
        '<span>' + esc(r.preset) + '</span>' +
        '<span>R' + r.telemetry.roundsExecuted + '</span>' +
        '<span>C:' + r.telemetry.totalClaims + '</span>' +
        '<span>CH:' + r.telemetry.totalChallenges + '</span>' +
        gatePill +
        '</div></div>'
      );
    })
    .join('');

  el.querySelectorAll('.run-item').forEach((item) => {
    item.addEventListener('click', () => selectRun(item.getAttribute('data-run-id')));
  });
}

function currentStep() {
  const steps = state.bundle?.timeline?.steps || [];
  return steps[state.stepIndex] || steps[0];
}

function renderMain() {
  const main = document.getElementById('mainArea');
  if (!state.bundle) return;
  const { trace, compiled, timeline, comparisonMarkdown } = state.bundle;
  const t = trace.telemetry;
  const vClass = compiled.verdictStatus === 'CONVERGED' ? 'pill-ok' : 'pill-warn';

  const reasoningSub =
    t.tokenUsage.total.reasoningTokens > 0
      ? 'incl. ' + fmtNum(t.tokenUsage.total.reasoningTokens) + ' reasoning'
      : 'in ' + fmtNum(t.tokenUsage.total.promptTokens) + ' / out ' + fmtNum(t.tokenUsage.total.completionTokens);

  const tabs = [
    { id: 'ledger', label: 'Ledger & Replay' },
    { id: 'graph', label: 'Argument Graph' },
    { id: 'crux', label: 'Crux Matrix (' + compiled.cruxMatrix.length + ')' },
    { id: 'decision', label: 'Decision Record (ADR)' },
  ];
  if (comparisonMarkdown) {
    tabs.push({ id: 'compare', label: 'Naive Comparison' });
  }

  main.innerHTML =
    '<section class="header-card">' +
    '<h1 class="question-title">' + esc(trace.question) + '</h1>' +
    '<div class="badge-row">' +
    '<span class="pill ' + vClass + '">' + esc(compiled.verdictStatus) + '</span>' +
    '<span class="pill pill-muted">' + esc(trace.convergence.reason) + '</span>' +
    '<span class="pill pill-muted">preset: ' + esc(trace.preset) + '</span>' +
    '<span class="pill pill-a">Agent A: ' + esc(trace.models.agentA) + '</span>' +
    '<span class="pill pill-b">Agent B: ' + esc(trace.models.agentB) + '</span>' +
    '</div>' +
    '<div class="kpi-grid">' +
    kpiHtml('Rounds', t.roundsExecuted + ' / ' + t.maxRounds, trace.convergence.reason) +
    kpiHtml('Claims', String(t.totalClaims), t.activeClaims + ' active · ' + t.revisedClaims + ' rev · ' + t.concededClaims + ' killed') +
    kpiHtml('Challenges', String(t.totalChallenges), t.revisedChallenges + ' rev · ' + t.concededChallenges + ' kill · ' + t.openChallenges + ' open') +
    kpiHtml('Blocked Concessions', String(t.blockedConcessions), t.gateRejections + ' gate rejection(s)') +
    kpiHtml('Unverified Live', String(t.unverifiedClaims), 'auto-tagged [UNVERIFIED]') +
    kpiHtml('Tokens / Time', fmtNum(t.tokenUsage.total.totalTokens), reasoningSub + ' · ' + fmtDur(t.durationMs)) +
    '</div>' +
    '</section>' +
    '<nav class="tabs">' +
    tabs.map((tb) => '<button class="tab-btn ' + (state.activeTab === tb.id ? 'active' : '') + '" data-tab="' + tb.id + '">' + esc(tb.label) + '</button>').join('') +
    '</nav>' +
    (state.activeTab === 'ledger' || state.activeTab === 'graph' ? renderScrubberHtml(timeline) : '') +
    '<div id="tabContent"></div>';

  main.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeTab = btn.getAttribute('data-tab');
      renderMain();
    });
  });

  if (state.activeTab === 'ledger' || state.activeTab === 'graph') {
    bindScrubberEvents(timeline);
  }

  const content = document.getElementById('tabContent');
  if (state.activeTab === 'ledger') renderLedgerTab(content);
  else if (state.activeTab === 'graph') renderGraphTab(content);
  else if (state.activeTab === 'crux') renderCruxTab(content);
  else if (state.activeTab === 'decision') renderDecisionTab(content);
  else if (state.activeTab === 'compare') renderCompareTab(content);
}

function kpiHtml(label, value, sub) {
  return '<div class="kpi"><div class="kpi-label">' + esc(label) + '</div><div class="kpi-value">' + esc(value) + '</div><div class="kpi-sub">' + esc(sub) + '</div></div>';
}

function renderScrubberHtml(timeline) {
  const steps = timeline.steps || [];
  const step = currentStep();
  if (!step) return '';

  const stepPills = steps
    .map((s) => {
      const shortLbl = s.phase === 0 ? 'P0 Draft' : (s.isSettlement ? 'Settle·' + s.agent : 'R' + s.round + '·' + s.agent);
      const cls =
        'step-pill' +
        (s.index === state.stepIndex ? ' active' : '') +
        (s.gateRejectionsInStep > 0 ? ' has-gate' : '') +
        (s.isSettlement ? ' is-settlement' : '');
      return '<button class="' + cls + '" data-step="' + s.index + '">' + esc(shortLbl) + (s.gateRejectionsInStep > 0 ? ' 🛡' : '') + '</button>';
    })
    .join('');

  const gateAlerts = (step.attempts || [])
    .filter((a) => !a.gate.passed)
    .map((a) => {
      const vs = (a.gate.violations || [])
        .map((v) => '<li><code>[' + esc(v.code) + ']</code> ' + esc(v.message) + '</li>')
        .join('');
      return (
        '<div class="gate-alert"><strong>[GATE BLOCKED]</strong> Attempt #' + a.attempt +
        ' rejected (blockedConcessions=' + a.gate.blockedConcessions +
        ')<ul class="kv-list" style="margin-top:4px;color:var(--text);">' + vs + '</ul></div>'
      );
    })
    .join('');

  const opsHtml =
    step.appliedOperations.length === 0
      ? '<div style="color:var(--muted);font-size:12.5px;margin-top:6px;">No ledger mutations committed in this turn (quiescent).</div>'
      : '<div class="op-list">' +
        step.appliedOperations
          .map((op) => {
            const aClass = op.agent === 'A' ? 'pill-a' : 'pill-b';
            let opClass = 'pill-ok';
            let desc = '';
            if (op.op === 'ASSERT') {
              opClass = 'pill-ok';
              desc = '<strong>' + esc(op.claimId) + '</strong> ' + esc(truncate(op.statement, 150));
            } else if (op.op === 'CHALLENGE') {
              opClass = 'pill-warn';
              desc = '<strong>' + esc(op.challengeId) + ' → ' + esc(op.targetClaimId) + '</strong> (' + esc(op.flawType) + '): ' + esc(truncate(op.argument, 150));
            } else if (op.op === 'CONCEDE') {
              opClass = 'pill-danger';
              desc = '<strong>' + esc(op.targetClaimId) + '</strong> (falsified by ' + esc(op.falsifierChallengeId) + '): ' + esc(truncate(op.whatChanged, 150));
            } else if (op.op === 'REVISE') {
              opClass = 'pill-info';
              desc = '<strong>' + esc(op.targetClaimId) + '</strong> (via ' + esc(op.triggerChallengeId) + '): ' + esc(truncate(op.revisedStatement, 150));
            } else if (op.op === 'DEFEND') {
              opClass = 'pill-violet';
              desc = '<strong>' + esc(op.targetClaimId) + '</strong> (vs ' + esc(op.targetChallengeId) + '): ' + esc(truncate(op.argument, 150));
            }
            return '<div class="op-row"><span class="pill ' + aClass + '">Agent ' + esc(op.agent) + '</span><span class="pill ' + opClass + '">' + esc(op.op) + '</span><span>' + desc + '</span></div>';
          })
          .join('') +
        '</div>';

  const summaryBlock =
    step.phase === 0
      ? '<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:8px;">' +
        '<div class="crux-side side-a"><strong>Agent A Blind Position:</strong> ' + esc(step.positionSummaryA) + '</div>' +
        '<div class="crux-side side-b"><strong>Agent B Blind Position:</strong> ' + esc(step.positionSummaryB) + '</div>' +
        '</div>'
      : step.positionSummary
        ? '<div style="margin-top:6px;color:var(--muted);font-size:13px;"><strong>Stance:</strong> ' + esc(step.positionSummary) + '</div>'
        : '';

  return (
    '<section class="scrubber">' +
    '<div class="scrubber-controls">' +
    '<button class="btn" id="prevStepBtn" ' + (state.stepIndex <= 0 ? 'disabled' : '') + '>← Prev</button>' +
    '<button class="btn btn-primary" id="playStepBtn">' + (state.playing ? '⏸ Pause' : '▶ Replay') + '</button>' +
    '<button class="btn" id="nextStepBtn" ' + (state.stepIndex >= steps.length - 1 ? 'disabled' : '') + '>Next →</button>' +
    '<button class="btn" id="endStepBtn" ' + (state.stepIndex >= steps.length - 1 ? 'disabled' : '') + '>Final ⏭</button>' +
    '<input class="scrubber-range" type="range" id="stepSlider" min="0" max="' + Math.max(0, steps.length - 1) + '" value="' + state.stepIndex + '" />' +
    '<span class="pill pill-muted">Step ' + (state.stepIndex + 1) + ' / ' + steps.length + ' · ' + fmtNum(step.usage.totalTokens) + ' tok</span>' +
    '</div>' +
    '<div class="step-pills">' + stepPills + '</div>' +
    '<div class="step-detail">' +
    '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">' +
    '<strong>' + esc(step.title) + '</strong>' +
    '<span style="color:var(--muted);font-size:12px;">' + esc(step.subtitle) + ' · ' + fmtDur(step.latencyMs) + '</span>' +
    '</div>' +
    summaryBlock +
    gateAlerts +
    opsHtml +
    '</div>' +
    '</section>'
  );
}

function bindScrubberEvents(timeline) {
  const maxIdx = Math.max(0, (timeline.steps?.length || 1) - 1);
  const setStep = (idx) => {
    state.stepIndex = Math.max(0, Math.min(maxIdx, idx));
    renderMain();
  };
  document.getElementById('prevStepBtn')?.addEventListener('click', () => { stopPlayback(); setStep(state.stepIndex - 1); });
  document.getElementById('nextStepBtn')?.addEventListener('click', () => { stopPlayback(); setStep(state.stepIndex + 1); });
  document.getElementById('endStepBtn')?.addEventListener('click', () => { stopPlayback(); setStep(maxIdx); });
  document.getElementById('stepSlider')?.addEventListener('input', (e) => { stopPlayback(); setStep(Number(e.target.value)); });
  document.querySelectorAll('.step-pill').forEach((p) => {
    p.addEventListener('click', () => { stopPlayback(); setStep(Number(p.getAttribute('data-step'))); });
  });
  document.getElementById('playStepBtn')?.addEventListener('click', () => {
    if (state.playing) {
      stopPlayback();
      renderMain();
    } else {
      if (state.stepIndex >= maxIdx) state.stepIndex = 0;
      state.playing = true;
      renderMain();
      state.playTimer = setInterval(() => {
        if (state.stepIndex >= maxIdx) {
          stopPlayback();
          renderMain();
          return;
        }
        state.stepIndex++;
        renderMain();
      }, 1400);
    }
  });
}

function renderLedgerTab(container) {
  const step = currentStep();
  const snap = step.ledgerSnapshot;
  const touchedIds = new Set();
  for (const op of step.appliedOperations) {
    if (op.claimId) touchedIds.add(op.claimId);
    if (op.targetClaimId) touchedIds.add(op.targetClaimId);
  }

  const filters = [
    { id: 'all', label: 'All (' + snap.claims.length + ')' },
    { id: 'A', label: 'Agent A (' + snap.claims.filter((c) => c.author === 'A').length + ')' },
    { id: 'B', label: 'Agent B (' + snap.claims.filter((c) => c.author === 'B').length + ')' },
    { id: 'active', label: 'Active' },
    { id: 'revised', label: 'Revised' },
    { id: 'conceded', label: 'Killed' },
    { id: 'unverified', label: 'Unverified' },
  ];

  const filtered = snap.claims.filter((c) => {
    if (state.claimFilter === 'A') return c.author === 'A';
    if (state.claimFilter === 'B') return c.author === 'B';
    if (state.claimFilter === 'active') return c.status === 'active';
    if (state.claimFilter === 'revised') return c.status === 'revised';
    if (state.claimFilter === 'conceded') return c.status === 'conceded';
    if (state.claimFilter === 'unverified') return !c.verified;
    return true;
  });

  const cards = filtered
    .map((c) => {
      const chs = snap.challenges.filter((ch) => ch.targetClaimId === c.id);
      const authorCls = c.author === 'A' ? 'pill-a' : 'pill-b';
      const statusBadge =
        c.status === 'conceded'
          ? '<span class="pill pill-danger">KILLED</span>'
          : c.status === 'revised'
            ? '<span class="pill pill-info">REVISED ×' + c.revisions.length + '</span>'
            : '<span class="pill pill-ok">ACTIVE</span>';
      const verBadge = c.verified
        ? '<span class="pill pill-muted">VERIFIED</span>'
        : '<span class="pill pill-warn">UNVERIFIED</span>';

      const chHtml = chs
        .map(
          (ch) =>
            '<div class="challenge-chip st-' + esc(ch.status) + '">' +
            '<div><strong>' + esc(ch.id) + '</strong> · Agent ' + esc(ch.author) + ' · <code>' + esc(ch.flawType) + '</code> · <strong>' + esc(ch.status.toUpperCase()) + '</strong></div>' +
            '<div style="margin-top:3px;">' + esc(ch.argument) + '</div>' +
            (ch.resolution
              ? '<div style="margin-top:4px;color:var(--muted);">↳ <strong>' + esc(ch.resolution.action) + '</strong> (R' + ch.resolution.round + '): ' + esc(ch.resolution.detail) + '</div>'
              : '') +
            '</div>',
        )
        .join('');

      const revHtml =
        c.revisions.length > 0
          ? '<details class="rev-box"><summary>Revision Diff (' + c.revisions.length + ')</summary><ul class="kv-list" style="margin-top:6px;">' +
            c.revisions
              .map(
                (r) =>
                  '<li><strong>R' + r.round + ' (' + esc(r.triggerChallengeId) + ')</strong>' +
                  renderRevisionDiff(r.previousStatement, r.revisedStatement) +
                  '</li>',
              )
              .join('') +
            '</ul></details>'
          : '';

      const concessionHtml = c.concession
        ? '<div class="gate-alert" style="margin-top:0;"><strong>Killed in R' + c.concession.round + ' by ' + esc(c.concession.falsifierChallengeId) + ':</strong> ' + esc(c.concession.whatChanged) + '</div>'
        : '';

      return (
        '<article class="claim-card status-' + esc(c.status) + (touchedIds.has(c.id) ? ' changed-now' : '') + '">' +
        '<div class="claim-header">' +
        '<div style="display:flex;gap:6px;align-items:center;">' +
        '<span class="claim-id">' + esc(c.id) + '</span>' +
        '<span class="pill ' + authorCls + '">Agent ' + esc(c.author) + '</span>' +
        statusBadge + verBadge +
        '</div>' +
        '<span class="pill pill-muted">conf ' + c.confidence.toFixed(2) + ' · R' + c.roundCreated + '</span>' +
        '</div>' +
        '<p class="claim-stmt">' + esc(c.statement) + '</p>' +
        (c.assumptions.length
          ? '<div><div style="font-size:11px;color:var(--muted);font-weight:600;">ASSUMPTIONS</div><ul class="kv-list">' +
            c.assumptions.map((a) => '<li>' + esc(a) + '</li>').join('') + '</ul></div>'
          : '') +
        (c.evidence.length
          ? '<div><div style="font-size:11px;color:var(--muted);font-weight:600;">EVIDENCE</div><ul class="kv-list">' +
            c.evidence.map((e) => '<li>' + esc(e) + '</li>').join('') + '</ul></div>'
          : '') +
        concessionHtml + chHtml + revHtml +
        '</article>'
      );
    })
    .join('');

  container.innerHTML =
    '<div class="filter-bar">' +
    filters.map((f) => '<button class="btn ' + (state.claimFilter === f.id ? 'btn-primary' : '') + '" data-filter="' + f.id + '">' + esc(f.label) + '</button>').join('') +
    '</div>' +
    (filtered.length
      ? '<div class="claims-grid">' + cards + '</div>'
      : '<div class="empty-state">No claims match this filter at the selected replay step.</div>');

  container.querySelectorAll('[data-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.claimFilter = btn.getAttribute('data-filter');
      renderLedgerTab(container);
    });
  });
}

function renderGraphTab(container) {
  const snap = currentStep().ledgerSnapshot;
  const claimsA = snap.claims.filter((c) => c.author === 'A');
  const claimsB = snap.claims.filter((c) => c.author === 'B');
  const rows = Math.max(claimsA.length, claimsB.length, 1);

  const nodeW = 240;
  const nodeH = 66;
  const gapY = 20;
  const padX = 24;
  const padY = 42;
  const colGap = 240;
  const svgW = padX * 2 + nodeW * 2 + colGap;
  const svgH = padY + rows * (nodeH + gapY) + 28;

  const pos = new Map();
  claimsA.forEach((c, i) => pos.set(c.id, { x: padX, y: padY + i * (nodeH + gapY), side: 'A', claim: c }));
  claimsB.forEach((c, i) => pos.set(c.id, { x: padX + nodeW + colGap, y: padY + i * (nodeH + gapY), side: 'B', claim: c }));

  const statusColors = { open: '#f59e0b', revised: '#06b6d4', conceded: '#f43f5e', rebutted: '#a78bfa' };

  const visibleChallenges = snap.challenges.filter((ch) =>
    state.graphEdgeFilter === 'all' ? true : ch.status === state.graphEdgeFilter,
  );

  const chOffset = new Map();
  const edgesSvg = visibleChallenges
    .map((ch) => {
      const target = pos.get(ch.targetClaimId);
      if (!target) return '';
      const idx = chOffset.get(ch.targetClaimId) || 0;
      chOffset.set(ch.targetClaimId, idx + 1);

      const challengerClaims = ch.author === 'A' ? claimsA : claimsB;
      const anchorClaim = challengerClaims[idx % Math.max(1, challengerClaims.length)];
      const originPos = anchorClaim ? pos.get(anchorClaim.id) : null;

      const startX = ch.author === 'A' ? padX + nodeW : padX + nodeW + colGap;
      const startY = originPos ? originPos.y + nodeH / 2 : target.y + nodeH / 2;
      const endX = target.side === 'A' ? target.x + nodeW : target.x;
      const endY = target.y + 18 + (idx % 3) * 16;

      const midX = (startX + endX) / 2;
      const curveBias = (idx - 0.5) * 18;
      const color = statusColors[ch.status] || '#94a3b8';
      const isSel = state.selectedGraphItem?.type === 'challenge' && state.selectedGraphItem.id === ch.id;

      return (
        '<g class="graph-edge" data-edge-id="' + esc(ch.id) + '" style="cursor:pointer;">' +
        '<path d="M ' + startX + ' ' + startY + ' C ' + midX + ' ' + (startY + curveBias) + ', ' + midX + ' ' + (endY - curveBias) + ', ' + endX + ' ' + endY + '" ' +
        'fill="none" stroke="' + color + '" stroke-width="' + (isSel ? '3.2' : '2') + '" ' +
        (ch.status === 'open' ? 'stroke-dasharray="6 3" ' : '') +
        'marker-end="url(#arrow-' + ch.status + ')" opacity="0.9" />' +
        '<rect x="' + (midX - 24) + '" y="' + ((startY + endY) / 2 - 10 + curveBias * 0.35) + '" width="48" height="18" rx="9" fill="' + color + '" />' +
        '<text x="' + midX + '" y="' + ((startY + endY) / 2 + 3 + curveBias * 0.35) + '" text-anchor="middle" font-size="10" font-weight="700" font-family="monospace" fill="#0b0e14">' + esc(ch.id) + '</text>' +
        '</g>'
      );
    })
    .join('');

  const nodesSvg = [...pos.values()]
    .map(({ x, y, side, claim }) => {
      const isSel = state.selectedGraphItem?.type === 'claim' && state.selectedGraphItem.id === claim.id;
      const stroke = claim.status === 'conceded' ? '#f43f5e' : side === 'A' ? '#38bdf8' : '#c084fc';
      const opacity = claim.status === 'conceded' ? '0.55' : '1';
      const badge =
        claim.status === 'conceded' ? 'KILLED'
          : claim.status === 'revised' ? 'REV×' + claim.revisions.length
            : claim.verified ? 'ACTIVE' : 'UNVERIFIED';

      return (
        '<g class="graph-node" data-node-id="' + esc(claim.id) + '" style="cursor:pointer;" opacity="' + opacity + '">' +
        '<rect x="' + x + '" y="' + y + '" width="' + nodeW + '" height="' + nodeH + '" rx="9" ' +
        'fill="#182030" stroke="' + stroke + '" stroke-width="' + (isSel ? '2.8' : '1.4') + '" ' +
        (claim.status === 'conceded' ? 'stroke-dasharray="5 3" ' : '') + '/>' +
        '<text x="' + (x + 10) + '" y="' + (y + 19) + '" font-size="12" font-weight="700" font-family="monospace" fill="' + stroke + '">' + esc(claim.id) + '</text>' +
        '<text x="' + (x + nodeW - 10) + '" y="' + (y + 19) + '" text-anchor="end" font-size="10" font-family="monospace" fill="#8b9bb4">' + esc(badge) + ' · ' + claim.confidence.toFixed(2) + '</text>' +
        '<foreignObject x="' + (x + 10) + '" y="' + (y + 24) + '" width="' + (nodeW - 20) + '" height="36">' +
        '<div xmlns="http://www.w3.org/1999/xhtml" style="font-size:11px;line-height:1.35;color:#e6edf7;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;">' +
        esc(claim.statement) +
        '</div></foreignObject>' +
        '</g>'
      );
    })
    .join('');

  const defs = Object.entries(statusColors)
    .map(([st, color]) => '<marker id="arrow-' + st + '" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="' + color + '" /></marker>')
    .join('');

  const edgeFilters = ['all', 'open', 'revised', 'conceded', 'rebutted'];
  const scaledW = Math.round(svgW * state.graphZoom);
  const scaledH = Math.round(svgH * state.graphZoom);

  container.innerHTML =
    '<div class="graph-layout">' +
    '<div class="graph-canvas-wrap">' +
    '<div class="graph-toolbar">' +
    '<div style="display:flex;gap:5px;flex-wrap:wrap;">' +
    edgeFilters.map((f) => '<button class="btn ' + (state.graphEdgeFilter === f ? 'btn-primary' : '') + '" data-edge-filter="' + f + '">' + esc(f === 'all' ? 'All Edges' : f) + '</button>').join('') +
    '</div>' +
    '<div style="display:flex;gap:5px;align-items:center;">' +
    '<button class="btn" id="zoomOutBtn">−</button>' +
    '<button class="btn" id="zoomResetBtn">' + Math.round(state.graphZoom * 100) + '%</button>' +
    '<button class="btn" id="zoomInBtn">+</button>' +
    '<button class="btn btn-primary" id="exportSvgBtn">Export SVG</button>' +
    '</div>' +
    '</div>' +
    '<div class="legend">' +
    '<span><span class="legend-dot" style="background:#38bdf8;"></span>Agent A Claims</span>' +
    '<span><span class="legend-dot" style="background:#c084fc;"></span>Agent B Claims</span>' +
    '<span><span class="legend-dot" style="background:#f59e0b;"></span>Open</span>' +
    '<span><span class="legend-dot" style="background:#06b6d4;"></span>Revised</span>' +
    '<span><span class="legend-dot" style="background:#f43f5e;"></span>Killed</span>' +
    '<span><span class="legend-dot" style="background:#a78bfa;"></span>Rebutted</span>' +
    '</div>' +
    '<svg id="argumentGraphSvg" xmlns="http://www.w3.org/2000/svg" width="' + scaledW + '" height="' + scaledH + '" viewBox="0 0 ' + svgW + ' ' + svgH + '">' +
    '<defs>' + defs + '</defs>' +
    '<text x="' + (padX + nodeW / 2) + '" y="22" text-anchor="middle" font-size="12" font-weight="700" fill="#38bdf8">AGENT A CLAIMS</text>' +
    '<text x="' + (padX + nodeW + colGap + nodeW / 2) + '" y="22" text-anchor="middle" font-size="12" font-weight="700" fill="#c084fc">AGENT B CLAIMS</text>' +
    edgesSvg + nodesSvg +
    '</svg>' +
    '</div>' +
    '<aside class="graph-inspector">' + renderGraphInspector(snap) + '</aside>' +
    '</div>';

  container.querySelectorAll('[data-edge-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.graphEdgeFilter = btn.getAttribute('data-edge-filter');
      renderGraphTab(container);
    });
  });
  document.getElementById('zoomOutBtn')?.addEventListener('click', () => { state.graphZoom = Math.max(0.5, Number((state.graphZoom - 0.15).toFixed(2))); renderGraphTab(container); });
  document.getElementById('zoomInBtn')?.addEventListener('click', () => { state.graphZoom = Math.min(2.0, Number((state.graphZoom + 0.15).toFixed(2))); renderGraphTab(container); });
  document.getElementById('zoomResetBtn')?.addEventListener('click', () => { state.graphZoom = 1; renderGraphTab(container); });
  document.getElementById('exportSvgBtn')?.addEventListener('click', () => {
    const svgEl = document.getElementById('argumentGraphSvg');
    if (svgEl) downloadText((state.selectedRunId || 'decrux') + '-graph.svg', svgEl.outerHTML, 'image/svg+xml');
  });
  container.querySelectorAll('.graph-node').forEach((node) => {
    node.addEventListener('click', () => {
      state.selectedGraphItem = { type: 'claim', id: node.getAttribute('data-node-id') };
      renderGraphTab(container);
    });
  });
  container.querySelectorAll('.graph-edge').forEach((edge) => {
    edge.addEventListener('click', () => {
      state.selectedGraphItem = { type: 'challenge', id: edge.getAttribute('data-edge-id') };
      renderGraphTab(container);
    });
  });
}

function renderGraphInspector(snap) {
  const sel = state.selectedGraphItem;
  if (!sel) {
    return '<div style="color:var(--muted);font-size:13px;"><strong>Graph Inspector</strong><p>Click any Claim node or Challenge edge to inspect assumptions, evidence, revision diff, and resolution details.</p></div>';
  }
  if (sel.type === 'claim') {
    const c = snap.claims.find((x) => x.id === sel.id);
    if (!c) return '<div style="color:var(--muted);">Claim not yet created at this step.</div>';
    const chs = snap.challenges.filter((ch) => ch.targetClaimId === c.id);
    return (
      '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px;">' +
      '<span class="pill ' + (c.author === 'A' ? 'pill-a' : 'pill-b') + '">' + esc(c.id) + ' · Agent ' + esc(c.author) + '</span>' +
      '<span class="pill pill-muted">' + esc(c.status.toUpperCase()) + '</span>' +
      '<span class="pill pill-muted">conf ' + c.confidence.toFixed(2) + '</span>' +
      '</div>' +
      '<p style="margin:0 0 10px;font-size:13.5px;">' + esc(c.statement) + '</p>' +
      '<div style="font-size:11px;color:var(--muted);font-weight:600;">ASSUMPTIONS</div>' +
      '<ul class="kv-list">' + (c.assumptions.length ? c.assumptions.map((a) => '<li>' + esc(a) + '</li>').join('') : '<li>(none)</li>') + '</ul>' +
      '<div style="font-size:11px;color:var(--muted);font-weight:600;margin-top:8px;">EVIDENCE</div>' +
      '<ul class="kv-list">' + (c.evidence.length ? c.evidence.map((e) => '<li>' + esc(e) + '</li>').join('') : '<li>[UNVERIFIED]</li>') + '</ul>' +
      (chs.length
        ? '<div style="font-size:11px;color:var(--muted);font-weight:600;margin-top:10px;">CHALLENGES (' + chs.length + ')</div>' +
          chs.map((ch) => '<div class="challenge-chip st-' + esc(ch.status) + '" style="margin-top:6px;"><strong>' + esc(ch.id) + '</strong> (' + esc(ch.flawType) + ', ' + esc(ch.status) + '): ' + esc(ch.argument) + '</div>').join('')
        : '')
    );
  }
  const ch = snap.challenges.find((x) => x.id === sel.id);
  if (!ch) return '<div style="color:var(--muted);">Challenge not yet raised at this step.</div>';
  return (
    '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px;">' +
    '<span class="pill pill-warn">' + esc(ch.id) + ' → ' + esc(ch.targetClaimId) + '</span>' +
    '<span class="pill pill-muted">' + esc(ch.flawType) + '</span>' +
    '<span class="pill pill-muted">' + esc(ch.status.toUpperCase()) + '</span>' +
    '</div>' +
    '<div style="font-size:12px;color:var(--muted);margin-bottom:6px;">Raised by Agent ' + esc(ch.author) + ' in Round ' + ch.roundCreated + '</div>' +
    '<p style="margin:0 0 10px;font-size:13.5px;">' + esc(ch.argument) + '</p>' +
    (ch.counterEvidence ? '<div style="font-size:12px;margin-bottom:8px;"><strong>Counter-evidence:</strong> ' + esc(ch.counterEvidence) + '</div>' : '') +
    (ch.resolution
      ? '<div class="challenge-chip st-' + esc(ch.status) + '"><strong>Resolution (' + esc(ch.resolution.action) + ' · R' + ch.resolution.round + '):</strong> ' + esc(ch.resolution.detail) + '</div>'
      : '<div class="gate-alert">Still OPEN — awaiting explicit response.</div>')
  );
}

function renderCruxTab(container) {
  const { compiled } = state.bundle;
  const cruxesHtml =
    compiled.cruxMatrix.length === 0
      ? '<div class="empty-state">No cruxes extracted.</div>'
      : compiled.cruxMatrix
          .map(
            (cx) =>
              '<article class="crux-card">' +
              '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:6px;">' +
              '<strong>' + esc(cx.cruxId) + '</strong>' +
              '<span class="pill pill-muted">' + esc(cx.claimId) + '</span>' +
              '<span class="pill pill-warn">' + esc(cx.flawType) + '</span>' +
              '<span class="pill pill-info">' + esc(cx.status) + '</span>' +
              '</div>' +
              '<div class="crux-sides">' +
              '<div class="crux-side side-a"><div style="font-size:11px;font-weight:700;color:var(--agent-a);margin-bottom:4px;">AGENT A</div>' + esc(cx.agentAPosition) + '</div>' +
              '<div class="crux-side side-b"><div style="font-size:11px;font-weight:700;color:var(--agent-b);margin-bottom:4px;">AGENT B</div>' + esc(cx.agentBPosition) + '</div>' +
              '</div>' +
              '<div class="experiment-box"><strong>Decisive Data / Experiment to Settle:</strong> ' + esc(cx.decisiveExperiment) + '</div>' +
              '</article>',
          )
          .join('');

  const risksHtml =
    '<div class="crux-card"><h3>Open Risks</h3><ul class="kv-list" style="color:var(--text);font-size:13px;">' +
    (compiled.openRisks.length ? compiled.openRisks.map((r) => '<li>' + esc(r) + '</li>').join('') : '<li>None flagged.</li>') +
    '</ul><h3 style="margin-top:14px;">Next Steps</h3><ul class="kv-list" style="color:var(--text);font-size:13px;">' +
    compiled.nextSteps.map((s) => '<li>' + esc(s) + '</li>').join('') +
    '</ul></div>';

  container.innerHTML = cruxesHtml + risksHtml;
}

function renderDecisionTab(container) {
  const md = state.bundle.decisionMarkdown || '';
  const traceStr = JSON.stringify(state.bundle.trace, null, 2);
  const bodyHtml = state.docViewMode === 'rendered'
    ? renderMarkdownSafe(md)
    : '<pre class="md-pre">' + esc(md) + '</pre>';

  container.innerHTML =
    '<div class="doc-toolbar">' +
    '<button class="btn ' + (state.docViewMode === 'rendered' ? 'btn-primary' : '') + '" id="modeRenderedBtn">Rendered</button>' +
    '<button class="btn ' + (state.docViewMode === 'raw' ? 'btn-primary' : '') + '" id="modeRawBtn">Raw Markdown</button>' +
    '<button class="btn" id="copyMdBtn">Copy decision.md</button>' +
    '<button class="btn" id="dlMdBtn">Download decision.md</button>' +
    '<button class="btn" id="dlTraceBtn">Download trace.json</button>' +
    '</div>' +
    bodyHtml;

  document.getElementById('modeRenderedBtn')?.addEventListener('click', () => { state.docViewMode = 'rendered'; renderDecisionTab(container); });
  document.getElementById('modeRawBtn')?.addEventListener('click', () => { state.docViewMode = 'raw'; renderDecisionTab(container); });
  document.getElementById('copyMdBtn')?.addEventListener('click', async (e) => {
    await navigator.clipboard.writeText(md);
    e.target.textContent = 'Copied ✓';
    setTimeout(() => (e.target.textContent = 'Copy decision.md'), 1500);
  });
  document.getElementById('dlMdBtn')?.addEventListener('click', () => downloadText('decision.md', md, 'text/markdown'));
  document.getElementById('dlTraceBtn')?.addEventListener('click', () => downloadText('trace.json', traceStr, 'application/json'));
}

function renderCompareTab(container) {
  const cmp = state.bundle.comparisonMarkdown || '';
  const naive = state.bundle.naiveTranscriptMarkdown || '';
  const renderBlock = (text) =>
    state.docViewMode === 'rendered'
      ? renderMarkdownSafe(text)
      : '<pre class="md-pre">' + esc(text) + '</pre>';

  container.innerHTML =
    '<div class="doc-toolbar">' +
    '<button class="btn ' + (state.docViewMode === 'rendered' ? 'btn-primary' : '') + '" id="cmpRenderedBtn">Rendered</button>' +
    '<button class="btn ' + (state.docViewMode === 'raw' ? 'btn-primary' : '') + '" id="cmpRawBtn">Raw Markdown</button>' +
    '</div>' +
    '<h3 style="margin-top:0;">Protocol Comparison (comparison.md)</h3>' +
    renderBlock(cmp) +
    (naive ? '<h3 style="margin-top:18px;">Naive Free-Form Chat Baseline (naive-transcript.md)</h3>' + renderBlock(naive) : '');

  document.getElementById('cmpRenderedBtn')?.addEventListener('click', () => { state.docViewMode = 'rendered'; renderCompareTab(container); });
  document.getElementById('cmpRawBtn')?.addEventListener('click', () => { state.docViewMode = 'raw'; renderCompareTab(container); });
}

function downloadText(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function connectLiveSse() {
  if (typeof EventSource === 'undefined') return;
  const es = new EventSource('/api/events');
  es.addEventListener('open', () => {
    state.sseConnected = true;
    renderSidebar();
  });
  es.addEventListener('runs_updated', () => {
    fetchRuns(true);
  });
  es.addEventListener('error', () => {
    state.sseConnected = false;
    renderSidebar();
  });
}

document.getElementById('refreshBtn').addEventListener('click', () => fetchRuns(false));
document.getElementById('themeBtn').addEventListener('click', () => {
  const html = document.documentElement;
  html.setAttribute('data-theme', html.getAttribute('data-theme') === 'dark' ? 'light' : 'dark');
});

window.addEventListener('keydown', (e) => {
  if (!state.bundle || (state.activeTab !== 'ledger' && state.activeTab !== 'graph')) return;
  if (e.target && ['INPUT', 'TEXTAREA', 'BUTTON'].includes(e.target.tagName)) return;
  const maxIdx = Math.max(0, state.bundle.timeline.steps.length - 1);
  if (e.key === 'ArrowLeft') {
    stopPlayback();
    state.stepIndex = Math.max(0, state.stepIndex - 1);
    renderMain();
  } else if (e.key === 'ArrowRight') {
    stopPlayback();
    state.stepIndex = Math.min(maxIdx, state.stepIndex + 1);
    renderMain();
  } else if (e.key === ' ') {
    e.preventDefault();
    document.getElementById('playStepBtn')?.click();
  }
});

connectLiveSse();
fetchRuns(false);
`;
