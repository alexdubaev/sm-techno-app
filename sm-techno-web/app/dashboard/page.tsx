import { AppShell } from '@/components/app-shell';
import { Dashboard } from '@/components/admin-dashboard/dashboard';
import { OfferFunnel } from '@/components/admin-dashboard/offer-funnel';
export default function DashboardPage() { return <AppShell><Dashboard /><OfferFunnel /></AppShell>; }
