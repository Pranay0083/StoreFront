'use client';

import { Plus } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { FieldLabel, selectClass } from '@/components/admin/ledger';
import { ActionEditor, ConditionEditor, defaultAction, defaultCondition, StorefrontToggle } from '@/components/promotion-rule-builder';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { api, ApiError, errorMessage } from '@/lib/api';
import { formatIssues, fromDateTimeInput, toDateTimeInput } from '@/lib/format';
import {
  defaultShowOnStorefront,
  PROMOTION_ACTIVATIONS,
  PROMOTION_STATUSES,
  PromotionInputSchema,
  type ConditionSpec,
  type Promotion,
  type PromotionInput,
  type PromotionStatus,
} from '@storefront/contracts';
import { ACTIVATION_LABEL, STATUS } from './labels';

type Draft = Omit<PromotionInput, 'conditions'> & { conditions?: ConditionSpec };

const EMPTY: Draft = {
  name: '',
  description: '',
  status: 'draft',
  activation: 'auto',
  priority: 100,
  exclusive: false,
  showOnStorefront: defaultShowOnStorefront('auto'),
  action: defaultAction('mixAndMatch'),
};

function toDraft(p: Promotion): Draft {
  return {
    name: p.name,
    description: p.description,
    status: p.status,
    activation: p.activation,
    code: p.code,
    priority: p.priority,
    stackGroup: p.stackGroup,
    exclusive: p.exclusive,
    conditions: p.conditions,
    action: p.action,
    startsAt: p.startsAt,
    endsAt: p.endsAt,
    usageLimit: p.usageLimit,
    showOnStorefront: p.showOnStorefront,
  };
}

