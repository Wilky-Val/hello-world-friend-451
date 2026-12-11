import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
export type CashSession = {
  id: string;
  user_id: string;
  opening_amount: number;
  closing_amount: number | null;
  counted_amount: number | null;
  note: string | null;
  opened_at: string;
  closed_at: string | null;
  cashier_name: string | null;
};
export async function fetchCashierName(): Promise<string> {
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return "";
  const { data } = await supabase
    .from("org_members")
    .select("display_name")
    .eq("user_id", auth.user.id)
    .maybeSingle();
  return data?.display_name?.trim() || auth.user.email || "";
}
export function useOpenSession() {
  return useQuery({
    queryKey: ["cash-session", "open"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("cash_sessions")
        .select("*")
        .is("closed_at", null)
        .order("opened_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      return (data as CashSession | null) ?? null;
    },
  });
}
/**
 * Ventes de la session :
 *  - count : nombre de fiches non annulées
 *  - total : montant des ventes, net des retours (tous modes de paiement)
 *  - cash  : espèces réellement entrées (monnaie rendue déduite),
 *            moins les remboursements en espèces sortis de cette caisse.
 * Seul "cash" compte pour "Espèces attendues en caisse".
 */
export function useSessionSales(sessionId: string | undefined) {
  return useQuery({
    queryKey: ["cash-session", "sales", sessionId],
    enabled: Boolean(sessionId),
    queryFn: async () => {
      const { data, error } = await supabase
        .from("sales")
        .select("total, returned_amount, status")
        .eq("session_id", sessionId!);
      if (error) throw error;
      const rows = (data ?? []) as { total: number; returned_amount: number; status: string }[];

      const { data: pays, error: payError } = await supabase
        .from("sale_payments")
        .select("amount, sales!inner(session_id)")
        .eq("is_cash", true)
        .eq("sales.session_id", sessionId!);
      if (payError) throw payError;
      const cashIn = ((pays ?? []) as { amount: number }[]).reduce(
        (s, p) => s + Number(p.amount),
        0,
      );

      const { data: refunds, error: refundError } = await supabase
        .from("sale_return_payments")
        .select("amount")
        .eq("is_cash", true)
        .eq("session_id", sessionId!);
      if (refundError) throw refundError;
      const cashOut = ((refunds ?? []) as { amount: number }[]).reduce(
        (s, p) => s + Number(p.amount),
        0,
      );

      return {
        count: rows.filter((r) => r.status !== "cancelled").length,
        total: rows.reduce((s, r) => s + Number(r.total) - Number(r.returned_amount ?? 0), 0),
        cash: cashIn - cashOut,
      };
    },
  });
}
