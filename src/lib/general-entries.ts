import { calculateTransactionAmounts } from "@/lib/transaction-math";

export type GeTx = {
  id: string;
  date: Date;
  description: string;
  moneyIn: number;
  moneyOut: number;
  accountNumber: string | null;
  accountName: string | null;
  taxCodes: string[];
  provinceTaxCodes: string[];
  taxMode: "INCLUSIVE" | "EXCLUSIVE" | "KEEP";
  province?: string | null;
  transferMatchId?: string | null;
  salesTaxAmountOverride?: number | null;
  provinceTaxAmountOverride?: number | null;
  bankAccountId: string;
  bankName: string;
  bankType: "BANK" | "CREDIT_CARD";
};

export type GeLine = {
  accountNumber: string | null;
  accountName: string;
  memo: string;
  debit: number;
  credit: number;
};

export type GeneratedEntry = {
  date: Date;
  memo: string;
  periodLabel: string;
  lines: GeLine[];
};

function round2(n: number) {
  return Math.round(n * 100) / 100;
}

function periodKey(date: Date, mode: "MONTHLY" | "QUARTERLY" | "YEARLY") {
  const y = date.getUTCFullYear();
  const m = date.getUTCMonth() + 1;
  if (mode === "YEARLY") return `${y}`;
  if (mode === "QUARTERLY") return `${y}-Q${Math.ceil(m / 3)}`;
  return `${y}-${String(m).padStart(2, "0")}`;
}

type TaxAccount = { number: string | null; name: string };

/** Choose the tax accounts in a company's chart by name (numbers differ between charts). */
export function pickTaxAccounts(accounts: TaxAccount[]) {
  const first = (...patterns: RegExp[]) => {
    for (const pattern of patterns) {
      const found = accounts.find((a) => pattern.test(a.name));
      if (found) return found;
    }
    return null;
  };
  return {
    inputTax: first(/input tax credit|\bITCs?\b|GST paid/i, /(GST|HST).*(recoverable|receivable)/i),
    outputTax: first(/(GST|HST).*(payable|collected)/i),
    outputPst: first(/(PST|QST|RST).*(payable|collected)/i),
    recoverableQst: first(/(PST|QST|RST).*(recoverable|receivable)/i),
  };
}

export type GePeriodType = "MONTHLY" | "QUARTERLY" | "YEARLY" | "CUSTOM";

/**
 * Generates simplified double-entry journals, with the same tax amounts as the Transactions page:
 * - Expense money-out: Dr Expense, Dr GST ITC / Cr Bank
 * - Income money-in: Dr Bank / Cr Income, Cr GST payable, Cr PST payable
 * - PST/RST on purchases is not recoverable and stays in the expense; QST is recoverable
 * - Transfers skipped
 */
