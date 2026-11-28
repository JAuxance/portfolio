import type { Metadata } from 'next';
import { EncreSample } from '@/lab/encre/encre-sample';

export const metadata: Metadata = { title: 'Échantillon A — Encre & Cinabre' };

export default function EncrePage() {
  return <EncreSample />;
}
