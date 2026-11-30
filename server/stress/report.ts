/** JSON and Markdown stress reports (FEAT-007 R6). */
import fs from 'node:fs';
import path from 'node:path';
import { runLabel, type StressVerdict } from './runner.js';

export interface StressReport {
  generatedAt: string;
  durationSec: number;
  recoverySec: number;
  total: number;
  failed: number;
  runs: StressVerdict[];
}

export function buildReport(
  verdicts: StressVerdict[],
  meta: { durationSec: number; recoverySec: number; now?: Date }
): StressReport {
  return {
    generatedAt: (meta.now ?? new Date()).toISOString(),
    durationSec: meta.durationSec,
    recoverySec: meta.recoverySec,
    total: verdicts.length,
    failed: verdicts.filter((v) => !v.ok).length,
    runs: verdicts,
  };
}

/** R7 cell: district, its recovery time after 1× and its lowest discharge share. */
function districtCell(d: StressVerdict['slowestDistrict']): string {
  if (!d) return '—';
  const recovery = !d.recoveryMeasured ? 'recovery not reached' : d.recoverySec === null ? 'not recovered' : `${d.recoverySec} s`;
  return `${d.id}: ${recovery}, min ${d.minSharePct} %`;
}

export function reportMarkdown(report: StressReport): string {
  const lines = [
    '# Stress report',
    '',
    `Generated ${report.generatedAt} · ${report.total} runs · ${report.failed} failed · ` +
      `${report.durationSec / 3600} h stress + ${report.recoverySec / 60} min recovery at 1×`,
    '',
    '| Run | Verdict | Failure | Worst queue (veh) | Worst red wait (s) | Throughput (veh/h) | Worst entry queue (veh) | Worst phase queue (veh) | Slowest-recovering district |',
    '|---|---|---|---|---|---|---|---|---|',
  ];
  const queue = (q: { id: string; veh: number } | null | undefined) => (q ? `${q.veh} (${q.id})` : '—');
  for (const v of report.runs) {
    const more = Math.max(0, (v.failures?.length ?? 0) - 1);
    const failure = v.failure
      ? `${v.failure.kind} at ${v.failure.at} s${v.failure.id ? ` (${v.failure.id})` : ''}${more > 0 ? ` +${more} more` : ''}`
      : '—';
    lines.push(
      `| ${runLabel(v.run)} | ${v.ok ? 'PASS' : 'FAIL'} | ${failure} | ${v.worstQueue} | ${v.worstRedWaitSec} | ${v.throughputVehH} | ` +
        `${queue(v.worstEntryQueue)} | ${queue(v.worstPhaseQueue)} | ${districtCell(v.slowestDistrict)} |`
    );
  }
  const failures = report.runs.filter((v) => v.failure);
  if (failures.length > 0) {
    lines.push('', '## Failures', '');
    for (const v of failures) {
      const f = v.failure;
      const where = f && f.kind !== 'error' ? `${f.kind} at ${f.at} s${f.id ? ` (${f.id})` : ''}: ` : '';
      lines.push(`- **${runLabel(v.run)}**: ${where}${(f?.detail ?? '').split('\n')[0]}`);
      for (const f of (v.failures ?? []).slice(1)) lines.push(`  - also ${f.kind} at ${f.at} s${f.id ? ` (${f.id})` : ''}: ${f.detail}`);
    }
  }
  const warnings = [...new Set(report.runs.flatMap((v) => v.warnings ?? []))];
  if (warnings.length > 0) {
    lines.push('', '## Warnings', '');
    for (const w of warnings) lines.push(`- ${w}`);
  }
  return `${lines.join('\n')}\n`;
}

/** Writes `stress-report.json` and `stress-report.md` into `dir`; returns their paths. */
export function writeReports(report: StressReport, dir: string): { json: string; md: string } {
  fs.mkdirSync(dir, { recursive: true });
  const json = path.join(dir, 'stress-report.json');
  const md = path.join(dir, 'stress-report.md');
  fs.writeFileSync(json, `${JSON.stringify(report, null, 2)}\n`);
  fs.writeFileSync(md, reportMarkdown(report));
  return { json, md };
}
