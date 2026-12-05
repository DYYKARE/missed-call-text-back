import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { AdminDashboard } from '@/components/AdminDashboard';
import { SetupProblem } from '@/components/SetupProblem';
import { adminSession } from '@/src/next-auth';
import { startupProblem } from '@/src/next-setup';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: 'Admin' };

export default async function AdminPage() {
  const problem = await startupProblem();
  if (problem) return <SetupProblem message={problem} />;
  const { required, signedIn } = await adminSession();
  if (required && !signedIn) redirect('/admin/login');
  return <AdminDashboard signOutAvailable={required} />;
}
