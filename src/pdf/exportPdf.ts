import { buildReportDocument, participantLabel } from '../reports/document';
import type { ReportStoredOutput } from '../reports/store';
import type { Report } from '../domain/model';
import { t } from '../i18n';
import { renderPdf, type HbApi, type PdfFonts } from './renderPdf';

/** Browser side: loads the precached fonts and HarfBuzz WASM (offline), renders, downloads. */

let fontsPromise: Promise<PdfFonts> | null = null;
function loadFonts(): Promise<PdfFonts> {
  const base = import.meta.env.BASE_URL;
  const get = async (f: string) => new Uint8Array(await (await fetch(`${base}fonts/${f}`)).arrayBuffer());
  fontsPromise ??= Promise.all([get('NotoSans-Regular.ttf'), get('NotoSans-Bold.ttf'), get('NotoSansDevanagari-Regular.ttf')])
    .then(([regular, bold, devanagari]) => ({ regular, bold, devanagari }));
  return fontsPromise;
}

export interface PdfExportOptions {
  format: 'short' | 'full';
  anonymize: boolean;
  stale: boolean;
}

export async function reportToPdf(report: Report, opts: PdfExportOptions, fonts: PdfFonts, hb: HbApi): Promise<Uint8Array> {
  const ctx = (report.structuredOutput as ReportStoredOutput).context;
  const blocks = buildReportDocument(report, { format: opts.format, target: 'pdf', anonymize: opts.anonymize, stale: opts.stale });
  const who = participantLabel(ctx, opts.anonymize);
  return renderPdf(blocks, fonts, hb, {
    title: `LEELA AI — ${t(`report.audience.${report.audience}`)} — ${who}`,
    footer: `LEELA AI · ${who} · ${t('report.version', { n: report.versionNumber })} · ${t('report.kind').split(' (')[0]}`,
    pageLabel: (n, total) => t('report.page', { n, total }),
  });
}

export async function downloadReportPdf(report: Report, opts: PdfExportOptions): Promise<void> {
  const [fonts, hb] = await Promise.all([loadFonts(), import('harfbuzzjs') as Promise<unknown> as Promise<HbApi>]);
  const bytes = await reportToPdf(report, opts, fonts, hb);
  const blob = new Blob([bytes as BlobPart], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `leela-report-${report.audience}-v${report.versionNumber}-${opts.format}.pdf`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
