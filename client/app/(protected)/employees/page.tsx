import { Suspense } from 'react';
import { EmployeesClient } from '@/components/employees/employees-client';

export default function EmployeesPage() {
  return (
    <Suspense>
      <EmployeesClient />
    </Suspense>
  );
}
