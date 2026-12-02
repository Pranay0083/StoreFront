'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Field, INVALID } from '@/components/checkout/field';
import { useAuth } from '@/components/providers';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api, errorMessage } from '@/lib/api';
import { firstIssuePerField } from '@/lib/format';
import { ChangePasswordSchema, MIN_PASSWORD_LENGTH, type ChangePasswordInput } from '@storefront/contracts';

type FieldName = keyof ChangePasswordInput | 'confirm';
const FIELDS: readonly FieldName[] = ['currentPassword', 'newPassword', 'confirm'];

export default function ChangePasswordPage() {
  const { status } = useAuth();
  const router = useRouter();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<FieldName, string>>>({});
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (status === 'guest') router.replace('/login?next=/change-password');
  }, [status, router]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const parsed = ChangePasswordSchema.safeParse({ currentPassword, newPassword });
    const errors: Partial<Record<FieldName, string>> = parsed.success ? {} : firstIssuePerField<FieldName>(parsed.error);
    if (!errors.newPassword && newPassword !== confirm) errors.confirm = 'The passwords don’t match';
    setFieldErrors(errors);
    const firstInvalid = FIELDS.find(k => errors[k]);
    if (firstInvalid || !parsed.success) {
      document.getElementById(firstInvalid ?? 'currentPassword')?.focus();
      return;
    }
    setLoading(true);
    try {
      const { signedOut } = await api<{ signedOut: number }>('/auth/change-password', {
        method: 'POST',
        body: JSON.stringify(parsed.data),
      });
      toast.success(
        signedOut > 0 ? `Password changed. Signed out ${signedOut} other device${signedOut === 1 ? '' : 's'}.` : 'Password changed.',
      );
      setCurrentPassword('');
      setNewPassword('');
      setConfirm('');
    } catch (err) {
      setError(errorMessage(err, 'We couldn’t change your password. Try again in a moment.'));
    } finally {
      setLoading(false);
    }
  };

  if (status !== 'signedIn') return null;

  return (
    <div className="px-5 py-14 sm:px-8 sm:py-24" data-testid="change-password-page">
      <div className="mx-auto w-full max-w-[440px] bg-card px-6 py-10 sm:px-10 sm:py-12">
        <h1 className="text-display-md font-extrabold">Change password</h1>
        <p className="mt-3 text-[15px] leading-relaxed text-muted-foreground">
          Enter your current password, then choose a new one. You stay signed in here; every other device is signed out.
        </p>

        <form onSubmit={submit} noValidate className="mt-8 space-y-5">
          <Field id="currentPassword" label="Current password" error={fieldErrors.currentPassword}>
            {control => (
              <Input
                {...control}
                type="password"
                autoComplete="current-password"
                data-testid="change-password-current-input"
                value={currentPassword}
                onChange={e => setCurrentPassword(e.target.value)}
                required
                className={INVALID}
              />
            )}
          </Field>
          <Field id="newPassword" label="New password" hint={`At least ${MIN_PASSWORD_LENGTH} characters`} error={fieldErrors.newPassword}>
            {control => (
              <Input
                {...control}
                type="password"
                autoComplete="new-password"
                data-testid="change-password-new-input"
                value={newPassword}
                onChange={e => setNewPassword(e.target.value)}
                minLength={MIN_PASSWORD_LENGTH}
                required
                className={INVALID}
              />
            )}
          </Field>
          <Field id="confirm" label="Confirm new password" error={fieldErrors.confirm}>
            {control => (
              <Input
                {...control}
                type="password"
                autoComplete="new-password"
                data-testid="change-password-confirm-input"
                value={confirm}
                onChange={e => setConfirm(e.target.value)}
                required
                className={INVALID}
              />
            )}
          </Field>
          {error && (
            <p role="alert" className="text-[15px] text-destructive" data-testid="change-password-error">
              {error}
            </p>
          )}
          <Button type="submit" size="lg" className="w-full" data-testid="change-password-submit" disabled={loading}>
            {loading ? 'Saving…' : 'Change password'}
          </Button>
        </form>
      </div>
    </div>
  );
}
