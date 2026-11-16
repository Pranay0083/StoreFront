'use client';

import { QueryClientProvider, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { refreshExperiments } from '@/lib/experiments';
import { ApiError, api, loadSession } from '@/lib/api';
import { makeQueryClient, queryKeys } from '@/lib/query';
import { local } from '@/lib/storage';
import {
  hasPermission,
  lineKey,
  MAX_LINE_QTY,
  toCartLine,
  type CartItem,
  type CartLine,
  type CartResponse,
  type Permission,
  type User,
} from '@storefront/contracts';

/**
 * Who is signed in. `unavailable` is a session check that failed (network or server), which is not
 * the same as a guest: nothing redirects to sign-in on it.
 */
export type AuthState =
  | { status: 'loading'; user: null }
  | { status: 'guest'; user: null }
  | { status: 'unavailable'; user: null }
  | { status: 'signedIn'; user: User };

const LOADING: AuthState = { status: 'loading', user: null };
const GUEST: AuthState = { status: 'guest', user: null };

type AuthCtx = AuthState & {
  /** Whether the signed-in user's role grants `permission`; false for everyone else. */
  can: (permission: Permission) => boolean;
  login: (email: string, password: string) => Promise<User>;
  register: (name: string, email: string, password: string) => Promise<User>;
  logout: () => Promise<void>;
};

interface CartCtx {
  items: CartItem[];
  count: number;
  subtotal: number;
  open: boolean;
  syncing: boolean;
  setOpen: (v: boolean) => void;
  addItem: (item: CartItem) => void;
  updateQty: (productId: string, size: string, qty: number) => void;
  removeItem: (productId: string, size: string) => void;
  clear: () => void;
}

const AuthContext = createContext<AuthCtx>(null!);
const CartContext = createContext<CartCtx>(null!);

export const useAuth = () => useContext(AuthContext);
export const useCart = () => useContext(CartContext);

/** Bumped when the stored cart shape changes (v2: prices in paise). */
const CART_STORAGE_KEY = 'sf_cart_v2';
const SYNC_DEBOUNCE_MS = 500;

const linesOf = (items: CartItem[]): CartLine[] => items.map(toCartLine);
const signature = (items: CartItem[]) => JSON.stringify(linesOf(items));
const maxQtyFor = (item: Pick<CartItem, 'stock'>) => Math.max(1, Math.min(MAX_LINE_QTY, item.stock ?? MAX_LINE_QTY));

function mergeCarts(server: CartItem[], local: CartItem[]): CartItem[] {
  const map = new Map(server.map(i => [lineKey(i), i]));
  for (const l of local) map.set(lineKey(l), { ...l, ...map.get(lineKey(l)), qty: l.qty });
  return Array.from(map.values());
}

function SessionProviders({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();
  const [auth, setAuth] = useState<AuthState>(LOADING);
  const user = auth.user;
  const [items, setItems] = useState<CartItem[]>([]);
  const [open, setOpen] = useState(false);
  const hydrated = useRef(false);
  const syncTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** The user whose server cart has been merged into the local one; syncing waits for that merge. */
  const mergedFor = useRef<string | null>(null);
  const signedIn = auth.status === 'signedIn';

  useEffect(() => {
    const saved = local.getJson<CartItem[]>(CART_STORAGE_KEY, []);
    setItems(saved);
    hydrated.current = true;
    loadSession<User>().then(
      u => {
        if (u) return setAuth({ status: 'signedIn', user: u });
        setAuth(GUEST);
        // Guests keep the cart locally, but titles, prices and stock are refreshed from the server.
        // A failed refresh keeps the saved lines; the quote and the server's cart checks still apply.
        if (saved.length) {
          api<CartResponse>('/cart/hydrate', { method: 'POST', body: JSON.stringify({ items: linesOf(saved) }) })
            .then(d => setItems(d.items))
            .catch(() => {});
        }
      },
      () => setAuth({ status: 'unavailable', user: null }),
    );
  }, []);

  const serverCart = useQuery({
    queryKey: queryKeys.cart,
    queryFn: () => api<CartResponse>('/cart'),
    enabled: signedIn,
    staleTime: Infinity,
  });

  useEffect(() => {
    if (!user || !serverCart.data) return;
    if (mergedFor.current === user.id) return;
    mergedFor.current = user.id;
    setItems(current => mergeCarts(serverCart.data.items, current));
  }, [serverCart.data, user]);

  const { mutate: syncCart, isPending: syncing } = useMutation({
    mutationFn: (lines: CartLine[]) => api<CartResponse>('/cart', { method: 'PUT', body: JSON.stringify({ items: lines }) }),
    onSuccess: (data, sent) => {
      queryClient.setQueryData(queryKeys.cart, data);
      // Edits made while the request was in flight win; they will be synced next.
      setItems(current => (signature(current) === JSON.stringify(sent) ? data.items : current));
    },
    onError: error => {
      // The server refused this cart (e.g. a line is no longer sellable): roll back to what it last accepted.
      if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
        const confirmed = queryClient.getQueryData<CartResponse>(queryKeys.cart);
        if (confirmed) setItems(confirmed.items);
        toast.error(error.message);
      }
    },
  });

  useEffect(() => {
    if (!hydrated.current) return;
    local.setJson(CART_STORAGE_KEY, items);
    if (!user || mergedFor.current !== user.id) return;
    const confirmed = queryClient.getQueryData<CartResponse>(queryKeys.cart);
    if (confirmed && signature(confirmed.items) === signature(items)) return;
    clearTimeout(syncTimer.current);
    syncTimer.current = setTimeout(() => syncCart(linesOf(items)), SYNC_DEBOUNCE_MS);
  }, [items, user, queryClient, syncCart]);

  const onSignedIn = useCallback(
    (next: User) => {
      refreshExperiments();
      mergedFor.current = null;
      queryClient.invalidateQueries();
      setAuth({ status: 'signedIn', user: next });
      return next;
    },
    [queryClient],
  );

  const login = useCallback(
    async (email: string, password: string) => {
      const d = await api<{ user: User }>('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) });
      return onSignedIn(d.user);
    },
    [onSignedIn],
  );

  const register = useCallback(
    async (name: string, email: string, password: string) => {
      const d = await api<{ user: User }>('/auth/register', { method: 'POST', body: JSON.stringify({ name, email, password }) });
      return onSignedIn(d.user);
    },
    [onSignedIn],
  );

  const logout = useCallback(async () => {
    // Signing out always ends the session here; a failed call leaves only a cookie the server expires.
    await api('/auth/logout', { method: 'POST' }).catch(() => {});
    refreshExperiments();
    mergedFor.current = null;
    queryClient.clear();
    setAuth(GUEST);
  }, [queryClient]);

  const addItem = useCallback((item: CartItem) => {
    setItems(prev => {
      const idx = prev.findIndex(i => lineKey(i) === lineKey(item));
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { ...next[idx], qty: Math.min(maxQtyFor(item), next[idx].qty + item.qty) };
        return next;
      }
      return [...prev, { ...item, qty: Math.min(maxQtyFor(item), item.qty) }];
    });
    setOpen(true);
  }, []);

  const updateQty = useCallback((productId: string, size: string, qty: number) => {
    const key = lineKey({ productId, size });
    setItems(prev =>
      qty < 1 ? prev.filter(i => lineKey(i) !== key) : prev.map(i => (lineKey(i) === key ? { ...i, qty: Math.min(maxQtyFor(i), qty) } : i)),
    );
  }, []);

  const removeItem = useCallback((productId: string, size: string) => {
    setItems(prev => prev.filter(i => lineKey(i) !== lineKey({ productId, size })));
  }, []);

  const clear = useCallback(() => setItems([]), []);

  const can = useCallback((permission: Permission) => !!user && hasPermission(user.role, permission), [user]);

  const count = items.reduce((s, i) => s + i.qty, 0);
  const subtotal = items.reduce((s, i) => s + i.price * i.qty, 0);

  return (
    <AuthContext.Provider value={{ ...auth, can, login, register, logout }}>
      <CartContext.Provider value={{ items, count, subtotal, open, syncing, setOpen, addItem, updateQty, removeItem, clear }}>
        {children}
      </CartContext.Provider>
    </AuthContext.Provider>
  );
}

export function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(makeQueryClient);
  return (
    <QueryClientProvider client={queryClient}>
      <SessionProviders>{children}</SessionProviders>
    </QueryClientProvider>
  );
}
