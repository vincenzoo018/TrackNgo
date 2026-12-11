import { ChevronDown, Download, FileSpreadsheet, FileText } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { buttonStyles } from '@/components/trackngo/cart/CartUi';
import { ExportPasswordModal } from '@/components/trackngo/ExportPasswordModal';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import type { ReportExportInput } from '@/lib/report-export';
import { cn } from '@/lib/utils';

type Format = 'pdf' | 'csv';

/**
 * Download the Dashboard / Reports figures as a report: a formal PDF (letterhead, findings, numbered tables, the
 * document list, sign-off lines) or a spreadsheet with the same sections. The document PIN is asked first, like
 * every other export.
 */
export function ReportDownload({ input, className }: { input: () => ReportExportInput; className?: string }) {
    const [format, setFormat] = useState<Format | null>(null);
    const [busy, setBusy] = useState(false);

    const generate = async (chosen: Format) => {
        setBusy(true);

        try {
            // Loaded only when a report is downloaded
            const exporter = await import('@/lib/report-export');

            if (chosen === 'pdf') {
                await exporter.downloadReportPdf(input());
            } else {
                exporter.downloadReportCsv(input());
            }

            toast.success(chosen === 'pdf' ? 'Report downloaded as PDF.' : 'Report downloaded as a spreadsheet (CSV).');
        } catch (error) {
            console.error('Report download failed', error);
            toast.error('The report could not be created. Please try again.');
        } finally {
            setBusy(false);
        }
    };

    return (
        <>
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <button type="button" disabled={busy} className={cn(buttonStyles.primary, 'h-9 py-0', className)}>
                        {busy ? <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white" /> : <Download className="h-4 w-4" />}
                        {busy ? 'Preparing…' : 'Download Report'}
                        <ChevronDown className="h-3.5 w-3.5 opacity-80" />
                    </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56">
                    <DropdownMenuItem onSelect={() => setFormat('pdf')} className="cursor-pointer">
                        <FileText className="h-4 w-4" />
                        PDF report
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => setFormat('csv')} className="cursor-pointer">
                        <FileSpreadsheet className="h-4 w-4" />
                        Spreadsheet (CSV)
                    </DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>

            {format && (
                <ExportPasswordModal
                    isOpen
                    documentId={0}
                    onClose={() => setFormat(null)}
                    onSuccess={() => {
                        const chosen = format;
                        setFormat(null);
                        void generate(chosen);
                    }}
                />
            )}
        </>
    );
}
