import type { WrittenArtifacts } from '../compiler/index.js';
import type { AppliedOperationRecord, DeliberationEvent } from '../protocol/schema.js';

const USE_COLOR = process.stdout.isTTY && !process.env.NO_COLOR;
const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

const c = {
  reset: USE_COLOR ? '\x1b[0m' : '',
  bold: USE_COLOR ? '\x1b[1m' : '',
  dim: USE_COLOR ? '\x1b[2m' : '',
  cyan: USE_COLOR ? '\x1b[36m' : '',
  blue: USE_COLOR ? '\x1b[34m' : '',
  magenta: USE_COLOR ? '\x1b[35m' : '',
  yellow: USE_COLOR ? '\x1b[33m' : '',
  red: USE_COLOR ? '\x1b[31m' : '',
  green: USE_COLOR ? '\x1b[32m' : '',
};

function truncate(text: string, maxLen = 110): string {
  const singleLine = text.replace(/\s+/g, ' ').trim();
  return singleLine.length <= maxLen ? singleLine : `${singleLine.slice(0, maxLen - 1)}…`;
}

function formatOperation(prefix: string, op: AppliedOperationRecord): string {
  const agentColor = op.agent === 'A' ? c.blue : c.magenta;
  const tag = `${c.dim}${prefix}${c.reset}${agentColor}[Agent ${op.agent}]${c.reset}`;

  switch (op.op) {
    case 'ASSERT': {
      const unv = op.verified ? '' : ` ${c.yellow}[UNVERIFIED]${c.reset}`;
      return `${tag} ${c.green}ASSERT${c.reset} ${c.bold}${op.claimId}${c.reset} (conf=${op.confidence.toFixed(2)})${unv}: ${truncate(op.statement)}`;
    }
    case 'CHALLENGE':
      return `${tag} ${c.yellow}CHALLENGE${c.reset} ${c.bold}${op.challengeId}${c.reset} -> ${op.targetClaimId} (${op.flawType}): ${truncate(op.argument)}`;
    case 'CONCEDE':
      return `${tag} ${c.red}CONCEDE${c.reset} ${c.bold}${op.targetClaimId}${c.reset} (falsified by ${op.falsifierChallengeId}): ${truncate(op.whatChanged)}`;
    case 'REVISE':
      return `${tag} ${c.cyan}REVISE${c.reset} ${c.bold}${op.targetClaimId}${c.reset} (via ${op.triggerChallengeId}): ${truncate(op.revisedStatement)}`;
    case 'DEFEND':
      return `${tag} ${c.blue}DEFEND${c.reset} ${c.bold}${op.targetClaimId}${c.reset} (vs ${op.targetChallengeId}): ${truncate(op.argument)}`;
  }
}

