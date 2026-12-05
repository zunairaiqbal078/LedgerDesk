/**
 * GST/PST regression checks.  Run: pnpm test:tax
 */
import { calculateGstSummary, calculatePstSummary, normalizeTaxCodeAssignment, type TaxCodeInfo, type TxForTax } from "../src/lib/tax-reports";
import { preferNoTaxCode, toggleTaxSelection } from "../src/lib/tax-helpers";
import { calculateTransactionAmounts, summarizeTransactions } from "../src/lib/transaction-math";
import { generateAutomaticEntries, pickTaxAccounts, type GeTx } from "../src/lib/general-entries";
import { parseStatementText } from "../src/lib/statement-text";
import { loadTransactionsForGeneralEntries } from "../src/lib/general-entries-sources";

const CATALOG: TaxCodeInfo[] = [
  { code: "GST5", rate: 5, kind: "GST_HST" },
  { code: "BC PST7", rate: 7, kind: "PST" },
];
const period = { key: "p", label: "p", start: new Date("2026-01-01"), end: new Date("2026-12-31") };
let failed = 0;
function eq(label: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"} ${label}: ${JSON.stringify(actual)}${ok ? "" : ` (expected ${JSON.stringify(expected)})`}`);
}
function tx(p: Partial<TxForTax>): TxForTax {
  return { id: "x", date: new Date("2026-06-15"), description: "Client payment", moneyIn: 0, moneyOut: 0,
    accountNumber: "4000", accountName: "Sales", accountType: "INCOME", taxCodes: ["GST5"],
    provinceTaxCodes: [], taxMode: "INCLUSIVE", ...p };
}
const gst = (rows: TxForTax[]) => calculateGstSummary(rows, CATALOG, period);
const pst = (rows: TxForTax[]) => calculatePstSummary(rows, CATALOG, period);

