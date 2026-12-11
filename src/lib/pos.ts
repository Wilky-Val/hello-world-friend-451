export type Product = {
  id: string;
  user_id: string;
  name: string;
  sku: string | null;
  stock_qty: number;
  cost_price: number;
  sale_price: number;
  created_at: string;
};
export type Expense = {
  id: string;
  user_id: string;
  label: string;
  category: string;
  amount: number;
  spent_at: string;
  created_at: string;
  account_id: string | null;
};
export type Sale = {
  id: string;
  user_id: string;
  ticket_no: number;
  total: number;
  cost_total: number;
  paid: number;
  change_due: number;
  customer: string | null;
  created_at: string;
  cashier_name: string | null;
  session_id: string | null;
  discount_amount: number | null;
  discount_type: string | null;
  discount_value: number | null;
  status: "completed" | "partial_return" | "cancelled";
  returned_amount: number;
  returned_cost: number;
};
export type SaleItem = {
  id: string;
  sale_id: string;
  product_id: string | null;
  product_name: string;
  qty: number;
  unit_price: number;
  unit_cost: number;
};
export type SalePayment = {
  sale_id: string;
  account_name: string;
  amount: number;
  is_cash: boolean;
};
/** Un retour (ou une annulation) enregistré sur une fiche, avec ses articles et ses remboursements */
export type SaleReturnRecord = {
  id: string;
  sale_id: string;
  refund_total: number;
  reason: string | null;
  restocked: boolean;
  is_full: boolean;
  performed_by_name: string | null;
  created_at: string;
  items: { group_key: string; product_name: string; qty: number }[];
  refunds: { account_name: string; amount: number }[];
};
/** Compte proposé à la caisse (jamais de solde ici) */
export type SaleAccountOption = {
  account_id: string;
  account_name: string;
  is_cash: boolean;
};
/** Compte avec son solde (administrateur et comptabilité) */
export type AccountBalance = {
  account_id: string;
  name: string;
  is_cash: boolean;
  active: boolean;
  opening_balance: number;
  balance: number;
};
export type AccountTransfer = {
  id: string;
  from_account_id: string;
  to_account_id: string;
  amount: number;
  note: string | null;
  created_at: string;
};
export type CartLine = {
  product: Product;
  qty: number;
};
export const CURRENCY = "HTG";
export function formatMoney(value: number): string {
  // "|| 0" transforme -0 en 0 : une fiche annulée affiche 0,00 et jamais -0,00
  const n = Math.round((Number.isFinite(value) ? value : 0) * 100) / 100 || 0;
  return `${n.toLocaleString("fr-FR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} ${CURRENCY}`;
}
export function formatDate(iso: string): string {
  return new Date(iso).toLocaleString("fr-FR", {
    dateStyle: "short",
    timeStyle: "short",
  });
}
export function cartTotal(lines: CartLine[]): number {
  return lines.reduce((sum, l) => sum + l.qty * Number(l.product.sale_price), 0);
}
export function cartCost(lines: CartLine[]): number {
  return lines.reduce((sum, l) => sum + l.qty * Number(l.product.cost_price), 0);
}
/**
 * Texte d'erreur lisible. Les erreurs de Supabase ne sont pas des "Error" JavaScript :
 * sans cette fonction, l'écran affichait seulement "Erreur" au lieu du vrai message.
 */
export function errorMessage(e: unknown): string {
  if (e instanceof Error && e.message) return e.message;
  if (typeof e === "object" && e !== null && "message" in e) {
    const m = (e as { message?: unknown }).message;
    if (typeof m === "string" && m) return m;
  }
  return "Erreur";
}
