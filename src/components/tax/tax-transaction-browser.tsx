"use client";

import { DualScrollArea } from "@/components/dual-scroll-area";
import { Badge } from "@/components/ui";

export type TaxBrowserLine = {
  id: string;
  date: string;
  description: string;
  role: string;
  net: number;
  tax: number;
};

const money = (n: number) => `${n < 0 ? "-" : ""}$${Math.abs(n).toFixed(2)}`;

export function TaxTransactionBrowser({
  kind,
  lines,
  emptyMessage,
}: {
  kind: "gst" | "pst";
  periodStart?: string;
  periodEnd?: string;
  lines: TaxBrowserLine[];
  emptyMessage: string;
}) {
  const taxLabel = kind === "gst" ? "GST" : "PST";
  // Totals per role: adding sales tax and tax paid together would be meaningless.
  const total = (role: string) =>
    lines.filter((l) => l.role === role).reduce((sum, l) => sum + l.tax, 0);
  const paidRole = kind === "gst" ? "itc" : "paid";
  const paidLabel = kind === "gst" ? "ITCs" : "PST paid";

  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-600">
        Showing <strong>{lines.length}</strong> {taxLabel} line
        {lines.length === 1 ? "" : "s"}
        {" · "}
        {taxLabel} on sales {money(total("sale"))} · {paidLabel} {money(total(paidRole))}
      </p>

      <DualScrollArea className="table-wrap">
        <table className={`tx-table ${kind}-table`}>
          <thead>
            <tr>
              <th>Date</th>
              <th>Description</th>
              <th>Role</th>
              <th className="num">Net</th>
              <th className="num">{taxLabel}</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line) => (
              <tr key={line.id}>
                <td>{line.date}</td>
                <td>{line.description}</td>
                <td>
                  <Badge>{line.role}</Badge>
                </td>
                <td className="num">{money(line.net)}</td>
                <td className="num">{money(line.tax)}</td>
              </tr>
            ))}
            {!lines.length ? (
              <tr>
                <td colSpan={5} className="px-3 py-8 text-center text-slate-500">
                  {emptyMessage}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </DualScrollArea>
    </div>
  );
}