/** Creates a promotion or saves an edit as its next version; the API refuses an edit made on a stale version. */
export function PromotionEditor({ initial, onDone }: { initial: Promotion | null; onDone: () => void }) {
  const [draft, setDraft] = useState<Draft>(initial ? toDraft(initial) : EMPTY);
  const [problems, setProblems] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft(d => ({ ...d, [key]: value }));

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const candidate = { ...draft, code: draft.activation === 'code' ? draft.code : undefined, stackGroup: draft.stackGroup || undefined };
    const parsed = PromotionInputSchema.safeParse(candidate);
    if (!parsed.success) {
      setProblems(formatIssues(parsed.error, 'promotion'));
      return;
    }
    setProblems([]);
    setSaving(true);
    try {
      if (initial) {
        await api(`/admin/promotions/${initial._id}`, {
          method: 'PUT',
          headers: { 'If-Match': `"${initial.version}"` },
          body: JSON.stringify(parsed.data),
        });
        toast.success(`Saved ${parsed.data.name} as version ${initial.version + 1}`);
      } else {
        await api('/admin/promotions', { method: 'POST', body: JSON.stringify(parsed.data) });
        toast.success(`Created ${parsed.data.name}`);
      }
      onDone();
    } catch (err) {
      toast.error(
        err instanceof ApiError && err.status === 409 ? 'Someone else changed this promotion; reload and try again.' : errorMessage(err),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={save} className="mt-6 border border-border bg-card" data-testid="promotion-editor">
      <header className="flex items-center justify-between gap-4 border-b border-border px-5 py-4">
        <h2 className="text-base font-semibold">{initial ? `Edit ${initial.name}, version ${initial.version}` : 'New promotion'}</h2>
        <Button type="button" variant="ghost" size="sm" onClick={onDone}>
          Cancel
        </Button>
      </header>

      <div className="grid gap-8 px-5 py-5 lg:grid-cols-[240px_minmax(0,1fr)]">
        <div>
          <h3 className="text-sm font-semibold">The offer</h3>
          <p className="mt-1 text-[13px] text-muted-foreground">Its name, what customers read at checkout, and when it runs.</p>
        </div>
        <div className="grid gap-4 md:grid-cols-3">
          <FieldLabel label="Name" className="md:col-span-2">
            <Input value={draft.name} onChange={e => set('name', e.target.value)} className="h-9" data-testid="promotion-name" />
          </FieldLabel>
          <FieldLabel label="Status">
            <select value={draft.status} onChange={e => set('status', e.target.value as PromotionStatus)} className={selectClass}>
              {PROMOTION_STATUSES.map(s => (
                <option key={s} value={s}>
                  {STATUS[s].label}
                </option>
              ))}
            </select>
          </FieldLabel>
          <FieldLabel label="Description" hint="Shown to customers" className="md:col-span-3">
            <Textarea value={draft.description} onChange={e => set('description', e.target.value)} rows={2} />
          </FieldLabel>
          <FieldLabel label="Starts">
            <Input
              type="datetime-local"
              value={toDateTimeInput(draft.startsAt)}
              onChange={e => set('startsAt', fromDateTimeInput(e.target.value))}
              className="h-9"
            />
          </FieldLabel>
          <FieldLabel label="Ends">
            <Input
              type="datetime-local"
              value={toDateTimeInput(draft.endsAt)}
              onChange={e => set('endsAt', fromDateTimeInput(e.target.value))}
              className="h-9"
            />
          </FieldLabel>
          <FieldLabel label="Usage limit" hint="Optional">
            <Input
              type="number"
              min={1}
              value={draft.usageLimit ?? ''}
              onChange={e => set('usageLimit', e.target.value ? Number(e.target.value) : undefined)}
              className="h-9"
            />
          </FieldLabel>
        </div>

        <div className="border-t border-border pt-6 lg:col-span-2 lg:grid lg:grid-cols-[240px_minmax(0,1fr)] lg:gap-8">
          <div>
            <h3 className="text-sm font-semibold">How it combines</h3>
            <p className="mt-1 text-[13px] text-muted-foreground">
              The optimizer picks the cheapest valid combination; one winner per stack group, higher priority wins ties.
            </p>
          </div>
          <div className="mt-4 grid gap-4 md:grid-cols-3 lg:mt-0">
            <FieldLabel label="Applies">
              <select
                value={draft.activation}
                onChange={e => {
                  // A new activation brings its own visibility default; the admin can still change it below.
                  const activation = e.target.value as Draft['activation'];
                  setDraft(d => ({ ...d, activation, showOnStorefront: defaultShowOnStorefront(activation) }));
                }}
                className={selectClass}
              >
                {PROMOTION_ACTIVATIONS.map(a => (
                  <option key={a} value={a}>
                    {ACTIVATION_LABEL[a]}
                  </option>
                ))}
              </select>
            </FieldLabel>
            {draft.activation === 'code' ? (
              <FieldLabel label="Code">
                <Input value={draft.code ?? ''} onChange={e => set('code', e.target.value.toUpperCase())} className="h-9 uppercase" />
              </FieldLabel>
            ) : (
              <div className="hidden md:block" />
            )}
            <FieldLabel label="Priority">
              <Input type="number" value={draft.priority} onChange={e => set('priority', Number(e.target.value))} className="h-9" />
            </FieldLabel>
            <FieldLabel label="Stack group" hint="Optional">
              <Input
                value={draft.stackGroup ?? ''}
                onChange={e => set('stackGroup', e.target.value)}
                placeholder="order-discount"
                className="h-9"
              />
            </FieldLabel>
            <label className="flex items-center gap-2.5 self-end pb-2 text-sm md:col-span-2">
              <input
                type="checkbox"
                className="h-4 w-4 accent-foreground"
                checked={draft.exclusive}
                onChange={e => set('exclusive', e.target.checked)}
              />
              Exclusive: never combines with other promotions
            </label>
            <div className="md:col-span-3">
              <StorefrontToggle
                checked={draft.showOnStorefront ?? defaultShowOnStorefront(draft.activation)}
                activation={draft.activation}
                onChange={show => set('showOnStorefront', show)}
              />
            </div>
          </div>
        </div>

        <div className="border-t border-border pt-6 lg:col-span-2 lg:grid lg:grid-cols-[240px_minmax(0,1fr)] lg:gap-8">
          <div>
            <h3 className="text-sm font-semibold">Discount</h3>
            <p className="mt-1 text-[13px] text-muted-foreground">What the customer gets.</p>
          </div>
          <div className="mt-4 lg:mt-0">
            <ActionEditor value={draft.action} onChange={action => set('action', action)} />
          </div>
        </div>

        <div className="border-t border-border pt-6 lg:col-span-2 lg:grid lg:grid-cols-[240px_minmax(0,1fr)] lg:gap-8">
          <div>
            <h3 className="text-sm font-semibold">Conditions</h3>
            <p className="mt-1 text-[13px] text-muted-foreground">Which carts qualify. Combine with all of, any of and not.</p>
          </div>
          <div className="mt-4 space-y-3 lg:mt-0">
            {draft.conditions ? (
              <>
                <ConditionEditor value={draft.conditions} onChange={c => set('conditions', c)} />
                <Button type="button" size="sm" variant="ghost" onClick={() => set('conditions', undefined)}>
                  Remove all conditions
                </Button>
              </>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-3 border border-dashed border-input px-4 py-3">
                <p className="text-sm text-muted-foreground">Every cart the discount can apply to qualifies.</p>
                <Button type="button" size="sm" variant="outline" onClick={() => set('conditions', defaultCondition('all'))}>
                  <Plus /> Add conditions
                </Button>
              </div>
            )}
          </div>
        </div>
      </div>

      {problems.length > 0 && (
        <ul className="mx-5 mb-4 space-y-1 bg-[#fbe7e3] px-4 py-3 text-[13px] text-[#7d1d1a]" data-testid="promotion-problems">
          {problems.map(p => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}

      <footer className="flex flex-wrap items-start justify-between gap-3 border-t border-border px-5 py-4">
        <details className="text-[13px] text-muted-foreground">
          <summary className="cursor-pointer select-none py-2">The rule as JSON</summary>
          <pre className="mt-2 max-h-64 max-w-[min(640px,80vw)] overflow-auto bg-secondary p-3 font-mono text-xs text-foreground">
            {JSON.stringify(draft, null, 2)}
          </pre>
        </details>
        <Button type="submit" size="sm" disabled={saving} data-testid="promotion-save">
          {saving ? 'Saving…' : initial ? 'Save as a new version' : 'Create promotion'}
        </Button>
      </footer>
    </form>
  );
}
