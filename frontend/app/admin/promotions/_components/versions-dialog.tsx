'use client';

import { useQuery } from '@tanstack/react-query';
import { BlockError, LoadingRows } from '@/components/admin/ledger';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { api } from '@/lib/api';
import { fmtWhen } from '@/lib/format';
import { queryKeys } from '@/lib/query';
import type { Promotion } from '@storefront/contracts';
import { diffSnapshots } from './version-diff';

interface PromotionVersion {
  version: number;
  changedBy?: string | null;
  createdAt: string;
  snapshot: Record<string, unknown>;
}

export function VersionsDialog({ promotion, onClose }: { promotion: Promotion; onClose: () => void }) {
  const query = useQuery({
    queryKey: queryKeys.admin.promotionVersions(promotion._id),
    queryFn: () => api<PromotionVersion[]>(`/admin/promotions/${promotion._id}/versions`),
    select: v => [...v].sort((x, y) => y.version - x.version),
  });
  const versions = query.data;

  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent className="max-h-[85vh] max-w-3xl overflow-y-auto" data-surface="ledger">
        <DialogTitle className="text-xl font-semibold tracking-[-0.02em]">{promotion.name}</DialogTitle>
        <DialogDescription className="-mt-2 text-sm text-muted-foreground">
          Every save is a new version; orders keep the version they were priced with.
        </DialogDescription>
        {query.isError ? (
          <BlockError what="the version history" onRetry={() => void query.refetch()} />
        ) : !versions ? (
          <LoadingRows rows={3} />
        ) : (
          <ol className="divide-y divide-border" data-testid="promotion-versions">
            {versions.map((v, i) => {
              const changes = diffSnapshots(versions[i + 1]?.snapshot, v.snapshot);
              return (
                <li key={v.version} className="py-3">
                  <p className="text-sm">
                    <span className="font-semibold">Version {v.version}</span>{' '}
                    <span className="text-muted-foreground">
                      · {fmtWhen(v.createdAt)} · {v.changedBy ?? 'system'}
                    </span>
                  </p>
                  {i === versions.length - 1 ? (
                    <p className="mt-1 text-[13px] text-muted-foreground">Created.</p>
                  ) : changes.length === 0 ? (
                    <p className="mt-1 text-[13px] text-muted-foreground">Saved with no field changes.</p>
                  ) : (
                    <table className="mt-2 w-full text-[13px]">
                      <thead>
                        <tr className="text-left text-xs text-muted-foreground">
                          <th className="w-1/3 pb-1 font-normal">Field</th>
                          <th className="pb-1 font-normal">Before</th>
                          <th className="pb-1 font-normal">After</th>
                        </tr>
                      </thead>
                      <tbody>
                        {changes.map(c => (
                          <tr key={c.path} className="align-top">
                            <td className="break-all py-0.5 pr-3">{c.path}</td>
                            <td className="break-all py-0.5 pr-3 text-muted-foreground line-through">{c.before ?? '—'}</td>
                            <td className="break-all py-0.5 font-medium">{c.after ?? '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </li>
              );
            })}
          </ol>
        )}
      </DialogContent>
    </Dialog>
  );
}
