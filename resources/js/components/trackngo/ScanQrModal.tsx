import { Link } from '@inertiajs/react';
import {
    AlertCircle,
    Camera,
    CheckCircle2,
    ExternalLink,
    Loader2,
    Package,
    QrCode,
    RefreshCw,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BaseModal } from '@/components/trackngo/BaseModal';
import { csrfHeaders } from '@/lib/csrf';
import { canUseLiveCamera, decodeQr, decodeQrFromFile } from '@/lib/qr-scan';

/** What the server says about a scanned routing slip (PaperRoutingService::lookup) */
export type ScannedDocument = {
    document_id: number;
    tracking_number: string | null;
    reference_number: string | null;
    title: string;
    type: string | null;
    status: string;
    is_physical: boolean;
    is_closed: boolean;
    paper_contents: string | null;
    holder: string | null;
    holder_office: string | null;
    in_hand: boolean;
    received_by: string | null;
    received_at: string | null;
    can_receive: boolean;
    receive_note: string | null;
    message: string | null;
    url: string;
};

type Phase =
    | 'starting'
    | 'camera'
    | 'idle'
    | 'looking'
    | 'result'
    | 'receiving'
    | 'received'
    | 'error';

type ScanQrModalProps = {
    isOpen: boolean;
    onClose: () => void;
    /** After "Document Received" (e.g. reload the page's lists) */
    onReceived?: (doc: ScannedDocument) => void;
};

const jsonHeaders = {
    Accept: 'application/json',
    'X-Requested-With': 'XMLHttpRequest',
};

async function readError(
    response: Response,
    fallback: string,
): Promise<string> {
    try {
        const body = await response.json();
        const first = body?.errors
            ? Object.values(body.errors).flat()[0]
            : null;

        return String(first || body?.message || fallback);
    } catch {
        return fallback;
    }
}

/**
 * Routing Slips → Scan QR: reads the QR on a paper-only document's routing slip (live camera on HTTPS, or a photo of
 * the QR anywhere) and offers "Document Received" to whoever may take the paper in.
 */
