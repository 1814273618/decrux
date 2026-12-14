import { PACKAGE_VERSION } from '../version.js';
import { VIEWER_APP_SCRIPT } from './assets/app.js';
import { VIEWER_STYLES } from './assets/styles.js';

/**
 * Self-contained offline SPA for the decrux Local Web Viewer.
 * Zero external CDN dependencies; renders replay timeline, Claim Ledger with
 * token-level Revision Diffs, interactive zoomable/exportable SVG Argument Graph,
 * Crux Matrix, safe rendered Markdown Decision Record, and Live SSE updates.
 */
export function renderViewerHtml(): string {
  return `<!DOCTYPE html>
<html lang="en" data-theme="dark">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>decrux — Deliberation Trace Viewer</title>
  <style>${VIEWER_STYLES}</style>
</head>
<body>
  <div class="app">
    <aside class="sidebar">
      <div class="brand">
        <div class="brand-title">
          <span>decrux</span>
          <span class="brand-tag">v${PACKAGE_VERSION}</span>
          <span class="live-badge" id="liveIndicator" style="display:none;"><span class="live-dot"></span>LIVE</span>
        </div>
        <div class="sidebar-actions">
          <button class="icon-btn" id="refreshBtn" title="Reload runs">↻</button>
          <button class="icon-btn" id="themeBtn" title="Toggle theme">◐</button>
        </div>
      </div>
      <div class="run-list" id="runList">
        <div class="empty-state">Loading runs…</div>
      </div>
    </aside>

    <main class="main" id="mainArea">
      <div class="empty-state">Select a deliberation run from the sidebar.</div>
    </main>
  </div>

  <script>${VIEWER_APP_SCRIPT}</script>
</body>
</html>
`;
}
