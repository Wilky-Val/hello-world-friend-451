import { useBusiness } from "@/lib/business";
import { formatDate, formatMoney } from "@/lib/pos";

export type ReceiptData = {
  ticket_no: number;
  created_at: string;
  customer: string;
  subtotal: number;
  discount: number;
  discount_label: string;
  total: number;
  payments: { name: string; amount: number }[];
  change_due: number;
  cashier: string;
  lines: { name: string; qty: number; unit_price: number }[];
};

type TicketProps = {
  data: ReceiptData;
  /** Réimpression : ajoute la mention DUPLICATA */
  duplicate?: boolean;
  /** Fiche entièrement annulée */
  cancelled?: boolean;
  /** Montant déjà remboursé au client (retour partiel) */
  returnedAmount?: number;
};

/** Fiche de vente 58 mm, prête à imprimer (la classe print-area est gérée par styles.css) */
export function Ticket({ data, duplicate = false, cancelled = false, returnedAmount = 0 }: TicketProps) {
  const { data: business } = useBusiness();

  return (
    <div
      id="ticket"
      className="print-area mx-auto w-[58mm] max-w-full font-mono text-[11px] leading-tight"
    >
      <div className="text-center">
        {business?.logo ? (
          <img
            src={business.logo}
            alt={`Logo de ${business.profile?.name || "l'entreprise"}`}
            className="mx-auto mb-1 max-h-12 object-contain"
          />
        ) : null}
        <p className="text-sm font-bold uppercase">
          {business?.profile?.name?.trim() || "MiniPOS"}
        </p>
        {business?.profile?.address ? (
          <p className="text-[10px]">{business.profile.address}</p>
        ) : null}
        {business?.profile?.phone ? (
          <p className="text-[10px]">Tél : {business.profile.phone}</p>
        ) : null}
        <div className="my-1 border-t border-dashed border-border" />
        {duplicate ? <p className="text-[11px] font-bold">*** DUPLICATA ***</p> : null}
        {cancelled ? <p className="text-[11px] font-bold">*** FICHE ANNULÉE ***</p> : null}
        <p className="text-[10px]">Ticket #{data.ticket_no}</p>
        <p className="text-[10px]">{formatDate(data.created_at)}</p>
        {data.customer ? <p className="text-[10px]">Client : {data.customer}</p> : null}
        {data.cashier ? <p className="text-[10px]">Caissier : {data.cashier}</p> : null}
      </div>

      <div className="my-2 border-t border-dashed border-border" />

      {data.lines.map((l, i) => (
        <div key={i} className="flex justify-between gap-1">
          <span className="min-w-0 break-words">
            {l.qty} × {l.name}
          </span>
          <span className="shrink-0">{formatMoney(l.qty * l.unit_price)}</span>
        </div>
      ))}
      <div className="my-2 border-t border-dashed border-border" />
      {data.discount > 0 ? (
        <>
          <div className="flex justify-between">
            <span>Sous-total</span>
            <span>{formatMoney(data.subtotal)}</span>
          </div>
          <div className="flex justify-between">
            <span>{data.discount_label}</span>
            <span>-{formatMoney(data.discount)}</span>
          </div>
        </>
      ) : null}
      <div className="flex justify-between font-bold">
        <span>TOTAL</span>
        <span>{formatMoney(data.total)}</span>
      </div>
      {data.payments.map((p, i) => (
        <div key={i} className="flex justify-between gap-1">
          <span className="min-w-0 break-words">Reçu {p.name}</span>
          <span className="shrink-0">{formatMoney(p.amount)}</span>
        </div>
      ))}
      <div className="flex justify-between">
        <span>Monnaie</span>
        <span>{formatMoney(data.change_due)}</span>
      </div>
      {returnedAmount > 0 ? (
        <div className="mt-1 flex justify-between font-bold">
          <span>Remboursé</span>
          <span>-{formatMoney(returnedAmount)}</span>
        </div>
      ) : null}
      <p className="mt-3 text-center text-[10px]">Merci de votre achat !</p>
    </div>
  );
}