export function ScanQrModal({ isOpen, onClose, onReceived }: ScanQrModalProps) {
    const videoRef = useRef<HTMLVideoElement>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const streamRef = useRef<MediaStream | null>(null);
    const loopRef = useRef<number | null>(null);
    const photoInputRef = useRef<HTMLInputElement>(null);
    // Where a live camera is possible the dialog opens on "Starting camera…" rather than the photo fallback
    const initialPhase = (): Phase =>
        canUseLiveCamera() ? 'starting' : 'idle';
    const [phase, setPhase] = useState<Phase>(initialPhase);
    const [error, setError] = useState<string | null>(null);
    const [cameraNote, setCameraNote] = useState<string | null>(null);
    const [scanned, setScanned] = useState<ScannedDocument | null>(null);

    const stopCamera = useCallback(() => {
        if (loopRef.current !== null) {
            window.clearTimeout(loopRef.current);
            loopRef.current = null;
        }

        streamRef.current?.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
    }, []);

    const lookup = useCallback(
        async (code: string) => {
            stopCamera();
            setPhase('looking');
            setError(null);

            try {
                const response = await fetch(
                    `/api/paper/lookup?code=${encodeURIComponent(code)}`,
                    { headers: jsonHeaders, credentials: 'same-origin' },
                );

                if (!response.ok) {
                    throw new Error(
                        await readError(
                            response,
                            'This QR code could not be read as a TrackNgo routing slip.',
                        ),
                    );
                }

                const body = await response.json();
                setScanned(body.document as ScannedDocument);
                setPhase('result');
            } catch (e: any) {
                setError(
                    e?.message || 'Could not reach the server. Try again.',
                );
                setPhase('error');
            }
        },
        [stopCamera],
    );

    const startCamera = useCallback(async () => {
        setError(null);
        setScanned(null);

        if (!canUseLiveCamera()) {
            setCameraNote(
                window.isSecureContext
                    ? 'No camera found on this device.'
                    : 'Live camera needs a secure (https) connection.',
            );
            setPhase('idle');

            return;
        }

        try {
            const stream = await navigator.mediaDevices.getUserMedia({
                video: { facingMode: { ideal: 'environment' } },
                audio: false,
            });
            streamRef.current = stream;
            setCameraNote(null);
            setPhase('camera');
            const video = videoRef.current;

            if (!video) {
                return;
            }

            video.srcObject = stream;
            await video.play().catch(() => undefined);

            // A few frames a second is enough to catch a QR held still
            const tick = () => {
                if (!streamRef.current) {
                    return;
                }

                if (video.readyState >= 2) {
                    canvasRef.current ??= document.createElement('canvas');
                    const code = decodeQr(
                        video,
                        video.videoWidth,
                        video.videoHeight,
                        canvasRef.current,
                    );

                    if (code) {
                        void lookup(code);

                        return;
                    }
                }

                loopRef.current = window.setTimeout(tick, 250);
            };
            tick();
        } catch (e: any) {
            stopCamera();
            setCameraNote(
                e?.name === 'NotAllowedError'
                    ? 'Camera access was blocked. Allow it in the browser, or take a photo of the QR.'
                    : 'The camera could not be started.',
            );
            setPhase('idle');
        }
    }, [lookup, stopCamera]);

    // Start the camera once the dialog (and its <video>) is on screen
    useEffect(() => {
        if (!isOpen) {
            return stopCamera;
        }

        const timer = window.setTimeout(() => void startCamera(), 0);

        return () => {
            window.clearTimeout(timer);
            stopCamera();
        };
    }, [isOpen, startCamera, stopCamera]);

    const onPhoto = async (files: FileList | null) => {
        const file = files?.[0];

        if (photoInputRef.current) {
            photoInputRef.current.value = '';
        }

        if (!file) {
            return;
        }

        stopCamera();
        setPhase('looking');
        setError(null);

        try {
            const code = await decodeQrFromFile(file);

            if (!code) {
                setError(
                    'No QR code was found in the photo. Hold the slip flat, fill the frame with the QR and try again.',
                );
                setPhase('error');

                return;
            }

            await lookup(code);
        } catch (e: any) {
            setError(e?.message || 'The photo could not be read.');
            setPhase('error');
        }
    };

    const receive = async () => {
        if (!scanned) {
            return;
        }

        setPhase('receiving');
        setError(null);

        try {
            const response = await fetch(
                `/documents/${scanned.document_id}/paper-receive`,
                {
                    method: 'POST',
                    headers: {
                        ...jsonHeaders,
                        'Content-Type': 'application/json',
                        ...csrfHeaders(),
                    },
                    credentials: 'same-origin',
                    body: '{}',
                },
            );

            if (!response.ok) {
                throw new Error(
                    await readError(
                        response,
                        'The document could not be received.',
                    ),
                );
            }

            const body = await response.json();
            const doc = body.document as ScannedDocument;
            setScanned(doc);
            setPhase('received');
            ['tng:fsm-refresh', 'tng:document-received'].forEach((name) =>
                window.dispatchEvent(new CustomEvent(name)),
            );
            onReceived?.(doc);
        } catch (e: any) {
            setError(e?.message || 'The document could not be received.');
            setPhase('result');
        }
    };

    const close = () => {
        stopCamera();
        setPhase(initialPhase());
        setScanned(null);
        setError(null);
        onClose();
    };

    const photoButton = (
        <>
            <input
                ref={photoInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                onChange={(e) => void onPhoto(e.target.files)}
            />
            <button
                type="button"
                onClick={() => photoInputRef.current?.click()}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
                <Camera className="h-4 w-4" />
                Take Photo of QR
            </button>
        </>
    );

    const scanAgain = (
        <button
            type="button"
            onClick={() => void startCamera()}
            className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
            <RefreshCw className="h-4 w-4" />
            Scan Another
        </button>
    );

    return (
        <BaseModal
            isOpen={isOpen}
            onClose={close}
            title="Scan Routing Slip QR"
            icon={<QrCode className="h-5 w-5" />}
            maxWidth="max-w-md"
        >
            <div className="space-y-4">
                {/* Live camera */}
                <div className={phase === 'camera' ? 'block' : 'hidden'}>
                    <div className="relative overflow-hidden rounded-xl bg-black">
                        <video
                            ref={videoRef}
                            playsInline
                            muted
                            className="aspect-square w-full object-cover"
                        />
                        <div className="pointer-events-none absolute inset-[18%] rounded-xl border-2 border-white/80 shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]" />
                    </div>
                    <p className="mt-2 text-center text-[13px] text-slate-500">
                        Point the camera at the QR on the routing slip.
                    </p>
                </div>

                {phase === 'idle' && (
                    <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center">
                        <QrCode className="mx-auto h-10 w-10 text-slate-400" />
                        {cameraNote && (
                            <p className="mt-2 text-[13px] text-slate-600">
                                {cameraNote}
                            </p>
                        )}
                    </div>
                )}

                {(phase === 'starting' ||
                    phase === 'looking' ||
                    phase === 'receiving') && (
                    <div className="flex items-center justify-center gap-2 py-10 text-sm text-slate-600">
                        <Loader2 className="h-5 w-5 animate-spin text-[#0066cc]" />
                        {phase === 'starting'
                            ? 'Starting camera…'
                            : phase === 'looking'
                              ? 'Reading the routing slip…'
                              : 'Receiving…'}
                    </div>
                )}

                {phase === 'error' && error && (
                    <p
                        role="alert"
                        className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-[13px] text-red-700"
                    >
                        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                        <span>{error}</span>
                    </p>
                )}

                {scanned && (phase === 'result' || phase === 'received') && (
                    <div className="space-y-3">
                        {phase === 'received' && (
                            <p
                                role="status"
                                className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-[14px] font-semibold text-emerald-800"
                            >
                                <CheckCircle2 className="h-5 w-5 shrink-0" />
                                Document received
                            </p>
                        )}
                        <div className="rounded-xl border border-slate-200 bg-white p-4">
                            <p className="text-[12px] font-semibold tracking-wide text-[#0066cc] uppercase">
                                {scanned.tracking_number ||
                                    scanned.reference_number}
                            </p>
                            <p className="mt-1 text-[15px] font-semibold text-slate-900">
                                {scanned.title}
                            </p>
                            <dl className="mt-3 grid grid-cols-1 gap-2 text-[13px]">
                                {scanned.type && (
                                    <Row label="Type" value={scanned.type} />
                                )}
                                {scanned.paper_contents && (
                                    <Row
                                        label="Paper contents"
                                        value={scanned.paper_contents}
                                        icon
                                    />
                                )}
                                {!scanned.is_closed && (
                                    <Row
                                        label="With"
                                        value={
                                            [
                                                scanned.holder,
                                                scanned.holder_office,
                                            ]
                                                .filter(Boolean)
                                                .join(' · ') || '—'
                                        }
                                    />
                                )}
                                {scanned.is_physical && !scanned.is_closed && (
                                    <Row
                                        label="Paper"
                                        value={
                                            scanned.in_hand
                                                ? `Received${scanned.received_by ? ` by ${scanned.received_by}` : ''}`
                                                : 'On the way · not scanned in yet'
                                        }
                                    />
                                )}
                            </dl>
                        </div>

                        {phase === 'result' &&
                            scanned.can_receive &&
                            scanned.receive_note && (
                                <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-[13px] text-amber-900">
                                    {scanned.receive_note}
                                </p>
                            )}
                        {phase === 'result' &&
                            !scanned.can_receive &&
                            scanned.message && (
                                <p className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-[13px] text-slate-700">
                                    {scanned.message}
                                </p>
                            )}
                        {error && (
                            <p
                                role="alert"
                                className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-[13px] text-red-700"
                            >
                                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                                <span>{error}</span>
                            </p>
                        )}

                        {phase === 'result' && scanned.can_receive && (
                            <button
                                type="button"
                                onClick={() => void receive()}
                                className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#0066cc] px-4 py-3 text-[15px] font-semibold text-white shadow-sm hover:bg-[#005bb5]"
                            >
                                <CheckCircle2 className="h-5 w-5" />
                                Document Received
                            </button>
                        )}
                        <div className="grid grid-cols-2 gap-2">
                            <Link
                                href={scanned.url}
                                className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                            >
                                <ExternalLink className="h-4 w-4" />
                                Open Document
                            </Link>
                            {scanAgain}
                        </div>
                    </div>
                )}

                {(phase === 'starting' ||
                    phase === 'idle' ||
                    phase === 'camera' ||
                    phase === 'error') && (
                    <div className="space-y-2">
                        {photoButton}
                        {(phase === 'idle' || phase === 'error') &&
                            canUseLiveCamera() && (
                                <button
                                    type="button"
                                    onClick={() => void startCamera()}
                                    className="inline-flex w-full items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-medium text-[#0066cc] hover:bg-blue-50"
                                >
                                    <RefreshCw className="h-4 w-4" />
                                    Use Live Camera
                                </button>
                            )}
                    </div>
                )}
            </div>
        </BaseModal>
    );
}

function Row({
    label,
    value,
    icon = false,
}: {
    label: string;
    value: string;
    icon?: boolean;
}) {
    return (
        <div className="flex gap-3">
            <dt className="w-28 shrink-0 text-slate-500">{label}</dt>
            <dd className="flex min-w-0 items-start gap-1.5 font-medium text-slate-800">
                {icon && (
                    <Package className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
                )}
                <span className="break-words">{value}</span>
            </dd>
        </div>
    );
}
