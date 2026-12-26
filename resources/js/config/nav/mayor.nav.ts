import {
    LayoutDashboard,
    FileCheck,
    Route,
    Activity,
    BarChart3,
    Archive,
} from 'lucide-react';
import type { NavItem } from '@/types';

export const mayorNav: NavItem[] = [
    { title: 'Dashboard', href: '/mayor', icon: LayoutDashboard },
    { title: 'My Documents', href: '/mayor/documents', icon: FileCheck },
    { title: 'Routing Slips', href: '/mayor/routing-slips', icon: Route },
    { title: 'Audit Trail', href: '/mayor/audit-trail', icon: Activity },
    { title: 'Reports', href: '/mayor/reports', icon: BarChart3 },
    { title: 'Archived', href: '/mayor/archived', icon: Archive },
];

