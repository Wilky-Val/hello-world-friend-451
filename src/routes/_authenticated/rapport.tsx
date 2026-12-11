import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileDown, Printer, RotateCcw } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { AppShell } from "@/components/AppShell";
import { Ticket, type ReceiptData } from "@/components/Ticket";
import { Badge } from "@/components/ui/badge";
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
import { useBusiness } from "@/lib/business";
import { useMembership } from "@/lib/roles";
import {
  CURRENCY,
  errorMessage,
  formatDate,
  formatMoney,
  type AccountBalance,
  type Sale,
  type SaleItem,
  type SalePayment,
  type SaleReturnRecord,
} from "@/lib/pos";

export const Route = createFileRoute("/_authenticated/rapport")({
  head: () => ({
    meta: [
      { title: "Rapport de caisse — Ventes par période — MiniPOS" },
      {
        name: "description",
        content:
          "Générez un rapport PDF des ventes sur la période de votre choix, avec le numéro de chaque fiche et le détail des articles vendus.",
      },
      { property: "og:title", content: "Rapport de caisse — MiniPOS" },
      {
        property: "og:description",
        content: "Rapport PDF des ventes d'une période, fiche par fiche, avec les articles vendus.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: ReportPage,
});

function todayISO() {
  const d = new Date();
  const off = d.getTimezoneOffset();
  return new Date(d.getTime() - off * 60_000).toISOString().slice(0, 10);
}

function firstOfMonthISO() {
  const d = new Date();
  const off = d.getTimezoneOffset();
  const f = new Date(d.getFullYear(), d.getMonth(), 1);
  return new Date(f.getTime() - off * 60_000).toISOString().slice(0, 10);
}

/** Montant ASCII pur : jsPDF (helvetica) rend mal l'espace insécable de fr-FR. */
function pdfMoney(value: number): string {
  const n = Number.isFinite(value) ? value : 0;
  const [int = "0", dec = "00"] = Math.abs(n).toFixed(2).split(".");
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  return `${n < 0 ? "-" : ""}${grouped}.${dec} ${CURRENCY}`;
}

function frDate(iso: string) {
  return new Date(`${iso}T00:00:00`).toLocaleDateString("fr-FR");
}

function roundMoney(n: number): number {
  return Math.round(n * 100) / 100;
}

type SaleFull = Sale & {
  items: SaleItem[];
  payments: SalePayment[];
  returns: SaleReturnRecord[];
};

function discountLabel(s: Sale): string {
  return s.discount_type === "percent" && s.discount_value
    ? `Remise (${Number(s.discount_value)}%)`
    : "Remise";
}

/** Clé qui regroupe les lignes d'un même produit sur une fiche (même règle que dans la base) */
function lineKey(it: { product_id: string | null; product_name: string }): string {
  return it.product_id ?? `n:${it.product_name}`;
}

/** Quantité totale retournée sur une fiche */
function returnedQty(s: SaleFull): number {
  return s.returns.reduce((sum, r) => sum + r.items.reduce((n, i) => n + Number(i.qty), 0), 0);
}

type ReturnLine = {
  key: string;
  name: string;
  sold: number;
  returned: number;
  remaining: number;
  unit_price: number;
};

/** Lignes de la fiche regroupées par produit, avec ce qui reste retournable */
function groupLines(s: SaleFull): ReturnLine[] {
  const map = new Map<string, ReturnLine>();
  for (const it of s.items) {
    const key = lineKey(it);
    const found = map.get(key);
    if (found) {
      found.sold += Number(it.qty);
    } else {
      map.set(key, {
        key,
        name: it.product_name,
        sold: Number(it.qty),
        returned: 0,
        remaining: 0,
        unit_price: Number(it.unit_price),
      });
    }
  }
  for (const r of s.returns) {
    for (const ri of r.items) {
      const line = map.get(ri.group_key);
      if (line) line.returned += Number(ri.qty);
    }
  }
  const lines = Array.from(map.values());
  for (const l of lines) l.remaining = l.sold - l.returned;
  return lines;
}

/** Reconstitue le ticket d'origine d'une fiche pour la réimprimer */
function buildReceipt(s: SaleFull): ReceiptData {
  const grouped = new Map<string, { name: string; qty: number; unit_price: number }>();
  for (const it of s.items) {
    const key = lineKey(it);
    const found = grouped.get(key);
    if (found) found.qty += Number(it.qty);
    else
      grouped.set(key, { name: it.product_name, qty: Number(it.qty), unit_price: Number(it.unit_price) });
  }

  const total = Number(s.total);
  const discount = Number(s.discount_amount ?? 0);
  const change = Number(s.change_due ?? 0);

  // Les paiements enregistrés sont nets de la monnaie : on remet la monnaie sur la ligne espèces
  const payments = s.payments.map((p) => ({
    name: p.account_name,
    amount: Number(p.amount) + (p.is_cash ? change : 0),
  }));
  if (change > 0 && !s.payments.some((p) => p.is_cash)) {
    payments.push({ name: "Espèces", amount: change });
  }

  return {
    ticket_no: s.ticket_no,
    created_at: s.created_at,
    customer: s.customer ?? "",
    subtotal: roundMoney(total + discount),
    discount,
    discount_label: discountLabel(s),
    total,
    payments,
    change_due: change,
    cashier: s.cashier_name ?? "",
    lines: Array.from(grouped.values()),
  };
}

/** Lit une table liée aux fiches, par paquets de 100 fiches (évite les adresses trop longues) */
async function selectBySaleIds<T>(
  table: "sale_items" | "sale_payments" | "sale_returns" | "sale_return_items" | "sale_return_payments",
  columns: string,
  ids: string[],
): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const { data, error } = await supabase
      .from(table as "sale_items")
      .select(columns)
      .in("sale_id", chunk);
    if (error) throw error;
    out.push(...((data ?? []) as unknown as T[]));
  }
  return out;
}

function ReportPage() {
  const [from, setFrom] = useState(firstOfMonthISO());
  const [to, setTo] = useState(todayISO());
  const [cashierFilter, setCashierFilter] = useState<string>("all");
  const { data: business } = useBusiness();
  const { data: membership } = useMembership();
  const [building, setBuilding] = useState(false);
  const [returnSale, setReturnSale] = useState<SaleFull | null>(null);
  const [reprint, setReprint] = useState<SaleFull | null>(null);

  const role = membership?.role;
  const isAdmin = role === "admin";
  const canReprint = role === "admin" || role === "caisse";

  const { data: sales = [], isLoading } = useQuery({
    queryKey: ["report-sales", from, to],
    queryFn: async (): Promise<SaleFull[]> => {
      const start = new Date(`${from}T00:00:00`);
      const end = new Date(new Date(`${to}T00:00:00`).getTime() + 24 * 60 * 60 * 1000);
      const { data: rows, error } = await supabase
        .from("sales")
        .select("*")
        .gte("created_at", start.toISOString())
        .lt("created_at", end.toISOString())
        .order("ticket_no", { ascending: true });
      if (error) throw error;
      const list = (rows ?? []) as Sale[];
      if (list.length === 0) return [];
      const ids = list.map((s) => s.id);

      const [items, pays, rets, retItems, retPays] = await Promise.all([
        selectBySaleIds<SaleItem>("sale_items", "*", ids),
        selectBySaleIds<SalePayment>("sale_payments", "sale_id, account_name, amount, is_cash", ids),
        selectBySaleIds<Omit<SaleReturnRecord, "items" | "refunds">>(
          "sale_returns",
          "id, sale_id, refund_total, reason, restocked, is_full, performed_by_name, created_at",
          ids,
        ),
        selectBySaleIds<{ return_id: string; group_key: string; product_name: string; qty: number }>(
          "sale_return_items",
          "return_id, group_key, product_name, qty",
          ids,
        ),
        selectBySaleIds<{ return_id: string; account_name: string; amount: number }>(
          "sale_return_payments",
          "return_id, account_name, amount",
          ids,
        ),
      ]);

      const itemsBySale = new Map<string, SaleItem[]>();
      for (const it of items) {
        const arr = itemsBySale.get(it.sale_id) ?? [];
        arr.push(it);
        itemsBySale.set(it.sale_id, arr);
      }
      const paysBySale = new Map<string, SalePayment[]>();
      for (const p of pays) {
        const arr = paysBySale.get(p.sale_id) ?? [];
        arr.push(p);
        paysBySale.set(p.sale_id, arr);
      }
      const itemsByReturn = new Map<string, SaleReturnRecord["items"]>();
      for (const ri of retItems) {
        const arr = itemsByReturn.get(ri.return_id) ?? [];
        arr.push({ group_key: ri.group_key, product_name: ri.product_name, qty: ri.qty });
        itemsByReturn.set(ri.return_id, arr);
      }
      const refundsByReturn = new Map<string, SaleReturnRecord["refunds"]>();
      for (const rp of retPays) {
        const arr = refundsByReturn.get(rp.return_id) ?? [];
        arr.push({ account_name: rp.account_name, amount: rp.amount });
        refundsByReturn.set(rp.return_id, arr);
      }
      const returnsBySale = new Map<string, SaleReturnRecord[]>();
      for (const r of rets) {
        const arr = returnsBySale.get(r.sale_id) ?? [];
        arr.push({
          ...r,
          items: itemsByReturn.get(r.id) ?? [],
          refunds: refundsByReturn.get(r.id) ?? [],
        });
        returnsBySale.set(r.sale_id, arr);
      }
      for (const arr of returnsBySale.values()) {
        arr.sort((a, b) => a.created_at.localeCompare(b.created_at));
      }

      return list.map((s) => ({
        ...s,
        items: itemsBySale.get(s.id) ?? [],
        payments: paysBySale.get(s.id) ?? [],
        returns: returnsBySale.get(s.id) ?? [],
      }));
    },
  });

  const cashiers = Array.from(
    new Set(sales.map((s) => s.cashier_name).filter((n): n is string => Boolean(n))),
  ).sort();

  const filteredSales =
    cashierFilter === "all" ? sales : sales.filter((s) => s.cashier_name === cashierFilter);
  const liveSales = filteredSales.filter((s) => s.status !== "cancelled");

  // Montants NETS des retours : une fiche annulée compte pour 0
  const netTotal = (s: Sale) => Number(s.total) - Number(s.returned_amount ?? 0);
  const netCost = (s: Sale) => Number(s.cost_total) - Number(s.returned_cost ?? 0);

  const total = filteredSales.reduce((sum, s) => sum + netTotal(s), 0);
  const cost = filteredSales.reduce((sum, s) => sum + netCost(s), 0);
  const discounts = liveSales.reduce((sum, s) => sum + Number(s.discount_amount ?? 0), 0);
  const articles = filteredSales.reduce(
    (sum, s) => sum + s.items.reduce((n, i) => n + Number(i.qty), 0) - returnedQty(s),
    0,
  );

  // Total encaissé par mode de paiement sur la période, remboursements déduits
  const byMethodMap = new Map<string, number>();
  for (const s of filteredSales) {
    for (const p of s.payments) {
      byMethodMap.set(p.account_name, (byMethodMap.get(p.account_name) ?? 0) + Number(p.amount));
    }
    for (const r of s.returns) {
      for (const rf of r.refunds) {
        byMethodMap.set(rf.account_name, (byMethodMap.get(rf.account_name) ?? 0) - Number(rf.amount));
      }
    }
  }
  const byMethod = Array.from(byMethodMap.entries())
    .filter(([, v]) => Math.abs(v) > 0.005)
    .sort((a, b) => b[1] - a[1]);

  function paymentsText(s: SaleFull, money: (n: number) => string): string {
    return s.payments.map((p) => `${p.account_name} ${money(Number(p.amount))}`).join(" + ");
  }

  function statusSuffixPdf(s: Sale): string {
    if (s.status === "cancelled") return " (ANNULEE)";
    if (s.status === "partial_return") return " (RETOUR PARTIEL)";
    return "";
  }

  async function generatePdf() {
    if (filteredSales.length === 0) {
      toast.error("Aucune vente pour cette période");
      return;
    }
    setBuilding(true);
    try {
      const { jsPDF } = await import("jspdf");
      const doc = new jsPDF({ unit: "pt", format: "a4" });
      const pageW = doc.internal.pageSize.getWidth();
      const pageH = doc.internal.pageSize.getHeight();
      const left = 40;
      const right = pageW - left;
      const midLeft = left + (right - left) / 2;
      let y = 48;

      const shop = business?.profile?.name?.trim() || "MiniPOS";
      doc.setFont("helvetica", "bold");
      doc.setFontSize(15);
      doc.text(shop, pageW / 2, y, { align: "center" });
      y += 16;
      doc.setFont("helvetica", "normal");
      doc.setFontSize(9);
      if (business?.profile?.address) {
        doc.text(business.profile.address, pageW / 2, y, { align: "center", maxWidth: right - left });
        y += 12;
      }
      if (business?.profile?.phone) {
        doc.text(`Tel : ${business.profile.phone}`, pageW / 2, y, { align: "center" });
        y += 12;
      }
      y += 8;
      doc.setFont("helvetica", "bold");
      doc.setFontSize(12);
      const titre =
        from === to
          ? `Rapport de caisse du ${frDate(from)}`
          : `Rapport de caisse du ${frDate(from)} au ${frDate(to)}`;
      doc.text(titre, pageW / 2, y, { align: "center" });
      y += 22;

      // Résumé : deux colonnes bien séparées, une ligne par valeur
      doc.setFont("helvetica", "normal");
      doc.setFontSize(10);
      doc.text(`Nombre de fiches : ${liveSales.length}`, left, y);
      doc.text(`Articles vendus : ${articles}`, midLeft, y);
      y += 15;
      doc.text(`Total des ventes (net des retours) : ${pdfMoney(total)}`, left, y);
      if (discounts > 0) {
        doc.text(`Remises accordees : ${pdfMoney(discounts)}`, midLeft, y);
      }
      y += 15;
      doc.text(`Benefice brut : ${pdfMoney(total - cost)}`, left, y);
      if (byMethod.length > 0) {
        y += 15;
        const methodsText = `Par mode de paiement : ${byMethod
          .map(([name, value]) => `${name} ${pdfMoney(value)}`)
          .join("  |  ")}`;
        const wrapped = doc.splitTextToSize(methodsText, right - left) as string[];
        doc.text(wrapped, left, y);
        y += (wrapped.length - 1) * 12;
      }
      y += 12;
      doc.setDrawColor(150);
      doc.line(left, y, right, y);
      y += 20;

      const ensure = (needed: number) => {
        if (y + needed > pageH - 50) {
          doc.addPage();
          y = 48;
        }
      };

      const colQty = left + 280;
      const colPu = left + 380;

      for (const s of filteredSales) {
        ensure(70);
        doc.setFont("helvetica", "bold");
        doc.setFontSize(11);
        doc.text(`Fiche #${s.ticket_no}${statusSuffixPdf(s)}`, left, y);
        doc.text(pdfMoney(netTotal(s)), right, y, { align: "right" });
        y += 14;
        doc.setFont("helvetica", "normal");
        doc.setFontSize(9);
        doc.text(
          `${formatDate(s.created_at)}${s.customer ? ` - Client : ${s.customer}` : ""}${s.cashier_name ? ` - Caisse : ${s.cashier_name}` : ""}`,
          left,
          y,
        );
        y += 12;
        if (s.payments.length > 0) {
          const payText = doc.splitTextToSize(
            `Paiement : ${paymentsText(s, pdfMoney)}`,
            right - left,
          ) as string[];
          doc.text(payText, left, y);
          y += payText.length * 12;
        }
        y += 3;

        doc.setFont("helvetica", "bold");
        doc.text("Article", left + 10, y);
        doc.text("Qte", colQty, y, { align: "right" });
        doc.text("P.U.", colPu, y, { align: "right" });
        doc.text("Montant", right, y, { align: "right" });
        y += 12;
        doc.setFont("helvetica", "normal");

        for (const it of s.items) {
          ensure(20);
          const name = doc.splitTextToSize(it.product_name, 240)[0] as string;
          doc.text(name, left + 10, y);
          doc.text(String(Number(it.qty)), colQty, y, { align: "right" });
          doc.text(pdfMoney(Number(it.unit_price)), colPu, y, { align: "right" });
          doc.text(pdfMoney(Number(it.qty) * Number(it.unit_price)), right, y, {
            align: "right",
          });
          y += 13;
        }

        if (Number(s.discount_amount ?? 0) > 0) {
          ensure(20);
          doc.setFont("helvetica", "bold");
          doc.text(discountLabel(s), left + 10, y);
          doc.text(`-${pdfMoney(Number(s.discount_amount))}`, right, y, { align: "right" });
          doc.setFont("helvetica", "normal");
          y += 13;
        }

        for (const r of s.returns) {
          const refundsTxt =
            r.refunds.length > 0
              ? ` (${r.refunds.map((x) => `${x.account_name} ${pdfMoney(Number(x.amount))}`).join(" + ")})`
              : "";
          const line =
            `${r.is_full ? "Annulation" : "Retour"} du ${new Date(r.created_at).toLocaleDateString("fr-FR")} : ` +
            `${r.items.map((i) => `${Number(i.qty)} x ${i.product_name}`).join(", ")}` +
            ` - Rembourse -${pdfMoney(Number(r.refund_total))}${refundsTxt}` +
            `${r.reason ? ` - Motif : ${r.reason}` : ""}`;
          const wrapped = doc.splitTextToSize(line, right - left - 10) as string[];
          ensure(wrapped.length * 12 + 4);
          doc.setFont("helvetica", "bold");
          doc.text(wrapped, left + 10, y);
          doc.setFont("helvetica", "normal");
          y += wrapped.length * 12 + 2;
        }

        y += 6;
        doc.setDrawColor(210);
        doc.line(left, y, right, y);
        y += 18;
      }

      ensure(40);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(12);
      doc.text(`TOTAL DE LA PERIODE : ${pdfMoney(total)}`, right, y, { align: "right" });

      doc.save(`rapport-ventes-${from}_${to}.pdf`);
      toast.success("Rapport PDF généré");
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBuilding(false);
    }
  }

  return (
    <AppShell
      title="Rapport de caisse"
      subtitle="Ventes d'une période, fiche par fiche, exportables en PDF"
      allow={["admin", "caisse", "comptabilite"]}
    >
      <Card className="mb-6">
        <CardContent className="flex flex-wrap items-end gap-4 py-4">
          <div className="space-y-2">
            <Label htmlFor="from">Du</Label>
            <Input
              id="from"
              type="date"
              value={from}
              max={to}
              onChange={(e) => setFrom(e.target.value)}
              className="w-44"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="to">Au</Label>
            <Input
              id="to"
              type="date"
              value={to}
              min={from}
              onChange={(e) => setTo(e.target.value)}
              className="w-44"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="cashier">Caisse</Label>
            <select
              id="cashier"
              value={cashierFilter}
              onChange={(e) => setCashierFilter(e.target.value)}
              className="h-10 w-44 rounded-md border border-input bg-background px-3 text-sm"
            >
              <option value="all">Toutes les caisses</option>
              {cashiers.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
          <div className="text-sm">
            <p className="text-muted-foreground">Fiches</p>
            <p className="font-semibold text-foreground">{liveSales.length}</p>
          </div>
          <div className="text-sm">
            <p className="text-muted-foreground">Articles vendus</p>
            <p className="font-semibold text-foreground">{articles}</p>
          </div>
          {discounts > 0 ? (
            <div className="text-sm">
              <p className="text-muted-foreground">Remises accordées</p>
              <p className="font-semibold text-destructive">{formatMoney(discounts)}</p>
            </div>
          ) : null}
          <div className="text-sm">
            <p className="text-muted-foreground">Total net</p>
            <p className="font-semibold text-primary">{formatMoney(total)}</p>
          </div>
          <Button className="ml-auto" disabled={building || isLoading} onClick={generatePdf}>
            <FileDown className="size-4" /> Générer le PDF
          </Button>
        </CardContent>
      </Card>

      {byMethod.length > 0 ? (
        <div className="mb-6 flex flex-wrap gap-x-6 gap-y-1 text-sm">
          <span className="text-muted-foreground">Par mode de paiement :</span>
          {byMethod.map(([name, value]) => (
            <span key={name} className="text-foreground">
              {name} <span className="font-semibold">{formatMoney(value)}</span>
            </span>
          ))}
        </div>
      ) : null}

      {isLoading ? (
        <p className="text-sm text-muted-foreground">Chargement...</p>
      ) : filteredSales.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center text-sm text-muted-foreground">
            Aucune vente pour cette période.
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-4">
          {filteredSales.map((s) => {
            const cancelled = s.status === "cancelled";
            return (
              <Card key={s.id} className={cancelled ? "opacity-80" : undefined}>
                <CardHeader className="flex-row items-center justify-between gap-2 pb-2">
                  <div>
                    <CardTitle className="flex items-center gap-2 text-base">
                      Fiche #{s.ticket_no}
                      {cancelled ? <Badge variant="destructive">Annulée</Badge> : null}
                      {s.status === "partial_return" ? (
                        <Badge variant="secondary">Retour partiel</Badge>
                      ) : null}
                    </CardTitle>
                    <p className="text-xs text-muted-foreground">
                      {formatDate(s.created_at)}
                      {s.customer ? ` — ${s.customer}` : ""}
                      {s.cashier_name ? ` — ${s.cashier_name}` : ""}
                    </p>
                    {s.payments.length > 0 ? (
                      <p className="text-xs text-muted-foreground">
                        Paiement : {paymentsText(s, formatMoney)}
                      </p>
                    ) : null}
                  </div>
                  <div className="text-right">
                    <p className="font-semibold text-primary">{formatMoney(netTotal(s))}</p>
                    {Number(s.returned_amount ?? 0) > 0 ? (
                      <p className="text-xs text-muted-foreground">
                        initial {formatMoney(Number(s.total))}
                      </p>
                    ) : null}
                  </div>
                </CardHeader>
                <CardContent>
                  <div className="space-y-1 text-sm">
                    {s.items.map((it) => (
                      <div key={it.id} className="flex justify-between gap-2">
                        <span className="min-w-0 truncate text-foreground">
                          {Number(it.qty)} × {it.product_name}
                        </span>
                        <span className="text-muted-foreground">
                          {formatMoney(Number(it.qty) * Number(it.unit_price))}
                        </span>
                      </div>
                    ))}
                    {Number(s.discount_amount ?? 0) > 0 ? (
                      <div className="flex justify-between gap-2 border-t border-border pt-1 font-medium">
                        <span className="text-foreground">{discountLabel(s)}</span>
                        <span className="text-destructive">
                          -{formatMoney(Number(s.discount_amount))}
                        </span>
                      </div>
                    ) : null}
                  </div>

                  {s.returns.map((r) => (
                    <div key={r.id} className="mt-3 space-y-0.5 rounded-md bg-muted/50 p-2 text-xs">
                      <p className="font-medium text-foreground">
                        {r.is_full ? "Annulation" : "Retour"} du {formatDate(r.created_at)}
                        {r.performed_by_name ? ` — ${r.performed_by_name}` : ""}
                      </p>
                      <p className="text-muted-foreground">
                        {r.items.map((i) => `${Number(i.qty)} × ${i.product_name}`).join(", ")}
                      </p>
                      <p className="text-muted-foreground">
                        Remboursé -{formatMoney(Number(r.refund_total))}
                        {r.refunds.length > 0
                          ? ` (${r.refunds
                              .map((x) => `${x.account_name} ${formatMoney(Number(x.amount))}`)
                              .join(" + ")})`
                          : ""}
                        {!r.restocked ? " — non remis en stock" : ""}
                      </p>
                      {r.reason ? <p className="text-muted-foreground">Motif : {r.reason}</p> : null}
                    </div>
                  ))}

                  {canReprint || (isAdmin && !cancelled) ? (
                    <div className="mt-3 flex flex-wrap gap-2">
                      {canReprint ? (
                        <Button variant="outline" size="sm" onClick={() => setReprint(s)}>
                          <Printer className="size-4" /> Réimprimer
                        </Button>
                      ) : null}
                      {isAdmin && !cancelled ? (
                        <Button variant="outline" size="sm" onClick={() => setReturnSale(s)}>
                          <RotateCcw className="size-4" /> Retour / Annuler
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {/* Réimpression d'un ticket */}
      <Dialog open={reprint !== null} onOpenChange={(o) => !o && setReprint(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="no-print">Réimprimer la fiche #{reprint?.ticket_no}</DialogTitle>
          </DialogHeader>
          {reprint ? (
            <Ticket
              data={buildReceipt(reprint)}
              duplicate
              cancelled={reprint.status === "cancelled"}
              returnedAmount={Number(reprint.returned_amount ?? 0)}
            />
          ) : null}
          <DialogFooter className="no-print">
            <Button variant="outline" onClick={() => setReprint(null)}>
              Fermer
            </Button>
            <Button onClick={() => window.print()}>
              <Printer className="size-4" /> Imprimer
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Retour partiel ou annulation (administrateur) */}
      {returnSale ? (
        <ReturnDialog key={returnSale.id} sale={returnSale} onClose={() => setReturnSale(null)} />
      ) : null}
    </AppShell>
  );
}

function ReturnDialog({ sale, onClose }: { sale: SaleFull; onClose: () => void }) {
  const qc = useQueryClient();
  const lines = groupLines(sale);

  const [qty, setQty] = useState<Record<string, string>>({});
  const [restock, setRestock] = useState(true);
  const [reason, setReason] = useState("");
  const [refunds, setRefunds] = useState<Record<string, string>>({});

  const { data: accounts = [] } = useQuery({
    queryKey: ["account-balances"],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("account_balances");
      if (error) throw error;
      return (data ?? []) as AccountBalance[];
    },
  });
  const activeAccounts = accounts.filter((a) => a.active);

  function setLineQty(key: string, remaining: number, raw: string) {
    const n = Math.floor(Number(raw));
    const value = !Number.isFinite(n) || n <= 0 ? "" : String(Math.min(n, remaining));
    setQty((prev) => ({ ...prev, [key]: value }));
  }

  function cancelAll() {
    const all: Record<string, string> = {};
    for (const l of lines) if (l.remaining > 0) all[l.key] = String(l.remaining);
    setQty(all);
  }

  const picked = lines.map((l) => ({
    ...l,
    take: Math.min(Math.max(Math.floor(Number(qty[l.key]) || 0), 0), l.remaining),
  }));
  const totalRemaining = lines.reduce((s, l) => s + l.remaining, 0);
  const totalTake = picked.reduce((s, l) => s + l.take, 0);
  const gross = picked.reduce((s, l) => s + l.take * l.unit_price, 0);

  // Même calcul que dans la base : la remise de la vente est répercutée proportionnellement
  const total = Number(sale.total);
  const discount = Number(sale.discount_amount ?? 0);
  const subtotal = total + discount;
  const ratio = subtotal > 0 ? total / subtotal : 1;
  const remainingValue = roundMoney(total - Number(sale.returned_amount ?? 0));
  const isFull = totalTake > 0 && totalTake >= totalRemaining;
  const refundTotal =
    totalTake === 0 ? 0 : isFull ? remainingValue : Math.min(roundMoney(gross * ratio), remainingValue);

  const refundedSum = roundMoney(
    activeAccounts.reduce((s, a) => s + (Number(refunds[a.account_id]) || 0), 0),
  );
  const toAllocate = roundMoney(refundTotal - refundedSum);
  const canSubmit = totalTake > 0 && Math.abs(toAllocate) < 0.005;

  function fillRefund(accountId: string) {
    const current = Number(refunds[accountId]) || 0;
    const others = refundedSum - current;
    const value = Math.max(roundMoney(refundTotal - others), 0);
    setRefunds((prev) => ({ ...prev, [accountId]: value > 0 ? String(value) : "" }));
  }

  const submit = useMutation({
    mutationFn: async () => {
      const items = picked.filter((l) => l.take > 0).map((l) => ({ key: l.key, qty: l.take }));
      const refundRows = activeAccounts
        .map((a) => ({
          account_id: a.account_id,
          amount: roundMoney(Number(refunds[a.account_id]) || 0),
        }))
        .filter((r) => r.amount > 0);

      const { error } = await supabase.rpc("return_sale", {
        p_sale_id: sale.id,
        p_items: items,
        p_refunds: refundRows,
        p_restock: restock,
        p_reason: reason.trim() || null,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      for (const key of ["report-sales", "sales", "products", "account-balances", "cash-session"]) {
        qc.invalidateQueries({ queryKey: [key] });
      }
      toast.success(isFull ? `Fiche #${sale.ticket_no} annulée` : "Retour enregistré");
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Retour — Fiche #{sale.ticket_no}</DialogTitle>
        </DialogHeader>

        <div className="space-y-4 text-sm">
          <div className="flex items-center justify-between gap-2">
            <p className="text-muted-foreground">Quantités à retourner</p>
            <Button type="button" variant="outline" size="sm" onClick={cancelAll}>
              Annuler toute la fiche
            </Button>
          </div>

          <div className="space-y-2">
            {lines.map((l) => (
              <div key={l.key} className="flex items-center gap-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium text-foreground">{l.name}</p>
                  <p className="text-xs text-muted-foreground">
                    Vendu : {l.sold}
                    {l.returned > 0 ? ` · déjà retourné : ${l.returned}` : ""} ·{" "}
                    {formatMoney(l.unit_price)}
                  </p>
                </div>
                <Input
                  type="number"
                  min="0"
                  max={l.remaining}
                  step="1"
                  placeholder="0"
                  className="w-20"
                  disabled={l.remaining === 0}
                  value={qty[l.key] ?? ""}
                  onChange={(e) => setLineQty(l.key, l.remaining, e.target.value)}
                />
              </div>
            ))}
          </div>

          <label className="flex items-center gap-2 text-foreground">
            <input
              type="checkbox"
              className="size-4 accent-primary"
              checked={restock}
              onChange={(e) => setRestock(e.target.checked)}
            />
            Remettre les articles en stock
          </label>
          {!restock ? (
            <p className="text-xs text-muted-foreground">
              Les articles sont considérés comme perdus (défectueux...) : leur coût reste compté
              dans la comptabilité.
            </p>
          ) : null}

          <div className="space-y-2">
            <Label htmlFor="return-reason">Motif (optionnel)</Label>
            <Input
              id="return-reason"
              value={reason}
              maxLength={200}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Article défectueux, erreur de prix..."
            />
          </div>

          <div className="space-y-2 rounded-md border border-border p-3">
            <div className="flex justify-between font-semibold">
              <span className="text-foreground">Montant à rembourser</span>
              <span className="text-foreground">{formatMoney(refundTotal)}</span>
            </div>
            {discount > 0 && totalTake > 0 ? (
              <p className="text-xs text-muted-foreground">
                La remise accordée sur cette vente est répercutée sur le remboursement.
              </p>
            ) : null}

            {refundTotal > 0 ? (
              <div className="space-y-2 pt-1">
                <p className="text-muted-foreground">Rembourser depuis le compte :</p>
                {activeAccounts.map((a) => (
                  <div key={a.account_id} className="flex items-center gap-2">
                    <div className="w-32 shrink-0">
                      <p className="truncate text-foreground">{a.name}</p>
                      <p className="text-xs text-muted-foreground">
                        solde {formatMoney(Number(a.balance))}
                      </p>
                    </div>
                    <Input
                      type="number"
                      min="0"
                      step="0.01"
                      placeholder="0.00"
                      value={refunds[a.account_id] ?? ""}
                      onChange={(e) =>
                        setRefunds((prev) => ({ ...prev, [a.account_id]: e.target.value }))
                      }
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => fillRefund(a.account_id)}
                    >
                      Exact
                    </Button>
                  </div>
                ))}
                {Math.abs(toAllocate) >= 0.005 ? (
                  <p className="text-xs text-destructive">
                    {toAllocate > 0
                      ? `Il reste ${formatMoney(toAllocate)} à répartir sur les comptes.`
                      : `Vous dépassez le montant à rembourser de ${formatMoney(-toAllocate)}.`}
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Fermer
          </Button>
          <Button disabled={!canSubmit || submit.isPending} onClick={() => submit.mutate()}>
            {isFull ? "Annuler la fiche" : "Valider le retour"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
