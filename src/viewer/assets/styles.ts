export const VIEWER_STYLES = `
:root {
  --bg: #0b0e14;
  --surface: #121722;
  --surface-2: #182030;
  --surface-3: #1f293d;
  --border: #263248;
  --text: #e6edf7;
  --muted: #8b9bb4;
  --agent-a: #38bdf8;
  --agent-a-bg: rgba(56, 189, 248, 0.12);
  --agent-b: #c084fc;
  --agent-b-bg: rgba(192, 132, 252, 0.12);
  --ok: #22c55e;
  --ok-bg: rgba(34, 197, 94, 0.14);
  --warn: #f59e0b;
  --warn-bg: rgba(245, 158, 11, 0.14);
  --danger: #f43f5e;
  --danger-bg: rgba(244, 63, 94, 0.15);
  --info: #06b6d4;
  --info-bg: rgba(6, 182, 212, 0.14);
  --violet: #a78bfa;
  --violet-bg: rgba(167, 139, 250, 0.14);
  --radius: 10px;
  --font-sans: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Hiragino Sans GB", sans-serif;
  --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}

html[data-theme="light"] {
  --bg: #f6f8fb;
  --surface: #ffffff;
  --surface-2: #f0f4f9;
  --surface-3: #e5ecf4;
  --border: #d5dfec;
  --text: #0f172a;
  --muted: #52627a;
  --agent-a: #0284c7;
  --agent-a-bg: rgba(2, 132, 199, 0.10);
  --agent-b: #9333ea;
  --agent-b-bg: rgba(147, 51, 234, 0.10);
  --ok: #15803d;
  --ok-bg: rgba(21, 128, 61, 0.11);
  --warn: #b45309;
  --warn-bg: rgba(180, 83, 9, 0.11);
  --danger: #be123c;
  --danger-bg: rgba(190, 18, 60, 0.10);
  --info: #0e7490;
  --info-bg: rgba(14, 116, 144, 0.11);
  --violet: #6d28d9;
  --violet-bg: rgba(109, 40, 217, 0.11);
}

* { box-sizing: border-box; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--text);
  font-family: var(--font-sans);
  font-size: 14px;
  line-height: 1.55;
  min-height: 100vh;
}

.app { display: grid; grid-template-columns: 280px 1fr; min-height: 100vh; }
@media (max-width: 960px) {
  .app { grid-template-columns: 1fr; }
  .sidebar { border-right: none; border-bottom: 1px solid var(--border); max-height: 260px; }
}

.sidebar {
  background: var(--surface);
  border-right: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  overflow-y: auto;
}
.brand {
  padding: 16px 16px 12px;
  border-bottom: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.brand-title { font-weight: 700; font-size: 16px; letter-spacing: -0.02em; display: flex; align-items: center; gap: 8px; }
.brand-tag { font-family: var(--font-mono); font-size: 11px; padding: 2px 6px; border-radius: 5px; background: var(--surface-3); color: var(--muted); }
.live-badge {
  display: inline-flex; align-items: center; gap: 4px;
  font-family: var(--font-mono); font-size: 10px; font-weight: 700;
  padding: 2px 6px; border-radius: 999px; background: var(--ok-bg); color: var(--ok);
}
.live-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--ok); }
.sidebar-actions { display: flex; gap: 6px; }
.icon-btn {
  background: var(--surface-2); color: var(--text); border: 1px solid var(--border);
  border-radius: 6px; padding: 4px 8px; font-size: 12px; cursor: pointer;
}
.icon-btn:hover { background: var(--surface-3); }

.run-list { padding: 10px; display: flex; flex-direction: column; gap: 8px; }
.run-item {
  padding: 10px 12px; border-radius: var(--radius); border: 1px solid var(--border);
  background: var(--surface-2); cursor: pointer; transition: border-color 0.15s, background 0.15s;
}
.run-item:hover { background: var(--surface-3); }
.run-item.active { border-color: var(--agent-a); box-shadow: 0 0 0 1px var(--agent-a); }
.run-item-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-bottom: 4px; }
.run-label { font-family: var(--font-mono); font-size: 12px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.run-question { font-size: 12.5px; color: var(--muted); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; margin-bottom: 6px; }
.run-meta { display: flex; flex-wrap: wrap; gap: 6px; font-size: 11px; color: var(--muted); font-family: var(--font-mono); }

.main { padding: 20px 24px 48px; overflow-x: hidden; max-width: 1400px; width: 100%; }

.pill {
  display: inline-flex; align-items: center; gap: 4px; font-family: var(--font-mono);
  font-size: 11px; font-weight: 600; padding: 2px 7px; border-radius: 999px; white-space: nowrap;
}
.pill-ok { background: var(--ok-bg); color: var(--ok); }
.pill-warn { background: var(--warn-bg); color: var(--warn); }
.pill-danger { background: var(--danger-bg); color: var(--danger); }
.pill-info { background: var(--info-bg); color: var(--info); }
.pill-violet { background: var(--violet-bg); color: var(--violet); }
.pill-a { background: var(--agent-a-bg); color: var(--agent-a); }
.pill-b { background: var(--agent-b-bg); color: var(--agent-b); }
.pill-muted { background: var(--surface-3); color: var(--muted); }

.header-card { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 16px 18px; margin-bottom: 16px; }
.question-title { font-size: 18px; font-weight: 700; margin: 0 0 10px; line-height: 1.4; }
.badge-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 14px; }
.kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(128px, 1fr)); gap: 10px; }
.kpi { background: var(--surface-2); border: 1px solid var(--border); border-radius: 8px; padding: 10px 12px; }
.kpi-label { font-size: 11px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
.kpi-value { font-size: 18px; font-weight: 700; font-family: var(--font-mono); margin-top: 2px; }
.kpi-sub { font-size: 11px; color: var(--muted); margin-top: 2px; }

.tabs { display: flex; flex-wrap: wrap; gap: 6px; border-bottom: 1px solid var(--border); margin-bottom: 16px; padding-bottom: 8px; }
.tab-btn { background: transparent; color: var(--muted); border: 1px solid transparent; border-radius: 7px; padding: 6px 12px; font-size: 13px; font-weight: 600; cursor: pointer; }
.tab-btn:hover { background: var(--surface-2); color: var(--text); }
.tab-btn.active { background: var(--surface-2); color: var(--text); border-color: var(--border); }

.scrubber { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 12px 16px; margin-bottom: 16px; }
.scrubber-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 10px; }
.btn { background: var(--surface-2); color: var(--text); border: 1px solid var(--border); border-radius: 7px; padding: 5px 10px; font-size: 12.5px; font-weight: 600; cursor: pointer; }
.btn:hover:not(:disabled) { background: var(--surface-3); }
.btn:disabled { opacity: 0.45; cursor: not-allowed; }
.btn-primary { background: var(--agent-a-bg); color: var(--agent-a); border-color: var(--agent-a); }
.scrubber-range { flex: 1; min-width: 140px; accent-color: var(--agent-a); }
.step-pills { display: flex; flex-wrap: wrap; gap: 6px; }
.step-pill { font-family: var(--font-mono); font-size: 11px; padding: 3px 8px; border-radius: 6px; border: 1px solid var(--border); background: var(--surface-2); color: var(--muted); cursor: pointer; }
.step-pill.active { background: var(--agent-a-bg); color: var(--agent-a); border-color: var(--agent-a); font-weight: 700; }
.step-pill.has-gate { border-color: var(--danger); color: var(--danger); }
.step-pill.is-settlement { border-color: var(--info); }
.step-detail { margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--border); }
.gate-alert { background: var(--danger-bg); border: 1px solid var(--danger); border-radius: 8px; padding: 10px 12px; margin-top: 8px; font-size: 12.5px; }
.op-list { display: flex; flex-direction: column; gap: 6px; margin-top: 8px; }
.op-row { background: var(--surface-2); border: 1px solid var(--border); border-radius: 7px; padding: 7px 10px; font-size: 12.5px; display: flex; gap: 8px; align-items: baseline; }

.filter-bar { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 12px; align-items: center; }
.claims-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(360px, 1fr)); gap: 12px; }
.claim-card { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 14px; display: flex; flex-direction: column; gap: 8px; }
.claim-card.changed-now { border-color: var(--agent-a); box-shadow: 0 0 0 1px var(--agent-a); }
.claim-card.status-conceded { opacity: 0.72; border-style: dashed; border-color: var(--danger); }
.claim-header { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; justify-content: space-between; }
.claim-id { font-family: var(--font-mono); font-weight: 700; font-size: 13px; }
.claim-stmt { font-size: 13.5px; margin: 0; }
.claim-card.status-conceded .claim-stmt { text-decoration: line-through; color: var(--muted); }
.kv-list { font-size: 12px; color: var(--muted); margin: 0; padding-left: 16px; }
.kv-list li { margin-bottom: 4px; }

.challenge-chip { background: var(--surface-2); border-left: 3px solid var(--warn); border-radius: 6px; padding: 7px 10px; font-size: 12px; }
.challenge-chip.st-conceded { border-left-color: var(--danger); }
.challenge-chip.st-revised { border-left-color: var(--info); }
.challenge-chip.st-rebutted { border-left-color: var(--violet); }

details.rev-box { font-size: 12px; color: var(--muted); background: var(--surface-2); border-radius: 6px; padding: 6px 10px; }
details.rev-box summary { cursor: pointer; font-weight: 600; color: var(--text); }
.diff-line { margin-top: 4px; line-height: 1.6; color: var(--text); }
.diff-del { background: var(--danger-bg); color: var(--danger); text-decoration: line-through; padding: 0 3px; border-radius: 3px; }
.diff-ins { background: var(--ok-bg); color: var(--ok); padding: 0 3px; border-radius: 3px; }

/* Argument Graph */
.graph-layout { display: grid; grid-template-columns: 1fr 340px; gap: 14px; align-items: start; }
@media (max-width: 1100px) { .graph-layout { grid-template-columns: 1fr; } }
.graph-canvas-wrap { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 12px; overflow: auto; }
.graph-toolbar { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; justify-content: space-between; margin-bottom: 10px; }
.graph-inspector { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 14px; position: sticky; top: 16px; }
.legend { display: flex; flex-wrap: wrap; gap: 10px; font-size: 11.5px; color: var(--muted); margin-bottom: 10px; }
.legend-dot { display: inline-block; width: 9px; height: 9px; border-radius: 50%; margin-right: 4px; }

/* Crux Cards */
.crux-card { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 16px; margin-bottom: 12px; }
.crux-sides { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin: 10px 0; }
@media (max-width: 800px) { .crux-sides { grid-template-columns: 1fr; } }
.crux-side { background: var(--surface-2); border-radius: 8px; padding: 10px 12px; font-size: 13px; border-top: 2px solid var(--border); }
.crux-side.side-a { border-top-color: var(--agent-a); }
.crux-side.side-b { border-top-color: var(--agent-b); }
.experiment-box { background: var(--info-bg); border: 1px solid var(--info); border-radius: 8px; padding: 10px 12px; font-size: 13px; }

/* Rendered & Raw Markdown */
.doc-toolbar { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 10px; align-items: center; }
.md-pre {
  background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius);
  padding: 16px 18px; font-family: var(--font-mono); font-size: 12.5px; line-height: 1.65;
  white-space: pre-wrap; word-break: break-word; overflow-x: auto;
}
.md-rendered {
  background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius);
  padding: 20px 24px; line-height: 1.65;
}
.md-rendered h1 { font-size: 20px; margin: 0 0 12px; border-bottom: 1px solid var(--border); padding-bottom: 8px; }
.md-rendered h2 { font-size: 16px; margin: 22px 0 10px; color: var(--agent-a); }
.md-rendered h3 { font-size: 14px; margin: 14px 0 6px; }
.md-rendered p { margin: 8px 0; }
.md-rendered blockquote { margin: 10px 0; padding: 8px 14px; border-left: 3px solid var(--agent-a); background: var(--surface-2); border-radius: 6px; color: var(--muted); }
.md-rendered code { font-family: var(--font-mono); font-size: 12px; background: var(--surface-3); padding: 1px 5px; border-radius: 4px; }
.md-rendered ul { padding-left: 20px; margin: 8px 0; }
.md-rendered li { margin-bottom: 4px; }
.md-table-wrap { overflow-x: auto; margin: 10px 0; }
.md-rendered table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
.md-rendered th, .md-rendered td { border: 1px solid var(--border); padding: 7px 10px; text-align: left; vertical-align: top; }
.md-rendered th { background: var(--surface-2); font-weight: 700; }

.empty-state { background: var(--surface); border: 1px dashed var(--border); border-radius: var(--radius); padding: 36px 24px; text-align: center; color: var(--muted); }
`;
