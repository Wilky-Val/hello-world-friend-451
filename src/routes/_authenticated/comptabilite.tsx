import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRightLeft, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { AppShell } from "@/components/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { supabase } from "@/integrations/supabase/client";
import { useMembership } from "@/lib/roles";
import {
  errorMessage,
  formatDate,
  formatMoney,
  type AccountBalance,
  type AccountTransfer,
  type Expense,
  type Sale,
} from "@/lib/pos";

export const Route = createFileRoute("/_authenticated/comptabilite")({
  head: () => ({
    meta: [
      { title: "Comptabilité — Dépenses et bénéfice — MiniPOS" },
      {
        name: "description",
        content:
          "Suivez vos comptes de paiement, vos dépenses, le coût d'achat des produits vendus, le chiffre d'affaires et le bénéfice net.",
      },
      { property: "og:title", content: "Comptabilité — MiniPOS" },
      {
        property: "og:description",
        content: "Comptes de paiement, dépenses, prix d'achat des produits vendus et bénéfice net.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: AccountingPage,
});

function AccountingPage() {
  const qc = useQueryClient();
  const { data: membership } = useMembership();
  const isAdmin = membership?.role === "admin";

  // Formulaire de dépense
  const [label, setLabel] = useState("");
  const [category, setCategory] = useState("general");
  const [amount, setAmount] = useState("");
  const [expenseAccountId, setExpenseAccountId] = useState("");

  // Création / modification de comptes (administrateur)
  const [newName, setNewName] = useState("");
  const [newOpening, setNewOpening] = useState("");
  const [editing, setEditing] = useState<AccountBalance | null>(null);
  const [editName, setEditName] = useState("");
  const [editOpening, setEditOpening] = useState("");

  // Transfert entre comptes (administrateur)
  const [fromId, setFromId] = useState("");
  const [toId, setToId] = useState("");
  const [transferAmount, setTransferAmount] = useState("");
  const [transferNote, setTransferNote] = useState("");

  const { data: sales = [] } = useQuery({
    queryKey: ["sales"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("sales")
        .select("*")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data as Sale[];
    },
  });

  const { data: expenses = [] } = useQuery({
    queryKey: ["expenses"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("expenses")
        .select("*")
        .order("spent_at", { ascending: false });
      if (error) throw error;
      return data as Expense[];
    },
  });

  const { data: accounts = [], error: accountsError } = useQuery({
    queryKey: ["account-balances"],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("account_balances");
      if (error) throw error;
      return (data ?? []) as AccountBalance[];
    },
  });

  const { data: transfers = [] } = useQuery({
    queryKey: ["account-transfers"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("account_transfers")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(10);
      if (error) throw error;
      return data as AccountTransfer[];
    },
  });

  const refreshAccounts = () => {
    qc.invalidateQueries({ queryKey: ["account-balances"] });
    qc.invalidateQueries({ queryKey: ["account-transfers"] });
    qc.invalidateQueries({ queryKey: ["sale-accounts"] });
  };

  const activeAccounts = accounts.filter((a) => a.active);
  const accountName = (id: string | null) =>
    id ? (accounts.find((a) => a.account_id === id)?.name ?? "—") : "—";

  // Compte payeur par défaut : les espèces, sinon le premier compte actif
  const effectiveExpenseAccount =
    expenseAccountId ||
    activeAccounts.find((a) => a.is_cash)?.account_id ||
    activeAccounts[0]?.account_id ||
    "";

  const addExpense = useMutation({
    mutationFn: async () => {
      const { data: userData } = await supabase.auth.getUser();
      const uid = userData.user?.id;
      if (!uid) throw new Error("Session expirée");
      if (!effectiveExpenseAccount) throw new Error("Choisissez le compte qui paie la dépense");
      const { error } = await supabase.from("expenses").insert({
        user_id: uid,
        label: label.trim(),
        category: category.trim() || "general",
        amount: Number(amount) || 0,
        account_id: effectiveExpenseAccount,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["expenses"] });
      refreshAccounts();
      setLabel("");
      setAmount("");
      toast.success("Dépense enregistrée");
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const removeExpense = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("expenses").delete().eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["expenses"] });
      refreshAccounts();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const createAccount = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.from("payment_accounts").insert({
        name: newName.trim(),
        opening_balance: Number(newOpening) || 0,
      });
      if (error) {
        if (error.code === "23505") throw new Error("Un compte porte déjà ce nom");
        throw error;
      }
    },
    onSuccess: () => {
      refreshAccounts();
      setNewName("");
      setNewOpening("");
      toast.success("Compte créé");
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const saveAccount = useMutation({
    mutationFn: async () => {
      if (!editing) return;
      const { error } = await supabase
        .from("payment_accounts")
        .update({ name: editName.trim(), opening_balance: Number(editOpening) || 0 })
        .eq("id", editing.account_id);
      if (error) {
        if (error.code === "23505") throw new Error("Un compte porte déjà ce nom");
        throw error;
      }
    },
    onSuccess: () => {
      refreshAccounts();
      setEditing(null);
      toast.success("Compte modifié");
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const toggleAccount = useMutation({
    mutationFn: async (a: AccountBalance) => {
      const { error } = await supabase
        .from("payment_accounts")
        .update({ active: !a.active })
        .eq("id", a.account_id);
      if (error) throw error;
    },
    onSuccess: () => refreshAccounts(),
    onError: (e) => toast.error(errorMessage(e)),
  });

  const transfer = useMutation({
    mutationFn: async () => {
      const value = Number(transferAmount);
      if (!fromId || !toId) throw new Error("Choisissez les deux comptes");
      if (!Number.isFinite(value) || value <= 0) throw new Error("Montant invalide");
      const { error } = await supabase.rpc("transfer_between_accounts", {
        p_from: fromId,
        p_to: toId,
        p_amount: value,
        p_note: transferNote.trim() || null,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      refreshAccounts();
      setTransferAmount("");
      setTransferNote("");
      toast.success("Transfert enregistré");
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  // Net des retours : une fiche annulée compte pour 0, un retour partiel réduit le montant
  const revenue = sales.reduce((s, x) => s + Number(x.total) - Number(x.returned_amount ?? 0), 0);
  const cogs = sales.reduce((s, x) => s + Number(x.cost_total) - Number(x.returned_cost ?? 0), 0);
  const grossProfit = revenue - cogs;
  const totalExpenses = expenses.reduce((s, x) => s + Number(x.amount), 0);
  const netProfit = grossProfit - totalExpenses;
  const totalAccounts = accounts.reduce((s, a) => s + Number(a.balance), 0);

  const stats = [
    { label: "Chiffre d'affaires", value: revenue },
    { label: "Prix d'achat des produits vendus", value: cogs },
    { label: "Bénéfice brut", value: grossProfit },
    { label: "Dépenses", value: totalExpenses },
    { label: "Bénéfice net", value: netProfit, highlight: true },
  ];

  return (
    <AppShell title="Comptabilité" subtitle="Comptes, dépenses, coût d'achat et bénéfice" allow={["admin", "comptabilite"]}>
      <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {stats.map((s) => (
          <Card key={s.label} className={s.highlight ? "border-primary/40 bg-primary/5" : undefined}>
            <CardContent className="pt-6">
              <p className="text-xs text-muted-foreground">{s.label}</p>
              <p
                className={`mt-1 text-lg font-semibold ${
                  s.highlight
                    ? s.value >= 0
                      ? "text-primary"
                      : "text-destructive"
                    : "text-foreground"
                }`}
              >
                {formatMoney(s.value)}
              </p>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Comptes de paiement et leurs soldes */}
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <h2 className="text-base font-semibold text-foreground">Comptes de paiement</h2>
        <p className="text-sm text-muted-foreground">
          Total des comptes :{" "}
          <span className="font-semibold text-foreground">{formatMoney(totalAccounts)}</span>
        </p>
      </div>
      {accountsError ? (
        <p className="mb-4 text-sm text-destructive">{errorMessage(accountsError)}</p>
      ) : null}
      <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {accounts.map((a) => (
          <Card key={a.account_id} className={a.active ? undefined : "opacity-60"}>
            <CardContent className="space-y-1 pt-6">
              <div className="flex items-start justify-between gap-2">
                <p className="truncate text-sm font-medium text-foreground">{a.name}</p>
                {!a.active ? <Badge variant="secondary">Désactivé</Badge> : null}
              </div>
              <p
                className={`text-lg font-semibold ${
                  Number(a.balance) < 0 ? "text-destructive" : "text-primary"
                }`}
              >
                {formatMoney(Number(a.balance))}
              </p>
              <p className="text-xs text-muted-foreground">
                Solde de départ : {formatMoney(Number(a.opening_balance))}
              </p>
              {isAdmin ? (
                <div className="flex gap-1 pt-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setEditing(a);
                      setEditName(a.name);
                      setEditOpening(String(a.opening_balance));
                    }}
                  >
                    <Pencil className="size-3" /> Modifier
                  </Button>
                  {!a.is_cash ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={toggleAccount.isPending}
                      onClick={() => toggleAccount.mutate(a)}
                    >
                      {a.active ? "Désactiver" : "Réactiver"}
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </CardContent>
          </Card>
        ))}
        {accounts.length === 0 && !accountsError ? (
          <p className="text-sm text-muted-foreground">Aucun compte pour le moment.</p>
        ) : null}
      </div>

      <div className="grid gap-6 lg:grid-cols-[380px_1fr]">
        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Nouvelle dépense</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="label">Libellé</Label>
                <Input
                  id="label"
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder="Loyer, transport, électricité..."
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="category">Catégorie</Label>
                <Input
                  id="category"
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="amount">Montant</Label>
                <Input
                  id="amount"
                  type="number"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  placeholder="0.00"
                />
              </div>
              <div className="space-y-2">
                <Label>Payée depuis le compte</Label>
                <Select value={effectiveExpenseAccount} onValueChange={setExpenseAccountId}>
                  <SelectTrigger>
                    <SelectValue placeholder="Choisir un compte" />
                  </SelectTrigger>
                  <SelectContent>
                    {activeAccounts.map((a) => (
                      <SelectItem key={a.account_id} value={a.account_id}>
                        {a.name} — {formatMoney(Number(a.balance))}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <Button
                className="w-full"
                disabled={
                  !label.trim() || !amount || !effectiveExpenseAccount || addExpense.isPending
                }
                onClick={() => addExpense.mutate()}
              >
                <Plus className="size-4" /> Ajouter la dépense
              </Button>
            </CardContent>
          </Card>

          {isAdmin ? (
            <>
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Nouveau compte de paiement</CardTitle>
                  <CardDescription>
                    Ex : MonCash, NatCash, Banque. Il apparaîtra à la caisse et dans les dépenses.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="space-y-2">
                    <Label htmlFor="new-account-name">Nom du compte</Label>
                    <Input
                      id="new-account-name"
                      value={newName}
                      maxLength={60}
                      onChange={(e) => setNewName(e.target.value)}
                      placeholder="MonCash"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="new-account-opening">Solde de départ</Label>
                    <Input
                      id="new-account-opening"
                      type="number"
                      step="0.01"
                      value={newOpening}
                      onChange={(e) => setNewOpening(e.target.value)}
                      placeholder="0.00"
                    />
                  </div>
                  <Button
                    className="w-full"
                    disabled={!newName.trim() || createAccount.isPending}
                    onClick={() => createAccount.mutate()}
                  >
                    <Plus className="size-4" /> Créer le compte
                  </Button>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Transfert entre comptes</CardTitle>
                  <CardDescription>
                    Ex : déposer des espèces à la banque. Le total des comptes ne change pas.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="space-y-2">
                    <Label>Depuis</Label>
                    <Select value={fromId} onValueChange={setFromId}>
                      <SelectTrigger>
                        <SelectValue placeholder="Compte source" />
                      </SelectTrigger>
                      <SelectContent>
                        {activeAccounts.map((a) => (
                          <SelectItem key={a.account_id} value={a.account_id}>
                            {a.name} — {formatMoney(Number(a.balance))}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-2">
                    <Label>Vers</Label>
                    <Select value={toId} onValueChange={setToId}>
                      <SelectTrigger>
                        <SelectValue placeholder="Compte destination" />
                      </SelectTrigger>
                      <SelectContent>
                        {activeAccounts
                          .filter((a) => a.account_id !== fromId)
                          .map((a) => (
                            <SelectItem key={a.account_id} value={a.account_id}>
                              {a.name}
                            </SelectItem>
                          ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="transfer-amount">Montant</Label>
                    <Input
                      id="transfer-amount"
                      type="number"
                      min="0"
                      step="0.01"
                      value={transferAmount}
                      onChange={(e) => setTransferAmount(e.target.value)}
                      placeholder="0.00"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="transfer-note">Note (optionnel)</Label>
                    <Input
                      id="transfer-note"
                      value={transferNote}
                      onChange={(e) => setTransferNote(e.target.value)}
                      placeholder="Dépôt du jour"
                    />
                  </div>
                  <Button
                    className="w-full"
                    disabled={!fromId || !toId || !transferAmount || transfer.isPending}
                    onClick={() => transfer.mutate()}
                  >
                    <ArrowRightLeft className="size-4" /> Transférer
                  </Button>
                </CardContent>
              </Card>
            </>
          ) : null}
        </div>

        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Dépenses ({expenses.length})</CardTitle>
            </CardHeader>
            <CardContent className="overflow-x-auto p-0">
              <table className="w-full text-sm">
                <thead className="border-b border-border text-left text-muted-foreground">
                  <tr>
                    <th className="px-4 py-2 font-medium">Date</th>
                    <th className="px-4 py-2 font-medium">Libellé</th>
                    <th className="px-4 py-2 font-medium">Catégorie</th>
                    <th className="px-4 py-2 font-medium">Compte</th>
                    <th className="px-4 py-2 text-right font-medium">Montant</th>
                    <th className="px-4 py-2" />
                  </tr>
                </thead>
                <tbody>
                  {expenses.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-muted-foreground">
                        Aucune dépense enregistrée.
                      </td>
                    </tr>
                  ) : (
                    expenses.map((e) => (
                      <tr key={e.id} className="border-b border-border/60 last:border-0">
                        <td className="px-4 py-2 text-muted-foreground">{e.spent_at}</td>
                        <td className="px-4 py-2 font-medium text-foreground">{e.label}</td>
                        <td className="px-4 py-2 text-muted-foreground">{e.category}</td>
                        <td className="px-4 py-2 text-muted-foreground">
                          {accountName(e.account_id)}
                        </td>
                        <td className="px-4 py-2 text-right">{formatMoney(Number(e.amount))}</td>
                        <td className="px-4 py-2 text-right">
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => removeExpense.mutate(e.id)}
                          >
                            <Trash2 className="size-4 text-destructive" />
                          </Button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Derniers transferts</CardTitle>
            </CardHeader>
            <CardContent className="overflow-x-auto p-0">
              <table className="w-full text-sm">
                <thead className="border-b border-border text-left text-muted-foreground">
                  <tr>
                    <th className="px-4 py-2 font-medium">Date</th>
                    <th className="px-4 py-2 font-medium">De</th>
                    <th className="px-4 py-2 font-medium">Vers</th>
                    <th className="px-4 py-2 font-medium">Note</th>
                    <th className="px-4 py-2 text-right font-medium">Montant</th>
                  </tr>
                </thead>
                <tbody>
                  {transfers.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-8 text-center text-muted-foreground">
                        Aucun transfert pour le moment.
                      </td>
                    </tr>
                  ) : (
                    transfers.map((t) => (
                      <tr key={t.id} className="border-b border-border/60 last:border-0">
                        <td className="px-4 py-2 text-muted-foreground">
                          {formatDate(t.created_at)}
                        </td>
                        <td className="px-4 py-2 text-foreground">
                          {accountName(t.from_account_id)}
                        </td>
                        <td className="px-4 py-2 text-foreground">{accountName(t.to_account_id)}</td>
                        <td className="px-4 py-2 text-muted-foreground">{t.note ?? "—"}</td>
                        <td className="px-4 py-2 text-right">{formatMoney(Number(t.amount))}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </div>
      </div>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle className="text-base">Dernières ventes</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto p-0">
          <table className="w-full text-sm">
            <thead className="border-b border-border text-left text-muted-foreground">
              <tr>
                <th className="px-4 py-2 font-medium">Ticket</th>
                <th className="px-4 py-2 font-medium">Date</th>
                <th className="px-4 py-2 text-right font-medium">Total</th>
                <th className="px-4 py-2 text-right font-medium">Coût</th>
                <th className="px-4 py-2 text-right font-medium">Bénéfice</th>
              </tr>
            </thead>
            <tbody>
              {sales.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-muted-foreground">
                    Aucune vente pour le moment.
                  </td>
                </tr>
              ) : (
                sales.slice(0, 15).map((s) => (
                  <tr key={s.id} className="border-b border-border/60 last:border-0">
                    <td className="px-4 py-2 font-medium">
                      #{s.ticket_no}
                      {s.status === "cancelled" ? (
                        <Badge variant="destructive" className="ml-2">
                          Annulée
                        </Badge>
                      ) : s.status === "partial_return" ? (
                        <Badge variant="secondary" className="ml-2">
                          Retour partiel
                        </Badge>
                      ) : null}
                    </td>
                    <td className="px-4 py-2 text-muted-foreground">{formatDate(s.created_at)}</td>
                    <td className="px-4 py-2 text-right">
                      {formatMoney(Number(s.total) - Number(s.returned_amount ?? 0))}
                    </td>
                    <td className="px-4 py-2 text-right">
                      {formatMoney(Number(s.cost_total) - Number(s.returned_cost ?? 0))}
                    </td>
                    <td className="px-4 py-2 text-right text-primary">
                      {formatMoney(
                        Number(s.total) -
                          Number(s.returned_amount ?? 0) -
                          (Number(s.cost_total) - Number(s.returned_cost ?? 0)),
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <Dialog open={editing !== null} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Modifier le compte</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="edit-name">Nom du compte</Label>
              <Input
                id="edit-name"
                value={editName}
                maxLength={60}
                onChange={(e) => setEditName(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="edit-opening">Solde de départ</Label>
              <Input
                id="edit-opening"
                type="number"
                step="0.01"
                value={editOpening}
                onChange={(e) => setEditOpening(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                Modifier le solde de départ corrige le solde actuel du même montant.
              </p>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(null)}>
              Annuler
            </Button>
            <Button
              disabled={!editName.trim() || saveAccount.isPending}
              onClick={() => saveAccount.mutate()}
            >
              Enregistrer
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}
