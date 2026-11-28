import type { Metadata } from 'next';
import { LatentSample } from '@/lab/latent/latent-sample';

export const metadata: Metadata = { title: 'Échantillon B — Espace latent' };

export default function LatentPage() {
  return <LatentSample />;
}
