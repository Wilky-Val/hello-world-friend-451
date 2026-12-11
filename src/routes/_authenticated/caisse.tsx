import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Lock, LockOpen, Minus, Plus, Printer, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { AppShell } from "@/components/AppShell";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";
import { Ticket, type ReceiptData } from "@/components/Ticket";
import { fetchCashierName, useOpenSession, useSessionSales } from "@/lib/cash-session";

import {
  CURRENCY,
  cartTotal,
  errorMessage,
  formatDate,
  formatMoney,
  type CartLine,
  type Product,
  type SaleAccountOption,
} from "@/lib/pos";

export const Route = createFileRoute("/_authenticated/caisse")({
  head: () => ({
    meta: [
      { title: "Caisse — Encaisser et imprimer un ticket — MiniPOS" },
      {
        name: "description",
        content:
          "Encaissez rapidement vos ventes, calculez la monnaie à rendre et imprimez la fiche du client.",
      },
      { property: "og:title", content: "Caisse — MiniPOS" },
      {
        property: "og:description",
        content: "Vente rapide, calcul de la monnaie et ticket imprimable.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: CashierPage,
});

type DiscountType = "percent" | "amount";

function roundMoney(n: number): number {
  return Math.round(n * 100) / 100;
}

function plainNumber(n: number): string {
  return String(Number(n.toFixed(2)));
}

function CashierPage() {
  const qc = useQueryClient();
  const [search, setSearch] = useState("");

  const [lines, setLines] = useState<CartLine[]>([]);
  // Montant reçu sur chaque compte de paiement (clé = id du compte)
  const [payments, setPayments] = useState<Record<string, string>>({});
  const [customer, setCustomer] = useState("");
  const [discountType, setDiscountType] = useState<DiscountType>("percent");
  const [discountInput, setDiscountInput] = useState("");
  const [receipt, setReceipt] = useState<ReceiptData | null>(null);
  const [openingAmount, setOpeningAmount] = useState("");
  const [countedAmount, setCountedAmount] = useState("");
  const [closeOpen, setCloseOpen] = useState(false);

  const { data: session, isLoading: sessionLoading } = useOpenSession();
  const { data: sessionSales } = useSessionSales(session?.id);

  // Remise maximale autorisée pour l'utilisateur connecté (en %).
  const { data: discountLimit = 0 } = useQuery({
    queryKey: ["discount-limit"],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("discount_limit_percent");
      if (error) throw error;
      return Number(data ?? 0);
    },
    staleTime: 30_000,
  });

  // Comptes de paiement actifs (noms seulement : la caissière ne voit pas les soldes)
  const { data: accounts = [] } = useQuery({
    queryKey: ["sale-accounts"],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("list_payment_accounts_for_sale");
      if (error) throw error;
      return (data ?? []) as SaleAccountOption[];
    },
    staleTime: 30_000,
  });

  const openSession = useMutation({
    mutationFn: async () => {
      const { data: userData } = await supabase.auth.getUser();
      const uid = userData.user?.id;
      if (!uid) throw new Error("Session expirée");
      const amount = Number(openingAmount);
      if (!Number.isFinite(amount) || amount < 0) throw new Error("Montant invalide");
      const cashierName = await fetchCashierName();
      const { error } = await supabase
        .from("cash_sessions")
        .insert({ user_id: uid, opening_amount: amount, cashier_name: cashierName || null });
      if (error) throw error;
    },
    onSuccess: () => {
      setOpeningAmount("");
      qc.invalidateQueries({ queryKey: ["cash-session"] });
      toast.success("Caisse ouverte");
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const closeSession = useMutation({
    mutationFn: async () => {
      if (!session) throw new Error("Aucune caisse ouverte");
      const counted = countedAmount === "" ? null : Number(countedAmount);
      if (counted !== null && !Number.isFinite(counted)) throw new Error("Montant invalide");
      const expected = Number(session.opening_amount) + (sessionSales?.cash ?? 0);
      const { error } = await supabase
        .from("cash_sessions")
        .update({
          closed_at: new Date().toISOString(),
          closing_amount: expected,
          counted_amount: counted,
        })
        .eq("id", session.id);
      if (error) throw error;
    },
    onSuccess: () => {
      setCountedAmount("");
      setCloseOpen(false);
      setLines([]);
      setDiscountInput("");
      setPayments({});
      qc.invalidateQueries({ queryKey: ["cash-session"] });
      toast.success("Caisse fermée");
    },
    onError: (e) => toast.error(errorMessage(e)),
  });


  const { data: products = [] } = useQuery({
    queryKey: ["products"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("products")
        .select("*")
        .order("name", { ascending: true });
      if (error) throw error;
      return data as Product[];
    },
  });

  // --- Calcul du panier, de la remise et du total à payer ---
  const subtotal = cartTotal(lines);
  const discountValue = Number(discountInput) || 0;
  const discountAmount =
    discountValue > 0
      ? roundMoney(discountType === "percent" ? (subtotal * discountValue) / 100 : discountValue)
      : 0;
  const discountPercentEffective = subtotal > 0 ? (discountAmount / subtotal) * 100 : 0;

  let discountError: string | null = null;
  if (discountAmount > 0) {
    if (discountType === "percent" && discountValue > 100) {
      discountError = "Le pourcentage ne peut pas dépasser 100";
    } else if (discountAmount > subtotal) {
      discountError = "La remise dépasse le total de la vente";
    } else if (discountPercentEffective > discountLimit + 0.001) {
      discountError = `Remise trop élevée : maximum autorisé ${plainNumber(discountLimit)} %`;
    }
  }

  const total = Math.max(roundMoney(subtotal - discountAmount), 0);

  // --- Paiement réparti entre les comptes ---
  const received = accounts.map((a) => ({
    ...a,
    amount: roundMoney(Math.max(Number(payments[a.account_id]) || 0, 0)),
  }));
  const receivedTotal = roundMoney(received.reduce((s, a) => s + a.amount, 0));
  const cashReceived = roundMoney(
    received.filter((a) => a.is_cash).reduce((s, a) => s + a.amount, 0),
  );
  const remaining = roundMoney(total - receivedTotal);
  const change = receivedTotal > total ? roundMoney(receivedTotal - total) : 0;
  const changeError =
    change > cashReceived + 0.001
      ? "La monnaie ne peut être rendue qu'avec la part reçue en espèces"
      : null;
  const paymentCovers = receivedTotal >= total - 0.001;
  const canCheckout =
    lines.length > 0 &&
    accounts.length > 0 &&
    paymentCovers &&
    !changeError &&
    !discountError;

  /** Met sur ce compte ce qu'il reste à payer (en tenant compte des autres comptes) */
  function fillRemaining(accountId: string) {
    const current = Number(payments[accountId]) || 0;
    const others = receivedTotal - current;
    const value = Math.max(roundMoney(total - others), 0);
    setPayments((prev) => ({ ...prev, [accountId]: value > 0 ? String(value) : "" }));
  }

  function addLine(p: Product) {
    const stock = Number(p.stock_qty);
    if (stock < 1) {
      toast.error(`Stock VIDE — « ${p.name} » ne peut pas être vendu`);
      return;
    }
    setLines((prev) => {
      const found = prev.find((l) => l.product.id === p.id);
      if (found) {
        if (found.qty + 1 > stock) {
          toast.error(`Stock insuffisant : ${stock} en stock`);
          return prev;
        }
        return prev.map((l) => (l.product.id === p.id ? { ...l, qty: l.qty + 1 } : l));
      }
      return [...prev, { product: p, qty: 1 }];
    });
  }

  function setQty(id: string, qty: number) {
    setLines((prev) =>
      prev.flatMap((l) => {
        if (l.product.id !== id) return [l];
        if (qty <= 0) return [];
        const stock = Number(l.product.stock_qty);
        if (qty > stock) {
          toast.error(`Stock insuffisant : ${stock} en stock`);
          return [{ ...l, qty: stock }];
        }
        return [{ ...l, qty }];
      }),
    );
  }

  const checkout = useMutation({
    mutationFn: async () => {
      if (lines.length === 0) throw new Error("Le panier est vide");
      if (!session) throw new Error("Ouvrez la caisse avant d'encaisser");
      if (discountError) throw new Error(discountError);
      if (!paymentCovers) throw new Error("Le paiement ne couvre pas le total de la vente");
      if (changeError) throw new Error(changeError);

      const items = lines.map((l) => ({
        product_id: l.product.id,
        quantity: l.qty,
        unit_price: Number(l.product.sale_price),
      }));

      const paymentRows = received.filter((a) => a.amount > 0);
      const hasDiscount = discountAmount > 0;

      const { data, error } = await supabase.rpc("record_sale_fifo", {
        p_items: items,
        p_payments: paymentRows.map((a) => ({ account_id: a.account_id, amount: a.amount })),
        p_customer: customer.trim() || null,
        p_session_id: session.id,
        p_discount_type: hasDiscount ? discountType : null,
        p_discount_value: hasDiscount ? discountValue : 0,
      });
      if (error) throw error;

      const result = data?.[0];
      if (!result) throw new Error("Erreur lors de l'enregistrement de la vente");

      // On affiche sur le ticket les montants calculés par le serveur
      const finalTotal = Number(result.sale_total ?? total);
      const finalDiscount = Number(result.sale_discount ?? discountAmount);

      return {
        ticket_no: result.ticket_no,
        created_at: result.created_at,
        customer: customer.trim(),
        subtotal: roundMoney(finalTotal + finalDiscount),
        discount: finalDiscount,
        discount_label:
          finalDiscount > 0 && discountType === "percent"
            ? `Remise (${plainNumber(discountValue)}%)`
            : "Remise",
        total: finalTotal,
        payments: paymentRows.map((a) => ({ name: a.account_name, amount: a.amount })),
        change_due: Math.max(roundMoney(receivedTotal - finalTotal), 0),
        cashier: result.cashier_name || "",
        lines: lines.map((l) => ({
          name: l.product.name,
          qty: l.qty,
          unit_price: Number(l.product.sale_price),
        })),
      } satisfies ReceiptData;
    },
    onSuccess: (r) => {
      setReceipt(r);
      setLines([]);
      setPayments({});
      setCustomer("");
      setDiscountInput("");
      qc.invalidateQueries({ queryKey: ["products"] });
      qc.invalidateQueries({ queryKey: ["sales"] });
      qc.invalidateQueries({ queryKey: ["cash-session"] });
      toast.success(`Vente #${r.ticket_no} enregistrée`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const filtered = products.filter((p) =>
    `${p.name} ${p.sku ?? ""}`.toLowerCase().includes(search.toLowerCase()),
  );

  if (!sessionLoading && !session) {
    return (
      <AppShell title="Ouverture de caisse" subtitle="Indiquez le fond de caisse pour commencer" allow={["admin", "caisse"]}>
        <Card className="mx-auto max-w-md">
          <CardHeader>
            <CardTitle className="text-base">Fond de caisse</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="opening">Montant d'ouverture (espèces)</Label>
              <Input
                id="opening"
                type="number"
                min="0"
                placeholder="0.00"
                value={openingAmount}
                onChange={(e) => setOpeningAmount(e.target.value)}
              />
            </div>
            <Button
              className="w-full"
              disabled={openingAmount === "" || openSession.isPending}
              onClick={() => openSession.mutate()}
            >
              <LockOpen className="size-4" /> Ouvrir la caisse
            </Button>
          </CardContent>
        </Card>
      </AppShell>
    );
  }

  // Seules les espèces sont physiquement dans le tiroir-caisse
  const cashSales = sessionSales?.cash ?? 0;
  const otherSales = Math.max((sessionSales?.total ?? 0) - cashSales, 0);
  const expectedCash = Number(session?.opening_amount ?? 0) + cashSales;

  return (
    <AppShell title="Caisse" subtitle="Sélectionnez les produits, encaissez et imprimez la fiche" allow={["admin", "caisse"]}>
      {session ? (
        <Card className="no-print mb-6">
          <CardContent className="flex flex-wrap items-center gap-4 py-4 text-sm">
            <div>
              <p className="text-muted-foreground">Fond d'ouverture</p>
              <p className="font-medium text-foreground">
                {formatMoney(Number(session.opening_amount))}
              </p>
            </div>
            <div>
              <p className="text-muted-foreground">Ventes ({sessionSales?.count ?? 0})</p>
              <p className="font-medium text-foreground">{formatMoney(sessionSales?.total ?? 0)}</p>
            </div>
            <div>
              <p className="text-muted-foreground">Espèces attendues en caisse</p>
              <p className="font-semibold text-primary">{formatMoney(expectedCash)}</p>
            </div>
            <div className="ml-auto text-xs text-muted-foreground">
              <p>Ouverte le {formatDate(session.opened_at)}</p>
              {session.cashier_name ? <p>Caissier : {session.cashier_name}</p> : null}
            </div>
            <Button variant="outline" size="sm" onClick={() => setCloseOpen(true)}>
              <Lock className="size-4" /> Fermer la caisse
            </Button>
          </CardContent>
        </Card>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[1fr_380px]">
        <Card className="no-print">
          <CardHeader>
            <CardTitle className="text-base">Produits</CardTitle>
            <Input
              placeholder="Rechercher..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </CardHeader>
          <CardContent>
            {filtered.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">
                Aucun produit. Ajoutez-en dans « Stock ».
              </p>
            ) : (
              <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                {filtered.map((p) => {
                  const empty = Number(p.stock_qty) < 1;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      disabled={empty}
                      onClick={() => addLine(p)}
                      className="rounded-lg border border-border bg-card p-3 text-left transition-colors hover:border-primary hover:bg-primary/5 disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:border-border disabled:hover:bg-card"
                    >
                      <p className="truncate text-sm font-medium text-foreground">{p.name}</p>
                      <p className="text-sm text-primary">{formatMoney(Number(p.sale_price))}</p>
                      {empty ? (
                        <p className="text-xs font-semibold text-destructive">Stock VIDE</p>
                      ) : (
                        <p className="text-xs text-muted-foreground">
                          Stock : {Number(p.stock_qty)}
                        </p>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="no-print h-fit">
          <CardHeader>
            <CardTitle className="text-base">Panier</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {lines.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">Panier vide</p>
            ) : (
              <div className="space-y-2">
                {lines.map((l) => (
                  <div key={l.product.id} className="flex items-center gap-2 text-sm">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium text-foreground">{l.product.name}</p>
                      <p className="text-xs text-muted-foreground">
                        {formatMoney(Number(l.product.sale_price))} × {l.qty}
                      </p>
                    </div>
                    <Button
                      variant="outline"
                      size="icon"
                      className="size-7"
                      onClick={() => setQty(l.product.id, l.qty - 1)}
                    >
                      <Minus className="size-3" />
                    </Button>
                    <Button
                      variant="outline"
                      size="icon"
                      className="size-7"
                      onClick={() => setQty(l.product.id, l.qty + 1)}
                    >
                      <Plus className="size-3" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-7"
                      onClick={() => setQty(l.product.id, 0)}
                    >
                      <Trash2 className="size-3 text-destructive" />
                    </Button>
                  </div>
                ))}
              </div>
            )}

            <div className="space-y-2 border-t border-border pt-4">
              {discountAmount > 0 && !discountError ? (
                <>
                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground">Sous-total</span>
                    <span className="text-foreground">{formatMoney(subtotal)}</span>
                  </div>
                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground">
                      Remise
                      {discountType === "percent" ? ` (${plainNumber(discountValue)}%)` : ""}
                    </span>
                    <span className="text-destructive">-{formatMoney(discountAmount)}</span>
                  </div>
                </>
              ) : null}
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">Total</span>
                <span className="text-lg font-semibold text-foreground">
                  {formatMoney(discountError ? subtotal : total)}
                </span>
              </div>

              {discountLimit > 0 ? (
                <div className="space-y-2">
                  <Label htmlFor="discount">
                    Remise{" "}
                    <span className="text-xs font-normal text-muted-foreground">
                      (maximum {plainNumber(discountLimit)} %)
                    </span>
                  </Label>
                  <div className="flex gap-2">
                    <div className="flex shrink-0 overflow-hidden rounded-md border border-input">
                      <button
                        type="button"
                        onClick={() => setDiscountType("percent")}
                        className={`px-3 text-sm ${
                          discountType === "percent"
                            ? "bg-primary text-primary-foreground"
                            : "bg-background text-foreground"
                        }`}
                      >
                        %
                      </button>
                      <button
                        type="button"
                        onClick={() => setDiscountType("amount")}
                        className={`px-3 text-sm ${
                          discountType === "amount"
                            ? "bg-primary text-primary-foreground"
                            : "bg-background text-foreground"
                        }`}
                      >
                        {CURRENCY}
                      </button>
                    </div>
                    <Input
                      id="discount"
                      type="number"
                      min="0"
                      step="0.01"
                      placeholder={discountType === "percent" ? "Ex: 5" : "Ex: 50"}
                      value={discountInput}
                      onChange={(e) => setDiscountInput(e.target.value)}
                    />
                  </div>
                  {discountError ? (
                    <p className="text-xs text-destructive">{discountError}</p>
                  ) : null}
                </div>
              ) : lines.length > 0 ? (
                <p className="text-xs text-muted-foreground">
                  Remises non autorisées. L'administrateur peut les activer dans « Comptes &
                  accès ».
                </p>
              ) : null}

              <div className="space-y-2">
                <Label htmlFor="client">Client (optionnel)</Label>
                <Input
                  id="client"
                  value={customer}
                  onChange={(e) => setCustomer(e.target.value)}
                />
              </div>

              <div className="space-y-2">
                <Label>Paiement reçu</Label>
                {accounts.length === 0 ? (
                  <p className="text-xs text-destructive">
                    Aucun compte de paiement actif. Demandez à l'administrateur d'en créer un
                    dans « Comptabilité ».
                  </p>
                ) : (
                  accounts.map((a) => (
                    <div key={a.account_id} className="flex items-center gap-2">
                      <span className="w-24 shrink-0 truncate text-sm text-foreground">
                        {a.account_name}
                      </span>
                      <Input
                        type="number"
                        min="0"
                        step="0.01"
                        placeholder="0.00"
                        value={payments[a.account_id] ?? ""}
                        onChange={(e) =>
                          setPayments((prev) => ({ ...prev, [a.account_id]: e.target.value }))
                        }
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={lines.length === 0}
                        onClick={() => fillRemaining(a.account_id)}
                      >
                        Exact
                      </Button>
                    </div>
                  ))
                )}
              </div>

              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">Total reçu</span>
                <span className="font-medium text-foreground">{formatMoney(receivedTotal)}</span>
              </div>
              {lines.length > 0 && remaining > 0.001 ? (
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">Reste à payer</span>
                  <span className="font-semibold text-destructive">{formatMoney(remaining)}</span>
                </div>
              ) : (
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">Monnaie à rendre</span>
                  <span className="font-medium text-foreground">{formatMoney(change)}</span>
                </div>
              )}
              {changeError ? <p className="text-xs text-destructive">{changeError}</p> : null}
            </div>

            <Button
              className="w-full"
              disabled={!canCheckout || checkout.isPending}
              onClick={() => checkout.mutate()}
            >
              Encaisser
            </Button>
          </CardContent>
        </Card>
      </div>

      <Dialog open={closeOpen} onOpenChange={setCloseOpen}>
        <DialogContent className="no-print">
          <DialogHeader>
            <DialogTitle>Fermeture de caisse</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            <div className="flex justify-between">
              <span className="text-muted-foreground">Fond d'ouverture</span>
              <span>{formatMoney(Number(session?.opening_amount ?? 0))}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">Ventes encaissées en espèces</span>
              <span>{formatMoney(cashSales)}</span>
            </div>
            {otherSales > 0 ? (
              <div className="flex justify-between text-xs text-muted-foreground">
                <span>Ventes payées par d'autres modes (hors tiroir-caisse)</span>
                <span>{formatMoney(otherSales)}</span>
              </div>
            ) : null}
            <div className="flex justify-between font-semibold">
              <span>Espèces attendues en caisse</span>
              <span>{formatMoney(expectedCash)}</span>
            </div>
            <div className="space-y-2">
              <Label htmlFor="counted">Montant compté (optionnel)</Label>
              <Input
                id="counted"
                type="number"
                value={countedAmount}
                onChange={(e) => setCountedAmount(e.target.value)}
              />
            </div>
            {countedAmount !== "" ? (
              <div className="flex justify-between">
                <span className="text-muted-foreground">Écart</span>
                <span
                  className={
                    Number(countedAmount) - expectedCash < 0
                      ? "font-medium text-destructive"
                      : "font-medium text-foreground"
                  }
                >
                  {formatMoney(Number(countedAmount) - expectedCash)}
                </span>
              </div>
            ) : null}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCloseOpen(false)}>
              Annuler
            </Button>
            <Button disabled={closeSession.isPending} onClick={() => closeSession.mutate()}>
              <Lock className="size-4" /> Fermer la caisse
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={receipt !== null} onOpenChange={(o) => !o && setReceipt(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="no-print">Fiche de vente</DialogTitle>
          </DialogHeader>
          {receipt ? <Ticket data={receipt} /> : null}
          <DialogFooter className="no-print">
            <Button variant="outline" onClick={() => setReceipt(null)}>
              Fermer
            </Button>
            <Button onClick={() => window.print()}>
              <Printer className="size-4" /> Imprimer
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}
