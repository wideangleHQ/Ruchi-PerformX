import { Suspense } from 'react';
import { KpiClient } from '@/components/kpi/kpi-client';

export default function KpisPage() {
  return (
    <Suspense>
      <KpiClient />
    </Suspense>
  );
}