async function main() {
  const a = gst([tx({ moneyIn: 105 })]);
  eq("income with GST -> taxable/collected/payable", [a.taxableSales, a.gstCollected, a.gstPayable], [100, 5, 5]);
  const b = gst([tx({ moneyIn: 200, taxCodes: [] })]);
  eq("income without GST -> non-taxable only", [b.nonTaxableSales, b.gstPayable], [200, 0]);

  for (const description of ["CRAFT SUPPLY CO", "CRANE RENTALS LTD", "SCRAP METAL SALE"]) {
    eq(`"${description}" is not a CRA payment`, gst([tx({ moneyIn: 105, description })]).gstCollected, 5);
  }
  for (const description of ["CRA GST REMITTANCE", "GST PAYMENT", "RECEIVER GENERAL"]) {
    eq(`"${description}" stays excluded`, gst([tx({ moneyOut: 105, description })]).lines[0]?.role, "excluded");
  }

  const o = gst([tx({ moneyIn: 105, salesTaxAmountOverride: 4 })]);
  eq("manual GST amount used in report", [o.gstCollected, o.taxableSales], [4, 101]);
  const typed = gst([tx({ moneyIn: 105, taxCodes: [], salesTaxAmountOverride: 5 })]);
  eq("typed GST without code is collected", [typed.gstCollected, typed.taxableSales, typed.nonTaxableSales], [5, 100, 0]);
  const op = pst([tx({ moneyIn: 107, taxCodes: [], provinceTaxCodes: ["BC PST7"], provinceTaxAmountOverride: 6 })]);
  eq("manual PST amount used in report", [op.pstCollected, op.taxableSales], [6, 101]);

  const r = pst([tx({ moneyOut: 107, taxCodes: [], provinceTaxCodes: ["BC PST7"] })]);
  eq("PST: sales refund reduces collected", [r.pstCollected, r.taxableSales], [-7, -100]);
  const v = pst([tx({ moneyIn: 107, accountType: "EXPENSE", taxCodes: [], provinceTaxCodes: ["BC PST7"] })]);
  eq("PST: vendor refund reduces paid", v.pstPaid, -7);

  const ex = calculateTransactionAmounts({ moneyIn: 100, moneyOut: 0, taxCodes: ["GST5"], taxMode: "EXCLUSIVE", salesTaxAmountOverride: 4 }, CATALOG);
  eq("exclusive + manual tax keeps net = amount", ex.netAmount, 100);

  const sum = summarizeTransactions([
    { moneyIn: 1050, moneyOut: 0, taxCodes: ["GST5"], taxMode: "INCLUSIVE" },
    { moneyIn: 0, moneyOut: 210, taxCodes: ["GST5"], taxMode: "INCLUSIVE" },
  ], CATALOG);
  eq("summary card: ITC 10 - collected 50 = -40", sum.salesTaxAmount, -40);

  // Transactions rows pass the shown tax as a manual amount; every screen must agree to the cent.
  const both = { moneyIn: 150, moneyOut: 0, taxCodes: ["GST5"], provinceTaxCodes: ["BC PST7"], taxMode: "INCLUSIVE" as const };
  const auto = calculateTransactionAmounts(both, CATALOG);
  const shown = calculateTransactionAmounts({ ...both, salesTaxAmountOverride: auto.salesTaxAmount, provinceTaxAmountOverride: auto.provinceTaxAmount }, CATALOG);
  const row = tx({ moneyIn: 150, provinceTaxCodes: ["BC PST7"] });
  eq("same net on summary, row, GST and PST tabs", [auto.netAmount, shown.netAmount, gst([row]).taxableSales, pst([row]).taxableSales], [133.92, 133.92, 133.92, 133.92]);
  let mismatches = 0;
  for (let cents = 1; cents <= 200000; cents++) {
    const amount = cents / 100;
    const c = calculateTransactionAmounts({ ...both, moneyIn: amount }, CATALOG);
    const r = tx({ moneyIn: amount, provinceTaxCodes: ["BC PST7"] });
    const g = gst([r]).lines[0]!;
    const p = pst([r]).lines[0]!;
    if (c.netAmount !== g.net || g.net !== p.net || c.salesTaxAmount !== g.tax || c.provinceTaxAmount !== p.tax) mismatches++;
    else if (Math.round((c.netAmount + c.salesTaxAmount + c.provinceTaxAmount) * 100) !== cents) mismatches++;
  }
  eq("0.01 to 2000.00: screens agree and net + taxes = amount", mismatches, 0);

  // Choosing "None" for PST
  const picker = [{ code: "NONE", rate: 0 }, { code: "EXEMPT", rate: 0 }, { code: "BC PST7", rate: 7 }];
  eq("ticking NONE unticks the PST code", toggleTaxSelection(["BC PST7"], "NONE", picker), ["NONE"]);
  eq("ticking a PST code unticks NONE", toggleTaxSelection(["NONE"], "BC PST7", picker), ["BC PST7"]);
  eq("bulk edit keeps only the no-tax code", preferNoTaxCode(["BC PST7", "NONE"], picker), ["NONE"]);
  const kinds = [{ code: "GST5", kind: "GST_HST" }, { code: "BC PST7", kind: "PST" }, { code: "NONE", kind: "NONE" }];
  eq("PST NONE stays in the PST column", normalizeTaxCodeAssignment(["GST5"], ["NONE"], kinds), { taxCodes: ["GST5"], provinceTaxCodes: ["NONE"] });
  eq("NONE can be chosen for both taxes", normalizeTaxCodeAssignment(["NONE"], ["NONE"], kinds), { taxCodes: ["NONE"], provinceTaxCodes: ["NONE"] });
  eq("PST code picked as sales tax still moves", normalizeTaxCodeAssignment(["BC PST7"], [], kinds), { taxCodes: [], provinceTaxCodes: ["BC PST7"] });

  // Live rows vs saved folder snapshots
  const live = (id: string, taxCodes: string[]) => ({ id, bankAccountId: "b", date: new Date("2026-06-15T00:00:00Z"),
    description: "Fee", moneyIn: 105, moneyOut: 0, accountNumber: null, accountName: null, taxCodes,
    provinceTaxCodes: [], taxMode: "INCLUSIVE", transferMatchId: null, province: null,
    salesTaxAmountOverride: null, provinceTaxAmountOverride: null, bankAccount: { name: "B", type: "BANK" } });
  const snap = (id: string, extra = {}) => ({ id, bankAccountId: "b", date: "2026-06-15", description: "Fee", moneyIn: 105, moneyOut: 0, taxCodes: [], ...extra });
  const load = (liveRows: unknown[], saves: unknown[][]) => loadTransactionsForGeneralEntries({
    transaction: { findMany: async () => liveRows },
    savedConversion: { findMany: async () => saves.map((transactions, i) => ({ id: `s${i}`, snapshot: { transactions } })) },
    bankAccount: { findMany: async () => [{ id: "b", name: "B", type: "BANK" }] },
  } as never, "org");

  const edited = await load([live("1", ["GST5"])], [[snap("1")]]);
  eq("edit after saving folder wins over old snapshot", edited.map((t) => t.taxCodes), [["GST5"]]);
  eq("two identical live payments both counted", (await load([live("1", []), live("2", [])], [])).length, 2);
  eq("same rows saved in two folders count once", (await load([], [[snap("1"), snap("2")], [snap("1"), snap("2")]])).length, 2);
  eq("reloaded folder (new ids) not doubled", (await load([live("9", [])], [[snap("1")]])).length, 1);
  eq("amount edited after save not doubled", (await load([{ ...live("1", []), moneyIn: 210 }], [[snap("1")]])).length, 1);
  eq("saved manual tax survives", (await load([], [[snap("1", { salesTaxAmountOverride: 4 })]]))[0]?.salesTaxAmountOverride, 4);

  const card = gst([tx({ moneyIn: 100, accountType: null, accountNumber: null, taxCodes: [], bankType: "CREDIT_CARD" })]);
  eq("uncategorized card payment is not a sale", [card.nonTaxableSales, card.lines[0]?.role], [0, "review"]);
  eq("manual GST does not change PST non-taxable net", pst([tx({ moneyIn: 315, salesTaxAmountOverride: 12 })]).nonTaxableSales, 315);

  // General Entries journal lines
  const rates = new Map([["GST5", 5], ["BC PST7", 7], ["QST9975", 9.975]]);
  const ge = (p: Partial<GeTx>) => generateAutomaticEntries([{ id: "g", date: new Date("2026-06-15"), description: "d",
    moneyIn: 0, moneyOut: 0, accountNumber: "5000", accountName: "Acct", taxCodes: ["GST5"], provinceTaxCodes: [],
    taxMode: "INCLUSIVE", bankAccountId: "bank", bankName: "Bank", bankType: "BANK", ...p }],
    { periodType: "MONTHLY", taxRateByCode: rates })[0]!.lines.map((l) => [l.accountNumber, l.debit, l.credit]);
  eq("GE sale with GST + PST", ge({ moneyIn: 112, provinceTaxCodes: ["BC PST7"] }),
    [[null, 112, 0], ["5000", 0, 100], ["2200", 0, 5], ["2220", 0, 7]]);
  eq("GE purchase: PST stays in the expense", ge({ moneyOut: 112, provinceTaxCodes: ["BC PST7"] }),
    [["5000", 107, 0], ["1510", 5, 0], [null, 0, 112]]);
  eq("GE purchase: QST is recoverable", ge({ moneyOut: 114.98, provinceTaxCodes: ["QST9975"] }),
    [["5000", 100, 0], ["1510", 5, 0], ["1520", 9.98, 0], [null, 0, 114.98]]);
  eq("GE uses manual GST amount", ge({ moneyIn: 105, salesTaxAmountOverride: 4 }),
    [[null, 105, 0], ["5000", 0, 101], ["2200", 0, 4]]);
  eq("GE exclusive adds tax on top", ge({ moneyIn: 100, taxMode: "EXCLUSIVE" }),
    [[null, 105, 0], ["5000", 0, 100], ["2200", 0, 5]]);
  const picked = pickTaxAccounts([
    { number: "1520", name: "PST/QST/RST Recoverable" }, { number: "1500", name: "GST/HST Receivable" },
    { number: "1510", name: "GST/HST Input Tax Credits" }, { number: "2100", name: "Accounts Payable" },
    { number: "2200", name: "GST/HST Payable" }, { number: "2220", name: "PST/QST/RST Payable" },
  ]);
  eq("default tax accounts", [picked.inputTax?.number, picked.outputTax?.number, picked.outputPst?.number, picked.recoverableQst?.number],
    ["1510", "2200", "2220", "1520"]);

  // PDF statement text -> rows
  const rows = (t: string) => parseStatementText(t).rows.map((x) => [x.description, x.moneyIn, x.moneyOut]);
  eq("bank PDF: balance decides in/out", rows(`Statement period: Nov 1, 2026 to Nov 30, 2026
Date Description Withdrawals Deposits Balance
2026-11-02 Client payment INV 101 1,050.00 6,050.00
2026-11-05 Office supplies 210.00 5,840.00
2026-11-20 Telus mobile 112.00 5,728.00
Opening balance 5,000.00
Closing balance 5,728.00`), [["Client payment INV 101", 1050, 0], ["Office supplies", 0, 210], ["Telus mobile", 0, 112]]);
  eq("card PDF: charges out, payments/refunds in", rows(`Visa Business Credit Card Statement
2026-11-03 Staples store 105.00
2026-11-15 PAYMENT - THANK YOU -100.00
2026-11-22 Staples refund 21.00 CR
Previous balance 0.00
New balance 40.00`), [["Staples store", 0, 105], ["PAYMENT - THANK YOU", 100, 0], ["Staples refund", 21, 0]]);

  console.log(failed ? `\n${failed} FAILED` : "\nALL PASSED");
  process.exit(failed ? 1 : 0);
}
main();
