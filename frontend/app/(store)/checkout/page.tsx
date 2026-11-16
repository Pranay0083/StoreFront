'use client';

import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Field, INVALID } from '@/components/checkout/field';
import { PayBar } from '@/components/checkout/pay-bar';
import { PriceBreakdown, PromoCodes } from '@/components/price-breakdown';
import { useAuth, useCart } from '@/components/providers';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api, ApiError, errorMessage } from '@/lib/api';
import { queryKeys } from '@/lib/query';
import { usePriceQuote } from '@/lib/use-price-quote';
import {
  AddressSchema,
  formatINR,
  POLICY_HIGHLIGHTS,
  policyPath,
  REQUOTE_ERROR_CODES,
  toCartLine,
  type Address,
  type Order,
} from '@storefront/contracts';
import { PolicyHighlights } from '../policies/_components/policy-highlights';

interface RazorpaySuccess {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}

interface RazorpayOptions {
  key: string;
  amount: number;
  currency: string;
  order_id: string;
  name: string;
  description: string;
  prefill: { name: string; contact: string };
  handler: (res: RazorpaySuccess) => void;
}

type PaymentSetup =
  { mode: 'demo' } | { mode: 'razorpay'; keyId: string; amount: number; currency: string; razorpayOrderId: string; orderId: string };

declare global {
  interface Window {
    Razorpay?: new (options: RazorpayOptions) => { open: () => void };
  }
}

type AddressKey = keyof Address;

/** The delivery fields, with the keyboard and autofill each one wants on a phone. */
const FIELDS: Array<{
  key: AddressKey;
  label: string;
  span: string;
  hint?: string;
  testId: string;
  props: React.InputHTMLAttributes<HTMLInputElement>;
}> = [
  { key: 'name', label: 'Full name', span: 'col-span-2', testId: 'checkout-name-input', props: { autoComplete: 'shipping name' } },
  {
    key: 'line1',
    label: 'Address',
    span: 'col-span-2',
    testId: 'checkout-address-input',
    props: { autoComplete: 'shipping street-address' },
  },
  { key: 'city', label: 'City', span: 'col-span-1', testId: 'checkout-city-input', props: { autoComplete: 'shipping address-level2' } },
  {
    key: 'state',
    label: 'State',
    span: 'col-span-1',
    testId: 'checkout-state-input',
    props: { autoComplete: 'shipping address-level1' },
  },
  {
    key: 'pincode',
    label: 'Pincode',
    span: 'col-span-1',
    hint: '6 digits',
    testId: 'checkout-pincode-input',
    props: { autoComplete: 'shipping postal-code', inputMode: 'numeric', maxLength: 6, pattern: '[0-9]*' },
  },
  {
    key: 'phone',
    label: 'Phone',
    span: 'col-span-1',
    hint: '10 digits',
    testId: 'checkout-phone-input',
    props: { type: 'tel', autoComplete: 'shipping tel-national', inputMode: 'tel', maxLength: 10 },
  },
];

/** The API's own address rules: the first problem with each field. */
function validate(a: Address): Partial<Record<AddressKey, string>> {
  const errors: Partial<Record<AddressKey, string>> = {};
  const result = AddressSchema.safeParse(a);
  if (result.success) return errors;
  for (const issue of result.error.issues) {
    const key = issue.path[0] as AddressKey;
    errors[key] ??= issue.message;
  }
  return errors;
}

