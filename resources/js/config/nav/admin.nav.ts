import {
    LayoutDashboard,
    FileText,
    Route,
    QrCode,
    Activity,
    Archive,
    Mail,
    MessageSquare,
    BarChart3,
    Users,
    Building2,
    FileCode2,
    Settings2,
    ShieldCheck,
} from 'lucide-react';
import type { NavItem } from '@/types';

export const adminNav: NavItem[] = [
    { title: 'Dashboard', href: '/admin', icon: LayoutDashboard },
    // Overdue documents: the Overdue tab of All Documents (the separate Overdue Documents page was redundant)
    { title: 'All Documents', href: '/admin/documents', icon: FileText },
    { title: 'Routing Slips', href: '/admin/routing-slips', icon: Route },
    { title: 'QR Codes', href: '/admin/qr', icon: QrCode },
    { title: 'Audit Trail', href: '/admin/audit-trail', icon: Activity },
    { title: 'Archived', href: '/admin/archived', icon: Archive },
    { title: 'SMS Dashboard', href: '/admin/notifications/sms', icon: MessageSquare },
    { title: 'Email Dashboard', href: '/admin/notifications/email', icon: Mail },
    // One Reports page ("Compliance Reports" opened the very same page and was removed from the menu)
    { title: 'Reports', href: '/admin/reports', icon: BarChart3 },
    { title: 'User Accounts', href: '/admin/users', icon: Users },
    // Custom roles (Secretary, Executive Assistant, ...) and the menu modules each may open
    { title: 'Roles', href: '/admin/roles', icon: ShieldCheck },
    // Offices: created and managed by the Admin only (HR assigns employees to them)
    { title: 'Departments', href: '/admin/departments', icon: Building2 },
    { title: 'Document Templates', href: '/admin/templates', icon: FileCode2 },
    // Document types (Citizen's Charter days) and the Holiday Calendar
    { title: 'System Configuration', href: '/admin/system', icon: Settings2 },
];
