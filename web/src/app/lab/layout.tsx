import type { Metadata } from 'next';
import { CurtainProvider } from '@/lab/shared/curtain';

export const metadata: Metadata = {
  title: 'Lab — échantillons de direction artistique',
  robots: { index: false, follow: false },
};

export default function LabLayout({ children }: { children: React.ReactNode }) {
  return <CurtainProvider>{children}</CurtainProvider>;
}
