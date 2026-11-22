'use client';

import { useParams } from 'next/navigation';
import { AssetLifecycleDetail } from '@/components/assets/lifecycle-detail';

export default function AssetDetailPage() {
  const { id } = useParams<{ id: string }>();
  return <AssetLifecycleDetail assetId={id} />;
}
