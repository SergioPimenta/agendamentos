import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api } from '../services/api';
import type { Booking } from '../types';
import { useAuth } from './AuthContext';

export interface CartData {
  bookings: Booking[];
  total_cents: number;
  /** Quando a primeira reserva do carrinho deixa de ser guardada (AAAA-MM-DD HH:MM:SS, horário do espaço). */
  expires_at: string | null;
  enabled: boolean;
  hold_minutes: number;
}

const EMPTY: CartData = { bookings: [], total_cents: 0, expires_at: null, enabled: false, hold_minutes: 30 };

interface CartValue {
  cart: CartData;
  count: number;
  loading: boolean;
  refresh: () => Promise<void>;
}

const CartContext = createContext<CartValue>({ cart: EMPTY, count: 0, loading: false, refresh: async () => {} });

/** Carrinho do cliente: reservas guardadas à espera de um pagamento único. */
export function CartProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [cart, setCart] = useState<CartData>(EMPTY);
  const [loading, setLoading] = useState(false);
  const active = !!user && user.role !== 'admin';

  const refresh = useCallback(async () => {
    if (!active) return setCart(EMPTY);
    try {
      setCart(await api.get<CartData>('/cart'));
    } catch {
      /* mantém o que já tinha */
    } finally {
      setLoading(false);
    }
  }, [active]);

  useEffect(() => {
    if (!active) return setCart(EMPTY);
    setLoading(true);
    void refresh();
    // Reservas que passam do prazo saem do carrinho: confere de vez em quando e ao voltar para a aba.
    const t = setInterval(() => void refresh(), 60_000);
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    return () => { clearInterval(t); window.removeEventListener('focus', onFocus); };
  }, [active, user?.id, refresh]);

  const value = useMemo(() => ({ cart, count: cart.bookings.length, loading, refresh }), [cart, loading, refresh]);
  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export const useCart = () => useContext(CartContext);
