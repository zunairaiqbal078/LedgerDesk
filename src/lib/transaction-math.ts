import type { TaxCodeInfo } from "@/lib/tax-reports";

export type TxCalcInput = {
  moneyIn: number;
  moneyOut: number;
  taxCodes: string[];
  provinceTaxCodes?: string[];
  taxMode: "INCLUSIVE" | "EXCLUSIVE" | "KEEP";
  salesTaxAmountOverride?: number | null;
  provinceTaxAmountOverride?: number | null;
};

export function resolveTaxRate(
  selectedCodes: string[],
  catalog: TaxCodeInfo[],
): number {
  const map = new Map(catalog.map((t) => [t.code, Number(t.rate)]));
  return selectedCodes.reduce((sum, code) => sum + (map.get(code) ?? 0), 0);
}

function taxAmountForRate(
  gross: number,
  rate: number,
  mode: "INCLUSIVE" | "EXCLUSIVE",
) {
  if (rate <= 0 || gross <= 0) return 0;
  if (mode === "EXCLUSIVE") return round2((gross * rate) / 100);
  return round2(gross - gross / (1 + rate / 100));
}

export function calculateTransactionAmounts(
  input: TxCalcInput,
  catalog: TaxCodeInfo[],
) {
  const gross = input.moneyIn > 0 ? input.moneyIn : input.moneyOut;
  const side: "in" | "out" = input.moneyIn > 0 ? "in" : "out";
  const provinceCodes = input.provinceTaxCodes ?? [];
  const salesRate = resolveTaxRate(input.taxCodes, catalog);
  const provinceRate = resolveTaxRate(provinceCodes, catalog);
  const combinedRate = salesRate + provinceRate;
  const mode = input.taxMode === "EXCLUSIVE" ? "EXCLUSIVE" : "INCLUSIVE";

  let salesTaxAmount = 0;
  let provinceTaxAmount = 0;
  let taxAmount = 0;
  let netAmount = round2(gross);

  if (combinedRate > 0 && gross > 0) {
    if (mode === "EXCLUSIVE") {
      salesTaxAmount = taxAmountForRate(gross, salesRate, mode);
      provinceTaxAmount = taxAmountForRate(gross, provinceRate, mode);
      taxAmount = round2(salesTaxAmount + provinceTaxAmount);
      netAmount = round2(gross);
    } else {
      // Inclusive: GST/HST and PST components (matches tax-reports taxAmountFor split)
      const totalTax =
        combinedRate > 0 ? taxAmountForRate(gross, combinedRate, mode) : 0;
      salesTaxAmount =
        combinedRate > 0
          ? round2((gross * (salesRate / 100)) / (1 + combinedRate / 100))
          : 0;
      provinceTaxAmount =
        combinedRate > 0
          ? round2((gross * (provinceRate / 100)) / (1 + combinedRate / 100))
          : 0;
      taxAmount = round2(salesTaxAmount + provinceTaxAmount);
      netAmount = round2(gross - totalTax);
    }
  }

  const salesOverride = input.salesTaxAmountOverride;
  const provinceOverride = input.provinceTaxAmountOverride;
  const hasOverride = salesOverride != null || provinceOverride != null;
  const effectiveSales =
    salesOverride != null ? round2(Math.max(0, salesOverride)) : salesTaxAmount;
  const effectiveProvince =
    provinceOverride != null ? round2(Math.max(0, provinceOverride)) : provinceTaxAmount;
  const effectiveTax = round2(effectiveSales + effectiveProvince);
  // Exclusive mode: tax sits on top of the amount, so a manual tax never changes net.
  const effectiveNet =
    hasOverride && mode === "INCLUSIVE" ? round2(gross - effectiveTax) : netAmount;

  return {
    gross: round2(gross),
    salesTaxAmount: effectiveSales,
    provinceTaxAmount: effectiveProvince,
    taxAmount: effectiveTax,
    netAmount: effectiveNet,
    salesRate,
    provinceRate,
    rate: combinedRate,
    mode,
    moneyIn: round2(input.moneyIn),
    moneyOut: round2(input.moneyOut),
    side,
    salesTaxCalculated: salesTaxAmount,
    provinceTaxCalculated: provinceTaxAmount,
    usingTaxOverrides: hasOverride,
  };
}

/**
 * Display / export only: sales tax (GST/HST) and PST on income (Money In) rows is shown as a
 * negative amount. Expense rows keep a positive amount. The stored/calculated values are unchanged.
 */
export function signedTaxAmount(amount: number, moneyIn: number): number {
  const value = round2(Number(amount) || 0);
  if (value > 0 && (Number(moneyIn) || 0) > 0) return -value;
  return value;
}

/** On-screen money text such as "$12.34" or "-$12.34". */
export function formatSignedTaxMoney(amount: number, moneyIn: number): string {
  const signed = signedTaxAmount(amount, moneyIn);
  return `${signed < 0 ? "-" : ""}$${Math.abs(signed).toFixed(2)}`;
}

export function summarizeTransactions(
  rows: TxCalcInput[],
  catalog: TaxCodeInfo[],
) {
  let moneyIn = 0;
  let moneyOut = 0;
  let salesTaxAmount = 0;
  let provinceTaxAmount = 0;
  let taxAmount = 0;
  let netAmount = 0;

  for (const row of rows) {
    const calc = calculateTransactionAmounts(row, catalog);
    moneyIn += calc.moneyIn;
    moneyOut += calc.moneyOut;
    // Same signs as the rows: tax on income is negative, tax on expenses positive.
    salesTaxAmount += signedTaxAmount(calc.salesTaxAmount, calc.moneyIn);
    provinceTaxAmount += signedTaxAmount(calc.provinceTaxAmount, calc.moneyIn);
    taxAmount += signedTaxAmount(calc.taxAmount, calc.moneyIn);
    netAmount += calc.netAmount;
  }

  return {
    count: rows.length,
    moneyIn: round2(moneyIn),
    moneyOut: round2(moneyOut),
    salesTaxAmount: round2(salesTaxAmount),
    provinceTaxAmount: round2(provinceTaxAmount),
    taxAmount: round2(taxAmount),
    netAmount: round2(netAmount),
  };
}

function round2(n: number) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function transactionToCalcInput(row: {
  moneyIn: number;
  moneyOut: number;
  taxCodes: string[];
  provinceTaxCodes: string[];
  taxMode: string;
  salesTaxAmountOverride?: number | null;
  provinceTaxAmountOverride?: number | null;
}): TxCalcInput {
  return {
    moneyIn: row.moneyIn,
    moneyOut: row.moneyOut,
    taxCodes: row.taxCodes,
    provinceTaxCodes: row.provinceTaxCodes,
    taxMode: row.taxMode === "EXCLUSIVE" ? "EXCLUSIVE" : "INCLUSIVE",
    salesTaxAmountOverride: row.salesTaxAmountOverride ?? null,
    provinceTaxAmountOverride: row.provinceTaxAmountOverride ?? null,
  };
}
