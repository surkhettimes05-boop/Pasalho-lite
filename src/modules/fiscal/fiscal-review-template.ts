import type { ReviewDocument } from "./fiscal-document";

export type ReviewTemplate = "58mm" | "80mm" | "a4";
const escape = (value: unknown) => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const field = (label: string, value: string | null) => value ? `<div><strong>${label}:</strong> ${escape(value)}</div>` : "";

export function renderReviewInvoice(document: ReviewDocument, template: ReviewTemplate): string {
  const width = template === "a4" ? "210mm" : template;
  const rows = document.lines.map((line) => `<tr><td>${escape(line.description)}<small>${escape(line.sku)} · ${escape(line.classification)} · ${escape(line.ratePercent)}%</small></td>
    <td class="num">${escape(line.quantity)}</td><td class="num">${escape(line.unitPrice)}</td>
    <td class="num">${escape(line.discount)}</td><td class="num">${escape(line.total)}</td></tr>`).join("");
  const payments = document.payments.map((payment) => `<div class="total"><span>${escape(payment.method)}</span><strong>${escape(payment.amount)}</strong></div>`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>PASALHO review invoice ${escape(document.internalNumber)}</title><style>
    @page{size:${width} auto;margin:${template === "a4" ? "16mm" : "3mm"}}
    *{box-sizing:border-box}body{font:12px/1.45 Arial,sans-serif;color:#17202a;margin:0;background:#f3f5f7}
    main{width:${width};max-width:100%;margin:16px auto;padding:${template === "a4" ? "22mm" : "4mm"};background:#fff;box-shadow:0 4px 24px #0002}
    h1{font-size:${template === "58mm" ? "18px" : "24px"};margin:0;color:#163d2c;letter-spacing:.04em}
    h2{font-size:14px;margin:18px 0 5px}.mark{border:3px solid #9b1c1c;color:#9b1c1c;font-weight:900;text-align:center;
    padding:8px;margin:14px 0;font-size:${template === "58mm" ? "15px" : "20px"};letter-spacing:.04em}
    .sub{color:#566;margin-top:2px}.meta{display:flex;justify-content:space-between;gap:14px;flex-wrap:wrap}
    .block{margin:12px 0}.block>div{margin:2px 0}table{border-collapse:collapse;width:100%;margin:13px 0}
    th,td{padding:5px 3px;border-bottom:1px solid #d8dfe0;vertical-align:top;text-align:left}th{font-size:10px;text-transform:uppercase}
    td small{display:block;color:#667;font-size:9px}.num{text-align:right;white-space:nowrap}.total{display:flex;justify-content:space-between;border-bottom:1px solid #eee;padding:3px 0}
    .grand{font-size:16px;border-top:2px solid #17202a;margin-top:6px;padding-top:6px}.footer{font-size:10px;color:#566;margin-top:24px;border-top:1px solid #ddd;padding-top:10px}
    @media print{body{background:#fff}main{margin:0;padding:${template === "a4" ? "0" : "2mm"};box-shadow:none;width:100%}}
    ${template === "58mm" ? "th:nth-child(3),td:nth-child(3),th:nth-child(4),td:nth-child(4){display:none}.meta{display:block}th,td{font-size:10px}" : ""}
    </style></head><body><main><header><h1>PASALHO</h1><div class="sub">Review invoice · internal evidence</div></header>
    <div class="mark">NOT A TAX INVOICE</div>
    <div class="meta"><section class="block"><strong>${escape(document.seller.name)}</strong>
    ${field("PAN", document.seller.pan)}${field("VAT", document.seller.vat)}${field("Branch", document.seller.branch)}
    ${field("Fiscal year", document.seller.fiscalYear)}${field("Address", document.seller.address)}${field("Phone", document.seller.phone)}</section>
    <section class="block"><div><strong>Review no.:</strong> ${escape(document.seriesKey)} / ${escape(document.internalNumber)}</div>
    <div><strong>Sale receipt:</strong> ${escape(document.receiptNumber)}</div><div><strong>${document.offlineCapturedAt ? "Server review capture" : "Sale time"}:</strong> ${escape(document.issuedAt)}</div>
    ${document.offlineCapturedAt ? `<div><strong>Original offline capture:</strong> ${escape(document.offlineCapturedAt)}</div>` : ""}</section></div>
    <section class="block"><strong>Buyer</strong>${field("Name", document.buyer.name)}${field("Phone", document.buyer.phone)}
    ${field("PAN", document.buyer.pan)}${field("VAT", document.buyer.vat)}</section>
    <table><thead><tr><th>Item</th><th class="num">Qty</th><th class="num">Price</th><th class="num">Discount</th><th class="num">Amount</th></tr></thead>
    <tbody>${rows}</tbody></table><section class="totals">
    <div class="total"><span>Subtotal</span><span>${escape(document.subtotal)}</span></div>
    <div class="total"><span>Discount</span><span>${escape(document.discountTotal)}</span></div>
    <div class="total"><span>Taxable gross</span><span>${escape(document.taxableAmount)}</span></div>
    <div class="total"><span>Taxable base</span><span>${escape(document.taxableBase)}</span></div>
    <div class="total"><span>Exempt</span><span>${escape(document.exemptAmount)}</span></div>
    <div class="total"><span>Zero rated</span><span>${escape(document.zeroRatedAmount)}</span></div>
    <div class="total"><span>Tax base (all lines)</span><span>${escape(document.taxBase)}</span></div>
    <div class="total"><span>VAT</span><span>${escape(document.taxAmount)}</span></div>
    <div class="total grand"><strong>Total ${escape(document.currency)}</strong><strong>${escape(document.total)}</strong></div></section>
    <section class="block"><h2>Payment</h2>${payments}</section>
    <footer class="footer">Review evidence only. This layout is not represented as IRD approved. Reprints use the original captured data.</footer>
    </main></body></html>`;
}