export default function CheckoutPage() {
  const { status, user } = useAuth();
  const { items, clear } = useCart();
  const router = useRouter();
  // Only the copy depends on it: creating the payment says which provider takes it. If the config
  // cannot be read, the page does not claim demo mode.
  const paymentConfig = useQuery({
    queryKey: queryKeys.paymentConfig,
    queryFn: () => api<{ mode: 'demo' | 'razorpay' }>('/payments/config'),
    staleTime: Infinity,
  });
  const demoMode = paymentConfig.data?.mode === 'demo';
  const [paying, setPaying] = useState(false);
  const [address, setAddress] = useState<Address>({ name: '', line1: '', city: '', state: '', pincode: '', phone: '' });
  const [errors, setErrors] = useState<Partial<Record<AddressKey, string>> | null>(null);
  const [codes, setCodes] = useState<string[]>([]);
  const { quote, loading: quoting, error: quoteError, refresh } = usePriceQuote(items, codes);
  const checkoutAttempt = useRef<{ body: string; key: string } | null>(null);

  const breakdown = quote?.breakdown ?? null;
  const total = breakdown?.total ?? 0;

  useEffect(() => {
    if (status === 'guest') router.replace('/login?next=/checkout');
  }, [status, router]);

  useEffect(() => {
    if (user) setAddress(a => (a.name ? a : { ...a, name: user.name }));
  }, [user]);

  const set = (k: AddressKey) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = k === 'pincode' || k === 'phone' ? e.target.value.replace(/\D/g, '') : e.target.value;
    const next = { ...address, [k]: value };
    setAddress(next);
    // After a first attempt, errors clear as each field is put right.
    if (errors) setErrors(validate(next));
  };

  const finishPayment = (order: Order) => {
    clear();
    router.replace(`/orders/${order._id}?paid=1`);
  };

  const payWithRazorpay = async (order: Order) => {
    const setup = await api<PaymentSetup>('/payments/create', {
      method: 'POST',
      headers: { 'Idempotency-Key': `payment-session:${order._id}` },
      body: JSON.stringify({ orderId: order._id }),
    });
    if (setup.mode === 'demo') {
      const result = await api<{ order: Order }>('/payments/demo-confirm', {
        method: 'POST',
        headers: { 'Idempotency-Key': `demo-confirm:${order._id}` },
        body: JSON.stringify({ orderId: order._id }),
      });
      return finishPayment(result.order);
    }
    await new Promise<void>((resolve, reject) => {
      if (window.Razorpay) return resolve();
      const script = document.createElement('script');
      script.src = 'https://checkout.razorpay.com/v1/checkout.js';
      script.onload = () => resolve();
      script.onerror = () => reject(new Error('We couldn’t load Razorpay. Check your connection and try again.'));
      document.body.appendChild(script);
    });
    const Razorpay = window.Razorpay;
    if (!Razorpay) throw new Error('We couldn’t load Razorpay. Check your connection and try again.');
    const rzp = new Razorpay({
      key: setup.keyId,
      amount: setup.amount,
      currency: setup.currency,
      order_id: setup.razorpayOrderId,
      name: 'STOREFRONT',
      description: order.orderNumber,
      prefill: { name: address.name, contact: address.phone },
      handler: async res => {
        try {
          const result = await api<{ order: Order }>('/payments/verify', {
            method: 'POST',
            body: JSON.stringify({ orderId: order._id, ...res }),
          });
          finishPayment(result.order);
        } catch (e) {
          toast.error(errorMessage(e));
        }
      },
    });
    rzp.open();
  };

  const placeOrder = async (event?: React.FormEvent) => {
    event?.preventDefault();
    const found = validate(address);
    setErrors(found);
    const firstInvalid = FIELDS.find(f => found[f.key]);
    if (firstInvalid) {
      document.getElementById(firstInvalid.key)?.focus();
      return;
    }
    if (!quote || quoting) return;
    if (breakdown?.rejectedCodes.length) return toast.error('Remove the promo codes that cannot be applied first');
    setPaying(true);
    try {
      const body = JSON.stringify({
        items: items.map(toCartLine),
        address,
        codes,
        quoteId: quote.quoteId,
      });
      // Retrying the same checkout reuses its key, so a timeout or double click never places two orders.
      if (checkoutAttempt.current?.body !== body) checkoutAttempt.current = { body, key: crypto.randomUUID() };
      const order = await api<Order>('/orders', {
        method: 'POST',
        headers: { 'Idempotency-Key': checkoutAttempt.current.key },
        body,
      });
      await payWithRazorpay(order);
    } catch (e) {
      if (e instanceof ApiError && e.code && (REQUOTE_ERROR_CODES as readonly string[]).includes(e.code)) {
        const fresh = await refresh();
        toast.warning(fresh ? `${e.message} Your new total is ${formatINR(fresh.breakdown.total)}.` : e.message);
      } else {
        toast.error(errorMessage(e));
      }
    } finally {
      setPaying(false);
    }
  };

  if (items.length === 0) {
    return (
      <div className="mx-auto max-w-7xl px-5 pb-24 pt-10 sm:px-8 sm:pt-14">
        <h1 className="text-display-md font-extrabold">Checkout</h1>
        <p className="mt-6 max-w-xl text-lg">Your bag is empty, so there is nothing to pay for yet.</p>
        <Button size="lg" className="mt-8" onClick={() => router.push('/products')} data-testid="checkout-empty-shop-button">
          Browse the collection
        </Button>
      </div>
    );
  }

  const payLabel = paying ? 'Placing your order…' : breakdown ? `Pay ${formatINR(total)}` : 'Pay';

  return (
    <div className="mx-auto max-w-7xl px-5 pb-16 pt-10 sm:px-8 sm:pt-14 lg:pb-24" data-testid="checkout-page">
      <h1 className="text-display-md font-extrabold">Checkout</h1>

      <div className="mt-10 grid gap-12 lg:grid-cols-[minmax(0,1fr)_440px] lg:gap-16">
        <form id="checkout-form" noValidate onSubmit={placeOrder} className="space-y-14">
          <section aria-labelledby="address-heading">
            <h2 id="address-heading" className="text-xl font-bold tracking-[-0.02em]">
              Delivery address
            </h2>
            <div className="mt-6 grid grid-cols-2 gap-x-4 gap-y-5 sm:gap-x-5">
              {FIELDS.map(f => (
                <Field key={f.key} id={f.key} label={f.label} hint={f.hint} error={errors?.[f.key]} className={f.span}>
                  {control => (
                    <Input
                      {...control}
                      {...f.props}
                      data-testid={f.testId}
                      value={address[f.key]}
                      onChange={set(f.key)}
                      enterKeyHint={f.key === 'phone' ? 'done' : 'next'}
                      className={`scroll-mt-32 ${INVALID}`}
                    />
                  )}
                </Field>
              ))}
            </div>
          </section>

          <section aria-labelledby="payment-heading">
            <h2 id="payment-heading" className="text-xl font-bold tracking-[-0.02em]">
              Payment
            </h2>
            {demoMode ? (
              <p data-testid="checkout-demo-banner" className="mt-4 bg-secondary px-5 py-4 text-base leading-relaxed">
                {POLICY_HIGHLIGHTS.demoPayment.text}{' '}
                <Link href={policyPath('payments', 'demo-mode')} className="underline underline-offset-4">
                  How payments work
                </Link>
              </p>
            ) : (
              <p className="mt-4 text-base leading-relaxed">
                {POLICY_HIGHLIGHTS.payment.text}{' '}
                <Link href={policyPath('payments')} className="underline underline-offset-4">
                  How payments work
                </Link>
              </p>
            )}
            <PolicyHighlights keys={['cancelling', 'returns']} className="mt-6" />
          </section>
        </form>

        <aside className="lg:sticky lg:top-24 lg:self-start">
          <PriceBreakdown
            breakdown={breakdown}
            loading={quoting}
            error={quoteError}
            onRetry={refresh}
            items
            promo={<PromoCodes codes={codes} onChange={setCodes} breakdown={breakdown} loading={quoting} />}
          />
          <PayBar className="lg:mt-4">
            <div className="flex items-center gap-4">
              <div className="shrink-0 lg:hidden">
                <p className="text-sm text-muted-foreground">Total</p>
                <p className="text-xl font-extrabold tracking-[-0.02em]">{breakdown ? formatINR(total) : '—'}</p>
              </div>
              <Button
                type="submit"
                form="checkout-form"
                data-testid="checkout-pay-button"
                size="lg"
                className="flex-1 lg:w-full"
                disabled={paying || paymentConfig.isPending || !quote || quoting}
              >
                {payLabel}
              </Button>
            </div>
          </PayBar>
          <p data-testid="checkout-hold-note" className="mt-3 text-sm text-muted-foreground">
            {POLICY_HIGHLIGHTS.hold.text}
          </p>
        </aside>
      </div>
    </div>
  );
}
