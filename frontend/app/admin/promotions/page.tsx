'use client';

/*
 * Promotions.
 * Data: every promotion (name, status, how it applies, priority, stack group, exclusivity, the
 * condition tree, the discount strategy, its window, times used against its limit) and each one's
 * immutable version history. Opened by the catalogue manager a few times a week. Jobs: create or edit
 * an offer (most frequent), check it in the simulator, pause or archive it.
 *
 * Question: which offers are live, and are they being used?
 * Finding: how many offers are live and which has been used most.
 * Face: uses against the limit as a short track in the data hue, the one figure that says an offer works.
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, FlaskConical, History, Pause, Pencil, Play, Plus } from 'lucide-react';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { BlockError, Dash, Empty, LoadingRows, PageHeader, Pill, Tabs } from '@/components/admin/ledger';
import { ACTION_LABELS } from '@/components/promotion-rule-builder';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { api, errorMessage } from '@/lib/api';
import { fmtCount, fmtDay, plural } from '@/lib/format';
import { queryKeys } from '@/lib/query';
import { PROMOTION_STATUSES, type Promotion, type PromotionStatus } from '@storefront/contracts';
import { IconButton } from './_components/icon-button';
import { ACTIVATION_LABEL, STATUS } from './_components/labels';
import { PromotionEditor } from './_components/promotion-editor';
import { VersionsDialog } from './_components/versions-dialog';

const listPromotions = (status: PromotionStatus | 'all') =>
  api<Promotion[]>(`/admin/promotions${status === 'all' ? '' : `?status=${status}`}`);

function Usage({ used, limit }: { used: number; limit?: number }) {
  if (!limit) return <span className="tabular-nums">{fmtCount(used)}</span>;
  const ratio = Math.min(1, used / limit);
  return (
    <span className="inline-flex flex-col items-end gap-1">
      <span className="tabular-nums">
        {fmtCount(used)} <span className="text-muted-foreground">/ {fmtCount(limit)}</span>
      </span>
      <span className="block h-1 w-20 bg-secondary" aria-hidden>
        {used > 0 && <span className="block h-full bg-chart" style={{ width: `${ratio * 100}%` }} />}
      </span>
    </span>
  );
}

export default function AdminPromotionsPage() {
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<PromotionStatus | 'all'>('all');
  const [editing, setEditing] = useState<Promotion | null | 'new'>(null);
  const [history, setHistory] = useState<Promotion | null>(null);

  const shown = useQuery({ queryKey: queryKeys.admin.promotions(filter), queryFn: () => listPromotions(filter) });
  // The finding and the tab counts read every promotion, whatever the filter shows.
  const every = useQuery({ queryKey: queryKeys.admin.promotions('all'), queryFn: () => listPromotions('all') });
  const promotions = shown.data ?? null;
  const all = every.data ?? null;
  const reload = () => queryClient.invalidateQueries({ queryKey: queryKeys.admin.promotionsAll });

  const changeStatus = useMutation({
    mutationFn: ({ p, status }: { p: Promotion; status: PromotionStatus }) =>
      status === 'archived'
        ? api(`/admin/promotions/${p._id}`, { method: 'DELETE' })
        : api(`/admin/promotions/${p._id}`, {
            method: 'PUT',
            headers: { 'If-Match': `"${p.version}"` },
            body: JSON.stringify({ status }),
          }),
    onError: e => toast.error(errorMessage(e)),
    onSettled: reload,
  });
  const setStatus = (p: Promotion, status: PromotionStatus) => changeStatus.mutate({ p, status });

  const sorted = useMemo(
    () => [...(promotions ?? [])].sort((a, b) => b.priority - a.priority || a.name.localeCompare(b.name)),
    [promotions],
  );

  const live = all?.filter(p => p.status === 'active') ?? [];
  // A column empty in every row is dropped rather than drawn as a band of dashes.
  const windowed = sorted.some(p => p.startsAt || p.endsAt);
  const mostUsed = [...live].sort((a, b) => b.usedCount - a.usedCount)[0];
  const finding = all
    ? live.length === 0
      ? 'No offer is live; customers pay list prices.'
      : `${plural(live.length, 'offer')} live${mostUsed && mostUsed.usedCount > 0 ? `; ${mostUsed.name} has been used most, ${plural(mostUsed.usedCount, 'time')}` : ', none used yet'}.`
    : null;

  return (
    <div data-testid="admin-promotions-page">
      <PageHeader
        title="Promotions"
        finding={finding}
        actions={
          <>
            <Button asChild variant="outline" size="sm">
              <Link href="/admin/promotions/simulator">
                <FlaskConical /> Simulator
              </Link>
            </Button>
            <Button size="sm" onClick={() => setEditing('new')} data-testid="promotion-new">
              <Plus /> New promotion
            </Button>
          </>
        }
      />

      {editing && (
        <PromotionEditor
          key={editing === 'new' ? 'new' : `${editing._id}:${editing.version}`}
          initial={editing === 'new' ? null : editing}
          onDone={() => {
            setEditing(null);
            void reload();
          }}
        />
      )}

      <Tabs
        className="mt-6"
        ariaLabel="Status"
        value={filter}
        onChange={setFilter}
        options={[
          { value: 'all' as const, label: 'All', count: all?.length ?? null },
          ...PROMOTION_STATUSES.map(s => ({
            value: s,
            label: STATUS[s].label,
            count: all ? all.filter(p => p.status === s).length : null,
          })),
        ]}
      />

      <section className="mt-4 border border-border bg-card">
        {shown.isError && promotions === null ? (
          <div className="p-4">
            <BlockError what="promotions" onRetry={() => void shown.refetch()} />
          </div>
        ) : promotions === null ? (
          <LoadingRows rows={5} className="px-4" />
        ) : sorted.length === 0 ? (
          <div className="p-4">
            <Empty>
              {filter === 'all'
                ? 'No promotions yet. Create the first with New promotion.'
                : `No ${STATUS[filter].label.toLowerCase()} promotions.`}
            </Empty>
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">Promotion</TableHead>
                <TableHead className="hidden md:table-cell">Discount</TableHead>
                <TableHead className="hidden lg:table-cell">Applies</TableHead>
                {windowed && <TableHead className="hidden xl:table-cell">Runs</TableHead>}
                <TableHead className="text-right">Used</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="pr-4">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sorted.map(p => (
                <TableRow key={p._id} data-testid={`promotion-${p._id}`}>
                  <TableCell className="w-full max-w-0 pl-4 md:max-w-none">
                    <p className="truncate font-medium">{p.name}</p>
                    <p className="mt-0.5 truncate text-xs text-muted-foreground">
                      Version {p.version} · priority {p.priority}
                      {p.stackGroup && ` · group ${p.stackGroup}`}
                      {p.exclusive && ' · exclusive'}
                      {p.showOnStorefront && ' · on the storefront'}
                    </p>
                  </TableCell>
                  <TableCell className="hidden md:table-cell">{ACTION_LABELS[p.action.type]}</TableCell>
                  <TableCell className="hidden lg:table-cell">
                    {p.activation === 'code' ? (
                      <Pill tone="neutral">{p.code}</Pill>
                    ) : (
                      <span className="text-muted-foreground">{ACTIVATION_LABEL.auto}</span>
                    )}
                  </TableCell>
                  {windowed && (
                    <TableCell className="hidden whitespace-nowrap tabular-nums xl:table-cell">
                      {p.startsAt || p.endsAt ? (
                        `${p.startsAt ? fmtDay(p.startsAt) : 'Now'} – ${p.endsAt ? fmtDay(p.endsAt) : 'open'}`
                      ) : (
                        <Dash label="No end date" />
                      )}
                    </TableCell>
                  )}
                  <TableCell className="text-right">
                    <Usage used={p.usedCount} limit={p.usageLimit} />
                  </TableCell>
                  <TableCell>
                    {p.status === 'active' ? (
                      // Live is the norm: a dot and the word, so a screen of live offers is not a stripe of green.
                      <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[13px]">
                        <span className="h-1.5 w-1.5 rounded-full bg-positive" aria-hidden /> Live
                      </span>
                    ) : (
                      <Pill tone={STATUS[p.status].tone}>{STATUS[p.status].label}</Pill>
                    )}
                  </TableCell>
                  <TableCell className="whitespace-nowrap pr-4 text-right">
                    <span className="inline-flex gap-0.5">
                      <IconButton label={`Edit ${p.name}`} onClick={() => setEditing(p)}>
                        <Pencil />
                      </IconButton>
                      <IconButton label={`History of ${p.name}`} onClick={() => setHistory(p)}>
                        <History />
                      </IconButton>
                      {p.status !== 'active' && p.status !== 'archived' && (
                        <IconButton label={`Activate ${p.name}`} onClick={() => setStatus(p, 'active')}>
                          <Play />
                        </IconButton>
                      )}
                      {p.status === 'active' && (
                        <IconButton label={`Pause ${p.name}`} onClick={() => setStatus(p, 'paused')}>
                          <Pause />
                        </IconButton>
                      )}
                      {p.status !== 'archived' && (
                        <IconButton label={`Archive ${p.name}`} onClick={() => setStatus(p, 'archived')}>
                          <Archive />
                        </IconButton>
                      )}
                    </span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>
      {history && <VersionsDialog promotion={history} onClose={() => setHistory(null)} />}
    </div>
  );
}