export function createTerminalReporter(stream: NodeJS.WritableStream = process.stdout) {
  const isTty = Boolean((stream as NodeJS.WriteStream).isTTY);
  let spinnerTimer: ReturnType<typeof setInterval> | undefined;
  let spinnerFrame = 0;
  let spinnerLabel = '';
  let spinnerStartedAt = 0;
  let spinnerActive = false;

  const stopSpinner = (): void => {
    if (spinnerTimer) {
      clearInterval(spinnerTimer);
      spinnerTimer = undefined;
    }
    if (spinnerActive && isTty) {
      stream.write('\r\x1b[2K');
    }
    spinnerActive = false;
  };

  const startSpinner = (label: string): void => {
    stopSpinner();
    spinnerLabel = label;
    spinnerStartedAt = Date.now();
    spinnerFrame = 0;
    spinnerActive = true;

    if (isTty) {
      const render = () => {
        const elapsed = ((Date.now() - spinnerStartedAt) / 1000).toFixed(1);
        const frame = SPINNER_FRAMES[spinnerFrame++ % SPINNER_FRAMES.length]!;
        stream.write(`\r\x1b[2K${c.dim}${frame} ${spinnerLabel} (${elapsed}s)…${c.reset}`);
      };
      render();
      spinnerTimer = setInterval(render, 200);
      spinnerTimer.unref?.();
    } else {
      // Non-TTY heartbeat every 15s so CI/log viewers see liveness without log spam.
      spinnerTimer = setInterval(() => {
        const elapsed = Math.round((Date.now() - spinnerStartedAt) / 1000);
        stream.write(`${c.dim}[WAIT] ${spinnerLabel} (${elapsed}s elapsed)…${c.reset}\n`);
      }, 15_000);
      spinnerTimer.unref?.();
    }
  };

  const log = (line: string) => {
    stopSpinner();
    stream.write(`${line}\n`);
  };

  const onEvent = (event: DeliberationEvent): void => {
    switch (event.type) {
      case 'phase_start':
        log('');
        log(`${c.bold}${c.cyan}[PHASE ${event.phase}]${c.reset} ${c.bold}${event.label}${c.reset}`);
        if (event.phase === 0) {
          startSpinner('Drafting Agent A & Agent B in parallel');
        }
        break;

      case 'blind_draft_done': {
        const agentColor = event.agent === 'A' ? c.blue : c.magenta;
        log(
          `${agentColor}[DRAFT][Agent ${event.agent}]${c.reset} ${truncate(event.positionSummary, 120)} ${c.dim}(${event.usage.totalTokens} tok, ${(event.latencyMs / 1000).toFixed(1)}s)${c.reset}`,
        );
        for (const op of event.operations) {
          log(`  ${formatOperation('[DRAFT]', op)}`);
        }
        break;
      }

      case 'round_start':
        log('');
        log(
          event.isSettlement
            ? `${c.bold}${c.cyan}--- Closing Settlement Round (R${event.round} — CONCEDE/REVISE/DEFEND only) ---${c.reset}`
            : `${c.bold}--- Round ${event.round}/${event.maxRounds} ---${c.reset}`,
        );
        break;

      case 'turn_start': {
        const tag = event.isSettlement ? `Settlement R${event.round}` : `R${event.round}/${event.maxRounds}`;
        startSpinner(`[${tag}][Agent ${event.agent}] deliberating`);
        break;
      }

      case 'gate_rejected': {
        const reasons = event.evaluation.violations
          .map((v) => `[${v.code}] ${truncate(v.message, 100)}`)
          .join(' | ');
        log(
          `${c.red}${c.bold}[GATE] BLOCKED${c.reset} (R${event.round}, Agent ${event.agent}, attempt ${event.attempt}/${event.maxAttempts}, blockedConcessions=${event.evaluation.blockedConcessions}): ${reasons}`,
        );
        if (event.attempt < event.maxAttempts) {
          startSpinner(`[R${event.round}][Agent ${event.agent}] retrying after gate rejection`);
        }
        break;
      }

      case 'gate_exhausted':
        log(
          `${c.yellow}[GATE] EXHAUSTED${c.reset} (R${event.round}, Agent ${event.agent}): committed ${event.keptOperations} valid op(s), dropped ${event.droppedOperations} invalid op(s).`,
        );
        break;

      case 'turn_committed': {
        const prefix = `[R${event.round}]`;
        if (event.operations.length === 0) {
          const agentColor = event.agent === 'A' ? c.blue : c.magenta;
          log(
            `${c.dim}${prefix}${c.reset}${agentColor}[Agent ${event.agent}]${c.reset} ${c.dim}(no new operations — ${truncate(event.stanceSummary, 90)})${c.reset}`,
          );
        } else {
          for (const op of event.operations) {
            log(formatOperation(prefix, op));
          }
        }
        break;
      }

      case 'convergence_triggered':
        log('');
        log(
          `${c.green}${c.bold}[BREAKER]${c.reset} Round ${event.round} -> ${c.bold}${event.reason}${c.reset}: ${event.summary}`,
        );
        break;

      case 'complete':
        stopSpinner();
        break;
    }
  };

  const printSummary = (artifacts: WrittenArtifacts): void => {
    stopSpinner();
    const t = artifacts.compiled.telemetry;
    const verdictColor =
      artifacts.compiled.verdictStatus === 'CONVERGED' ? c.green : c.yellow;
    log('');
    log(`${c.bold}================ decrux Summary ================${c.reset}`);
    log(`Verdict            : ${verdictColor}${c.bold}${artifacts.compiled.verdictStatus}${c.reset}`);
    log(`Rounds Executed    : ${t.roundsExecuted}/${t.maxRounds}`);
    log(
      `Claims             : ${t.totalClaims} total (${t.activeClaims} active, ${t.revisedClaims} revised, ${t.concededClaims} killed, ${t.unverifiedClaims} unverified)`,
    );
    log(
      `Challenges         : ${t.totalChallenges} total (${t.concededChallenges} conceded, ${t.revisedChallenges} revised, ${t.rebuttedChallenges} rebutted, ${t.openChallenges} open)`,
    );
    log(
      `Blocked Concessions: ${c.bold}${t.blockedConcessions}${c.reset} (total gate rejections: ${t.gateRejections})`,
    );
    log(
      `Tokens / Time      : ${t.tokenUsage.total.totalTokens.toLocaleString('en-US')} tokens in ${(t.durationMs / 1000).toFixed(2)}s`,
    );
    log(`Decision Artifact  : ${c.cyan}${artifacts.decisionPath}${c.reset}`);
    log(`Audit Trace        : ${c.cyan}${artifacts.tracePath}${c.reset}`);
    log(`${c.bold}================================================${c.reset}`);
  };

  return { onEvent, printSummary, dispose: stopSpinner };
}
