// GST tax invoice PDF for the HRMS subscription (offline UPI / NEFT payments).
import { A4, M, C, newDoc, pen, money, clean } from './pdfCommon.js';

const fmt = (d) => (d ? new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '');

/** inv = a saas_invoices row; seller = invoice_seller(). Returns PDF bytes. */
export async function invoicePdf(inv, seller = {}) {
  const f = await newDoc({ title: `Invoice ${inv.invoice_no}`, author: seller.name || 'HRMS', creator: seller.name || 'HRMS' });
  const page = f.doc.addPage(A4);
  const { text, right } = pen(page, f);
  const W = A4[0] - M;
  const buyer = inv.buyer || {};
  let y = A4[1] - M - 10;
  text('TAX INVOICE', M, y, { font: f.bold, size: 18, color: C.NAVY });
  right(`No. ${inv.invoice_no}`, W, y, { font: f.bold, size: 11 });
  y -= 16; right(`Date ${fmt(inv.invoice_date || (inv.paid_at || '').slice(0, 10))}`, W, y, { size: 10, color: C.MUTED });
  y -= 30;
  const block = (title, lines, x) => {
    let yy = y; text(title, x, yy, { font: f.bold, size: 9, color: C.MUTED }); yy -= 14;
    lines.filter(Boolean).forEach((l) => { String(l).split('\n').forEach((p) => { text(p, x, yy, { size: 10 }); yy -= 13; }); });
    return yy;
  };
  const sellerLines = [seller.name, seller.address, seller.gstin && `GSTIN ${seller.gstin}`, seller.state_code && `State code ${seller.state_code}`];
  const buyerLines = [buyer.legal_name || buyer.name, buyer.gstin && `GSTIN ${buyer.gstin}`, buyer.state_code && `State code ${buyer.state_code}`];
  y = Math.min(block('FROM', sellerLines, M), block('BILL TO', buyerLines, A4[0] / 2)) - 20;
  page.drawRectangle({ x: M, y: y - 6, width: W - M, height: 22, color: C.SOFT });
  text('Description', M + 8, y, { font: f.bold, size: 10 }); text('SAC', 360, y, { font: f.bold, size: 10 }); right('Amount', W - 8, y, { font: f.bold, size: 10 });
  y -= 26;
  const desc = inv.description || 'HRMS subscription';
  text(desc, M + 8, y, { size: 10 }); text(inv.sac_code || '998315', 360, y, { size: 10 }); right(money(inv.subtotal), W - 8, y, { size: 10 });
  if (inv.period_from) { y -= 13; text(`Period ${fmt(inv.period_from)} to ${fmt(inv.period_to)}`, M + 8, y, { size: 9, color: C.MUTED }); }
  y -= 20; page.drawLine({ start: { x: M, y }, end: { x: W, y }, thickness: 0.5, color: C.LINE }); y -= 18;
  const row = (label, val, bold) => { right(label, 430, y, { size: 10, font: bold ? f.bold : f.reg }); right(money(val), W - 8, y, { size: 10, font: bold ? f.bold : f.reg }); y -= 16; };
  row('Taxable value', inv.subtotal);
  if (Number(inv.igst) > 0) row('IGST 18%', inv.igst); else { row('CGST 9%', inv.cgst); row('SGST 9%', inv.sgst); }
  row('Total', inv.total, true);
  y -= 12;
  if (inv.payment_ref) { text(`Paid by UPI / NEFT, reference ${clean(inv.payment_ref)}${inv.paid_at ? ` on ${fmt(String(inv.paid_at).slice(0, 10))}` : ''}.`, M, y, { size: 10 }); y -= 14; }
  text('This is a computer-generated invoice.', M, y, { size: 9, color: C.MUTED });
  return f.doc.save();
}
