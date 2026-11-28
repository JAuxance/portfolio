import { redirect } from 'next/navigation';

// Until the art direction is chosen, the v2 app only serves the samples.
export default function Home() {
  redirect('/lab');
}
