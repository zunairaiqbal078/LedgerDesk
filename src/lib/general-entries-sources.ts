import type { PrismaClient } from "@prisma/client";
import type { GeTx } from "@/lib/general-entries";

type SnapshotTx = {
  id?: string;
  bankAccountId?: string;
  date: string;
  description: string;
  moneyIn: number;
  moneyOut: number;
  accountNumber?: string | null;
  accountName?: string | null;
  taxCodes?: string[];
  provinceTaxCodes?: string[];
  taxMode?: string;
  transferMatchId?: string | null;
  province?: string | null;
  salesTaxAmountOverride?: number | null;
  provinceTaxAmountOverride?: number | null;
};

export function parseGeCustomDateStart(isoDate: string): Date | null {
  const t = isoDate.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t)) return null;
  return new Date(`${t}T00:00:00.000Z`);
}

export function parseGeCustomDateEnd(isoDate: string): Date | null {
  const t = isoDate.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t)) return null;
  return new Date(`${t}T23:59:59.999Z`);
}

export function transactionFingerprint(tx: {
  bankAccountId: string;
  date: Date | string;
  moneyIn: number;
  moneyOut: number;
  description: string;
}): string {
  const d =
    typeof tx.date === "string"
      ? tx.date.slice(0, 10)
      : tx.date.toISOString().slice(0, 10);
  return [
    tx.bankAccountId,
    d,
    tx.moneyIn.toFixed(2),
    tx.moneyOut.toFixed(2),
    tx.description.trim(),
  ].join("|");
}

function snapshotRowToGeTx(
  row: SnapshotTx,
  savedConversionId: string,
  defaultBankId: string | null,
  bankById: Map<string, { id: string; name: string; type: "BANK" | "CREDIT_CARD" }>,
): GeTxWithFp | null {
  const bankAccountId = row.bankAccountId ?? defaultBankId;
  if (!bankAccountId) return null;

  const bank = bankById.get(bankAccountId);
  if (!bank) return null;

  const moneyIn = Number(row.moneyIn) || 0;
  const moneyOut = Number(row.moneyOut) || 0;
  const fp = transactionFingerprint({
    bankAccountId,
    date: row.date,
    moneyIn,
    moneyOut,
    description: row.description,
  });

  return {
    id: row.id ?? `saved:${savedConversionId}:${fp}`,
    date: new Date(`${row.date.slice(0, 10)}T12:00:00.000Z`),
    description: row.description,
    moneyIn,
    moneyOut,
    accountNumber: row.accountNumber ?? null,
    accountName: row.accountName ?? null,
    taxCodes: row.taxCodes ?? [],
    provinceTaxCodes: row.provinceTaxCodes ?? [],
    taxMode:
      row.taxMode === "EXCLUSIVE"
        ? "EXCLUSIVE"
        : row.taxMode === "KEEP"
          ? "KEEP"
          : "INCLUSIVE",
    transferMatchId: row.transferMatchId ?? null,
    province: row.province ?? null,
    salesTaxAmountOverride: row.salesTaxAmountOverride ?? null,
    provinceTaxAmountOverride: row.provinceTaxAmountOverride ?? null,
    bankAccountId,
    bankName: bank.name,
    bankType: bank.type,
    fingerprint: fp,
  };
}

type GeTxWithFp = GeTx & { fingerprint?: string };

/**
 * General Entries source transactions:
 * 1) Every live row in Transactions. It holds the latest edits, so it wins over any
 *    saved copy, and identical rows (same day, amount, text) are all kept.
 * 2) Saved folder rows that are not already covered: matched by id, else by
 *    fingerprint count, so the same row saved in several folders counts once.
 */
export async function loadTransactionsForGeneralEntries(
  prisma: PrismaClient,
  organizationId: string,
): Promise<GeTx[]> {
  const [live, savedConversions, banks] = await Promise.all([
    prisma.transaction.findMany({
      where: { organizationId },
      include: { bankAccount: true },
      orderBy: { date: "asc" },
    }),
    prisma.savedConversion.findMany({
      where: { folder: { organizationId } },
      select: { id: true, snapshot: true },
      orderBy: { updatedAt: "desc" },
    }),
    prisma.bankAccount.findMany({
      where: { organizationId },
      select: { id: true, name: true, type: true },
    }),
  ]);

  const bankById = new Map(banks.map((b) => [b.id, b]));
  const out: GeTx[] = [];
  const seenIds = new Set<string>();
  const counted = new Map<string, number>();

  for (const tx of live) {
    const fp = transactionFingerprint({
      bankAccountId: tx.bankAccountId,
      date: tx.date,
      moneyIn: Number(tx.moneyIn),
      moneyOut: Number(tx.moneyOut),
      description: tx.description,
    });
    seenIds.add(tx.id);
    counted.set(fp, (counted.get(fp) ?? 0) + 1);
    out.push({
      id: tx.id,
      date: tx.date,
      description: tx.description,
      moneyIn: Number(tx.moneyIn),
      moneyOut: Number(tx.moneyOut),
      accountNumber: tx.accountNumber,
      accountName: tx.accountName,
      taxCodes: tx.taxCodes,
      provinceTaxCodes: tx.provinceTaxCodes,
      taxMode: tx.taxMode,
      transferMatchId: tx.transferMatchId,
      province: tx.province,
      salesTaxAmountOverride:
        tx.salesTaxAmountOverride != null ? Number(tx.salesTaxAmountOverride) : null,
      provinceTaxAmountOverride:
        tx.provinceTaxAmountOverride != null ? Number(tx.provinceTaxAmountOverride) : null,
      bankAccountId: tx.bankAccountId,
      bankName: tx.bankAccount.name,
      bankType: tx.bankAccount.type,
    });
  }

  for (const saved of savedConversions) {
    const snapshot = saved.snapshot as {
      bankAccountId?: string | null;
      transactions?: SnapshotTx[];
    };
    const defaultBankId = snapshot.bankAccountId ?? null;
    const inThisSave = new Map<string, number>();

    for (const row of snapshot.transactions ?? []) {
      const ge = snapshotRowToGeTx(row, saved.id, defaultBankId, bankById);
      if (!ge?.fingerprint) continue;
      const { fingerprint, ...rest } = ge;
      const n = (inThisSave.get(fingerprint) ?? 0) + 1;
      inThisSave.set(fingerprint, n);
      if (row.id && seenIds.has(row.id)) continue;
      if (n <= (counted.get(fingerprint) ?? 0)) continue;
      counted.set(fingerprint, n);
      if (row.id) seenIds.add(row.id);
      // Rows without an id need a unique one each (React keys, report lines).
      out.push(row.id ? rest : { ...rest, id: `${rest.id}:${n}` });
    }
  }

  out.sort((a, b) => a.date.getTime() - b.date.getTime());
  return out;
}
