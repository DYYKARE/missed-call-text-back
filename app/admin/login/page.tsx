import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { LoginForm } from '@/components/LoginForm';
import { SetupProblem } from '@/components/SetupProblem';
import { adminSession } from '@/src/next-auth';
import { startupProblem } from '@/src/next-setup';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: 'Admin sign in' };

export default async function LoginPage() {
  const problem = await startupProblem();
  if (problem) return <SetupProblem message={problem} />;
  const { required, signedIn } = await adminSession();
  if (!required || signedIn) redirect('/admin');
  return <LoginForm />;
}