export function generateAutomaticEntries(
  transactions: GeTx[],
  options: {
    periodType: GePeriodType;
    taxRateByCode: Map<string, number>;
    customStart?: Date | null;
    customEnd?: Date | null;
    inputTaxAccount?: { number: string | null; name: string } | null;
    outputTaxAccount?: { number: string | null; name: string } | null;
    outputPstAccount?: TaxAccount | null;
    recoverableQstAccount?: TaxAccount | null;
  },
): GeneratedEntry[] {
  const inputTax = options.inputTaxAccount ?? {
    number: "1510",
    name: "GST/HST Input Tax Credits",
  };
  const outputTax = options.outputTaxAccount ?? {
    number: "2200",
    name: "GST/HST Payable",
  };
  const outputPst = options.outputPstAccount ?? { number: "2220", name: "PST/QST/RST Payable" };
  const recoverableQst = options.recoverableQstAccount ?? {
    number: "1520",
    name: "PST/QST/RST Recoverable",
  };
  const catalog = [...options.taxRateByCode].map(([code, rate]) => ({
    code,
    rate,
    kind: "OTHER" as const,
  }));

  const groups = new Map<string, GeTx[]>();

  for (const tx of transactions) {
    if (tx.transferMatchId) continue;
    if (!tx.accountName) continue;

    if (options.periodType === "CUSTOM") {
      const start = options.customStart;
      const end = options.customEnd;
      if (!start || !end) continue;
      const dayUtc = (d: Date) =>
        Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
      const t = dayUtc(tx.date);
      if (t < dayUtc(start) || t > dayUtc(end)) continue;
      const key = `C:${start.toISOString().slice(0, 10)}:${end.toISOString().slice(0, 10)}`;
      const list = groups.get(key) ?? [];
      list.push(tx);
      groups.set(key, list);
      continue;
    }

    const key = periodKey(tx.date, options.periodType);
    const list = groups.get(key) ?? [];
    list.push(tx);
    groups.set(key, list);
  }

  const entries: GeneratedEntry[] = [];

  for (const [rawLabel, rows] of groups) {
    const label =
      options.periodType === "CUSTOM" && rawLabel.startsWith("C:")
        ? rawLabel.slice(2).replace(":", " to ")
        : rawLabel;
    // Aggregate by category + bank
    type Agg = {
      accountNumber: string | null;
      accountName: string;
      bankName: string;
      bankNumberHint: string;
      expenseNet: number;
      incomeNet: number;
      taxOnExpenses: number;
      taxOnIncome: number;
      pstOnIncome: number;
      qstOnExpenses: number;
      lastDate: Date;
    };
    const agg = new Map<string, Agg>();

    for (const tx of rows) {
      const calc = calculateTransactionAmounts(
        {
          moneyIn: tx.moneyIn,
          moneyOut: tx.moneyOut,
          taxCodes: tx.taxCodes,
          provinceTaxCodes: tx.provinceTaxCodes,
          taxMode: tx.taxMode === "EXCLUSIVE" ? "EXCLUSIVE" : "INCLUSIVE",
          salesTaxAmountOverride: tx.salesTaxAmountOverride,
          provinceTaxAmountOverride: tx.provinceTaxAmountOverride,
        },
        catalog,
      );
      const isExpense = tx.moneyOut > 0;
      const gst = calc.salesTaxAmount;
      const pst = calc.provinceTaxAmount;
      const qst = tx.provinceTaxCodes.some((c) => /^QST/i.test(c)) ? pst : 0;
      // What actually moved through the bank; net is derived from it so entries always balance.
      const total = round2(
        (isExpense ? tx.moneyOut : tx.moneyIn) + (tx.taxMode === "EXCLUSIVE" ? gst + pst : 0),
      );
      const net = round2(total - gst - (isExpense ? qst : pst));

      const key = `${tx.accountName}::${tx.bankAccountId}`;
      const current = agg.get(key) ?? {
        accountNumber: tx.accountNumber,
        accountName: tx.accountName!,
        bankName: tx.bankName,
        bankNumberHint: tx.bankAccountId.slice(-4),
        expenseNet: 0,
        incomeNet: 0,
        taxOnExpenses: 0,
        taxOnIncome: 0,
        pstOnIncome: 0,
        qstOnExpenses: 0,
        lastDate: tx.date,
      };

      if (isExpense) {
        current.expenseNet += net;
        current.taxOnExpenses += gst;
        current.qstOnExpenses += qst;
      } else {
        current.incomeNet += net;
        current.taxOnIncome += gst;
        current.pstOnIncome += pst;
      }
      if (tx.date > current.lastDate) current.lastDate = tx.date;
      agg.set(key, current);
    }

    for (const row of agg.values()) {
      const lines: GeLine[] = [];
      if (row.expenseNet > 0) {
        lines.push({
          accountNumber: row.accountNumber,
          accountName: row.accountName,
          memo: `Expenses ${label}`,
          debit: round2(row.expenseNet),
          credit: 0,
        });
        if (row.taxOnExpenses > 0) {
          lines.push({
            accountNumber: inputTax.number,
            accountName: inputTax.name,
            memo: `ITC ${label}`,
            debit: round2(row.taxOnExpenses),
            credit: 0,
          });
        }
        if (row.qstOnExpenses > 0) {
          lines.push({
            accountNumber: recoverableQst.number,
            accountName: recoverableQst.name,
            memo: `QST recoverable ${label}`,
            debit: round2(row.qstOnExpenses),
            credit: 0,
          });
        }
        lines.push({
          accountNumber: null,
          accountName: row.bankName,
          memo: `Payment from ${row.bankName}`,
          debit: 0,
          credit: round2(row.expenseNet + row.taxOnExpenses + row.qstOnExpenses),
        });
      }
      if (row.incomeNet > 0) {
        lines.push({
          accountNumber: null,
          accountName: row.bankName,
          memo: `Deposit to ${row.bankName}`,
          debit: round2(row.incomeNet + row.taxOnIncome + row.pstOnIncome),
          credit: 0,
        });
        lines.push({
          accountNumber: row.accountNumber,
          accountName: row.accountName,
          memo: `Sales ${label}`,
          debit: 0,
          credit: round2(row.incomeNet),
        });
        if (row.taxOnIncome > 0) {
          lines.push({
            accountNumber: outputTax.number,
            accountName: outputTax.name,
            memo: `GST collected ${label}`,
            debit: 0,
            credit: round2(row.taxOnIncome),
          });
        }
        if (row.pstOnIncome > 0) {
          lines.push({
            accountNumber: outputPst.number,
            accountName: outputPst.name,
            memo: `PST collected ${label}`,
            debit: 0,
            credit: round2(row.pstOnIncome),
          });
        }
      }

      if (!lines.length) continue;
      const debit = round2(lines.reduce((s, l) => s + l.debit, 0));
      const credit = round2(lines.reduce((s, l) => s + l.credit, 0));
      if (Math.abs(debit - credit) > 0.02) continue;

      entries.push({
        date: row.lastDate,
        memo: `${row.accountName} · ${label}`,
        periodLabel: label,
        lines,
      });
    }
  }

  return entries.sort((a, b) => a.date.getTime() - b.date.getTime());
}
