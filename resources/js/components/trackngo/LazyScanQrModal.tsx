import { lazy, Suspense, useState } from 'react';
import type { ComponentProps } from 'react';
import type { ScanQrModal as ScanQrModalComponent } from '@/components/trackngo/ScanQrModal';

const ScanQrModal = lazy(() => import('@/components/trackngo/ScanQrModal').then((m) => ({ default: m.ScanQrModal })));

/**
 * The QR scanner (camera + QR decoder) is fetched the first time it is opened, not with every page that offers it;
 * once opened it stays mounted, exactly like the scanner itself.
 */
export function LazyScanQrModal(props: ComponentProps<typeof ScanQrModalComponent>) {
    const [opened, setOpened] = useState(props.isOpen);

    if (props.isOpen && !opened) {
        setOpened(true);
    }

    if (!opened) {
        return null;
    }

    return (
        <Suspense fallback={null}>
            <ScanQrModal {...props} />
        </Suspense>
    );
}
