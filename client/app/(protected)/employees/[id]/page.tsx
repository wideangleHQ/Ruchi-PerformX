'use client';

import { Suspense } from 'react';
import { useParams, useSearchParams } from 'next/navigation';
import { ProfileView } from '@/components/employees/profile-view';

function Profile() {
  const { id } = useParams<{ id: string }>();
  const from = useSearchParams().get('from');
  const own = id === 'me';
  return (
    <ProfileView
      id={id}
      backHref={own ? '/profile' : `/employees${from ? `?${from}` : ''}`}
      backLabel={own ? 'Back to profile' : 'Back to Employees'}
    />
  );
}

export default function EmployeeProfilePage() {
  return (
    <Suspense>
      <Profile />
    </Suspense>
  );
}
