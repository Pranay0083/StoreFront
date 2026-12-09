'use client';

import { cartItemFor, formatINR, isAllowedImageUrl, type AgentProductCard, type Product } from '@storefront/contracts';
import { Star } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { useState } from 'react';
import { toast } from 'sonner';
import { useCart } from '@/components/providers';
import { Button } from '@/components/ui/button';
import { api, errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';

/** The products Aria recommended, as a row of cards under her reply: swipe or scroll sideways for more. */
export function AgentProductCards({ products }: { products: AgentProductCard[] }) {
  return (
    <ul
      data-testid="agent-product-cards"
      aria-label="Products Aria suggested"
      className="-mx-1 mt-2 flex snap-x snap-mandatory gap-2 overflow-x-auto px-1 pb-2"
    >
      {products.map(p => (
        <li key={p.slug} className="w-40 shrink-0 snap-start">
          <ProductCard product={p} />
        </li>
      ))}
    </ul>
  );
}

function ProductCard({ product: p }: { product: AgentProductCard }) {
  const { addItem, setOpen } = useCart();
  // A piece with one size left needs no choice.
  const [size, setSize] = useState<string | null>(p.sizesInStock.length === 1 ? p.sizesInStock[0] : null);
  const [adding, setAdding] = useState(false);
  const soldOut = p.sizesInStock.length === 0;
  const href = `/products/${p.slug}`;

  const add = async () => {
    if (!size) return;
    setAdding(true);
    try {
      // Read the product fresh so the bag line carries current price and stock.
      const product = await api<Product>(href);
      // The bag stays closed so the chat stays in view (on a phone the bag would cover it); the toast opens it.
      addItem(cartItemFor(product, size, 1), { openBag: false });
      toast.success(`Added ${p.title} (${size}) to your bag`, { action: { label: 'View bag', onClick: () => setOpen(true) } });
    } catch (e) {
      toast.error(errorMessage(e, 'We couldn’t add that piece.'));
    } finally {
      setAdding(false);
    }
  };

  return (
    <div data-testid="agent-product-card" className="flex h-full flex-col bg-background">
      <Link href={href} className="relative block aspect-[3/4] overflow-hidden bg-secondary" tabIndex={-1} aria-hidden>
        {p.image && isAllowedImageUrl(p.image) && <Image src={p.image} alt="" fill sizes="160px" className="object-cover" />}
      </Link>
      <div className="flex flex-1 flex-col gap-1.5 p-2.5">
        <Link href={href} className="line-clamp-2 text-sm font-medium leading-snug hover:underline">
          {p.title}
        </Link>
        <p className="text-sm">
          <span className="font-semibold">{formatINR(p.price)}</span>
          {p.compareAtPrice && (
            <s className="ml-1.5 text-muted-foreground" aria-label={`was ${formatINR(p.compareAtPrice)}`}>
              {formatINR(p.compareAtPrice)}
            </s>
          )}
        </p>
        {p.numReviews > 0 && (
          <p className="flex items-center gap-1 text-xs text-muted-foreground">
            <Star className="h-3 w-3 fill-current" aria-hidden />
            {p.rating.toFixed(1)} ({p.numReviews})
          </p>
        )}
        {soldOut ? (
          <p className="text-xs text-muted-foreground">Sold out</p>
        ) : (
          <div role="radiogroup" aria-label={`Size for ${p.title}`} className="flex flex-wrap gap-1">
            {p.sizesInStock.map(s => (
              <button
                key={s}
                type="button"
                role="radio"
                aria-checked={size === s}
                data-testid="agent-product-size"
                onClick={() => setSize(s)}
                className={cn(
                  'min-w-8 border px-1.5 py-0.5 text-xs transition-colors duration-150',
                  size === s ? 'border-foreground bg-foreground text-background' : 'border-border hover:border-foreground',
                )}
              >
                {s}
              </button>
            ))}
          </div>
        )}
        <Button size="sm" className="mt-auto w-full" data-testid="agent-product-add" disabled={soldOut || !size || adding} onClick={add}>
          {soldOut ? 'Sold out' : adding ? 'Adding…' : size ? 'Add to bag' : 'Pick a size'}
        </Button>
      </div>
    </div>
  );
}
