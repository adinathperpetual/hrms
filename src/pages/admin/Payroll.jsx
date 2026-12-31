import { useEffect, useMemo, useState } from 'react';
import { Download, Eye, Banknote, FileStack, Send, Mail, ShieldCheck } from 'lucide-react';
import { useApp } from '../../components/AppContext.jsx';
import { hasFeature } from '../../lib/features.js';
import { useAsync } from '../../components/hooks.js';
import { useToast } from '../../components/Toast.jsx';
import { PageHeader, MonthSwitcher, ErrorNote, Skeleton, EmptyState, CountUp, Avatar, Select } from '../../components/ui.jsx';
import { companyHead } from '../../lib/pdfCommon.js';
import DocViewer from '../../components/DocViewer.jsx';
import Modal from '../../components/Modal.jsx';
import { canSeeFullPan } from '../../lib/roles.js';
import { api, friendlyError } from '../../data/api.js';
import { todayIST, monthOf, monthStart, monthEnd, monthLabel } from '../../lib/dates.js';
import { buildPayroll } from '../../lib/payroll.js';
import { inr } from '../../lib/money.js';
import { saveWorkbook, saveBytes } from '../../components/download.js';
import { useBrand } from '../../components/Brand.jsx';

function MoneyInput({ value, onCommit, label }) {
  const [v, setV] = useState(value ? String(value) : '');
  useEffect(() => { setV(value ? String(value) : ''); }, [value]);
  const commit = () => { const n = Number(v || 0); if (Number.isFinite(n) && n !== Number(value || 0)) onCommit(n); };
  return (
    <input className="input !min-h-[40px] w-[108px] text-right num !px-2.5" inputMode="decimal" type="number" min="0" placeholder="0" aria-label={label}
      value={v} onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
  );
}

export default function Payroll() {
  const { settings, holidays, features, me } = useApp();
  const fullPan = canSeeFullPan(me); // HR Admin and Payroll only; the database checks again and logs each row
  const canEmail = hasFeature(features, 'payslip_emails'); // the company's package may not include payslip emails
  const toast = useToast();
  const brand = useBrand();
  const slipBrand = { ...brand, head: companyHead(settings, 'payslip') };
  const today = todayIST();
  // Opens on the current month; HR can still go back to earlier months.
  const [ym, setYm] = useState(monthOf(today));
  const [preview, setPreview] = useState(null);
  const emps = useAsync(() => api.listEmployees(), []);
  const att = useAsync(() => api.listAttendance({ from: monthStart(ym), to: monthEnd(ym) }), [ym]);
  const leaves = useAsync(() => api.listLeaves(), []);
  const adj = useAsync(() => api.listAdjustments(ym), [ym]);
  const [gen, setGen] = useState('');
  const [comp, setComp] = useState(null); // "Export unmasked for compliance" dialog: { purpose, busy }

  const slips = useMemo(() => {
    if (!emps.data || !att.data || !leaves.data || !adj.data) return null;
    const people = emps.data.filter((e) => e.active && e.joining_date <= monthEnd(ym));
    return buildPayroll({ employees: people, ym, attendance: att.data, leaves: leaves.data, holidays, settings, adjustments: adj.data, today });
  }, [emps.data, att.data, leaves.data, adj.data, ym, holidays, settings, today]);
  const total = slips?.reduce((a, s) => a + s.net_pay, 0) ?? 0;

  const saveAdj = async (s, field, value) => {
    const cur = adj.data.find((a) => a.employee_id === s.employee.id) || { bonus: 0, incentive: 0, travel_expense: 0, other_deduction: 0, note: '' };
    try {
      await api.saveAdjustment({ employee_id: s.employee.id, month: ym + '-01', bonus: cur.bonus, incentive: cur.incentive, travel_expense: cur.travel_expense || 0, other_deduction: cur.other_deduction, note: cur.note || '', [field]: value });
      toast.success('Saved', { detail: `${s.employee.full_name} · ${field.replace('_', ' ')} ${inr(value)}` });
      adj.reload();
    } catch (e) { toast.error('Couldn’t save', { detail: friendlyError(e) }); }
  };

  const openPreview = async (s) => {
    const { payslipPdf } = await import('../../lib/payslipPdf.js');
    setPreview({ s, bytes: await payslipPdf(s, slipBrand) });
  };

  const generateAll = async () => {
    setGen('save');
    try {
      await api.savePayslips(ym, slips);
      toast.success(`Payslips generated for ${slips.length} employees`, { detail: `${monthLabel(ym)} · employees can now see them in Payslips. Nothing is emailed until you click Email payslips.` });
    } catch (e) { toast.error('Couldn’t generate payslips', { detail: friendlyError(e) }); } finally { setGen(''); }
  };
  const emailAll = async (employeeId) => {
    if (!employeeId && !window.confirm(`Email the ${monthLabel(ym)} salary slip and leave report to all ${slips.length} employees? Anyone already emailed for this month is skipped.`)) return;
    try {
      await api.queuePayslips({ month: ym, employee_code: employeeId ? slips.find((x) => x.employee.id === employeeId)?.employee.emp_code : null, resend: !!employeeId });
      toast.success('Emails queued', { detail: `${employeeId ? 'Salary slip' : 'Salary slips'} and leave report${employeeId ? '' : 's'} go out within about 10 minutes.` });
    } catch (e) { toast.error('Couldn’t queue the emails', { detail: friendlyError(e) }); }
  };
  const downloadAll = async () => {
    setGen('pdf');
    try {
      const { payslipsCombinedPdf } = await import('../../lib/payslipPdf.js');
      saveBytes(await payslipsCombinedPdf(slips, slipBrand), `Salary-slips-${ym}.pdf`);
      toast.success('All payslips downloaded', { detail: `${slips.length} slips in one PDF` });
    } catch (e) { toast.error('Couldn’t create the PDF', { detail: friendlyError(e) }); } finally { setGen(''); }
  };

  const exportCompliance = async () => {
    setComp((c) => ({ ...c, busy: true }));
    try {
      const people = await api.compliancePanExport(comp.purpose);
      await saveWorkbook((await import('../../lib/report.js')).complianceWorkbook({ ym, purpose: comp.purpose, people, slips: slips || [] }), `Compliance-${ym}-unmasked.xlsx`);
      toast.success('Compliance file exported', { detail: `${people.length} people · full PAN · this export is logged` });
      setComp(null);
    } catch (e) { toast.error('Couldn’t export', { detail: friendlyError(e) }); setComp((c) => c && { ...c, busy: false }); }
  };

  const exportX = async () => { await saveWorkbook((await import('../../lib/report.js')).payrollWorkbook({ ym, slips }), `Payroll-${ym}.xlsx`); toast.success('Payroll exported for the bank', { detail: `${monthLabel(ym)} · ${inr(total)}` }); };

  const loading = !slips;
  return (
    <div>
      <PageHeader title="Payroll" subtitle="Bonus, incentive, travel expense and other deduction save as you leave each box. Travel expense is paid in full on top of salary. Generate saves the slips; Email payslips sends them."
        actions={<><MonthSwitcher value={ym} onChange={setYm} max={monthOf(today)} /><button className="btn-outline" onClick={exportX} disabled={!slips?.length}><Download className="w-4 h-4" />Excel for bank</button>{fullPan && <button className="btn-outline" onClick={() => setComp({ purpose: 'TDS / Form 24Q', busy: false })} disabled={!slips}><ShieldCheck className="w-4 h-4" />Export unmasked for compliance</button>}</>} />
      <ErrorNote error={emps.error || att.error || leaves.error || adj.error} onRetry={() => { att.reload(); adj.reload(); }} />

      <section className="rounded-3xl bg-navy text-white p-5 sm:p-7 mb-5 flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="text-white/60 text-[15px]">Total payout · {monthLabel(ym)}</div>
          <div className="font-display font-extrabold text-[38px] sm:text-[48px] leading-none mt-2 tracking-tight">{loading ? <Skeleton className="h-12 w-56 !bg-white/10" /> : <CountUp value={total} format={(v) => inr(v)} />}</div>
        </div>
        <div className="flex flex-col items-start sm:items-end gap-3">
          {slips && <div className="text-white/60 text-[14px] num">{slips.length} people · {slips.reduce((a, s) => a + s.lop_days, 0)} loss-of-pay days{ym === monthOf(today) ? ' · month in progress' : ''}</div>}
          <div className="flex flex-wrap gap-2">
            <button className="btn bg-white text-navy hover:bg-white/90" onClick={generateAll} disabled={!slips?.length || !!gen}><Send className="w-4 h-4" />{gen === 'save' ? 'Generating…' : 'Generate all payslips'}</button>
            {canEmail && <button className="btn border border-white/25 text-white hover:bg-white/10" onClick={() => emailAll()} disabled={!slips?.length}><Mail className="w-4 h-4" />Email payslips</button>}
            <button className="btn border border-white/25 text-white hover:bg-white/10" onClick={downloadAll} disabled={!slips?.length || !!gen}><FileStack className="w-4 h-4" />{gen === 'pdf' ? 'Preparing…' : 'Download all (PDF)'}</button>
          </div>
        </div>
      </section>

      <section className="card overflow-hidden">
        {loading ? <div className="p-5"><Skeleton className="h-72" /></div> : slips.length === 0 ? <EmptyState icon={Banknote} title="No one to pay this month">Add employees with a joining date on or before the end of {monthLabel(ym)}.</EmptyState> : (
          <div className="overflow-x-auto">
            <table className="w-full text-[14px] num">
              <thead><tr className="text-left text-[13px] text-muted bg-surface-2 border-b border-line/70">
                <th className="font-medium px-5 py-3 min-w-[200px]">Employee</th><th className="font-medium px-3 text-right">Salary</th><th className="font-medium px-3 text-right">Paid days</th><th className="font-medium px-3 text-right">LOP</th><th className="font-medium px-3 text-right">Earned</th>
                <th className="font-medium px-2 text-right">Bonus</th><th className="font-medium px-2 text-right">Incentive</th><th className="font-medium px-2 text-right">Travel expense</th><th className="font-medium px-2 text-right">Other deduction</th><th className="font-medium px-3 text-right">Net pay</th><th className="px-3" />
              </tr></thead>
              <tbody className="divide-y divide-line/60">
                {slips.map((s) => {
                  const earned = s.earnings[0].amount - s.deductions[0].amount;
                  return (
                    <tr key={s.employee.id} className="hover:bg-surface-2/60">
                      <td className="px-5 py-2.5"><div className="flex items-center gap-3"><Avatar name={s.employee.full_name} size={32} /><div className="min-w-0"><div className="font-medium truncate">{s.employee.full_name}</div><div className="text-[12px] text-muted">{s.employee.emp_code}</div></div></div></td>
                      <td className="px-3 text-right">{inr(s.earnings[0].amount)}</td>
                      <td className="px-3 text-right">{s.paid_days}<span className="text-muted">/{s.days_in_month}</span></td>
                      <td className={`px-3 text-right ${s.lop_days ? 'text-absent font-semibold' : 'text-muted'}`}>{s.lop_days}</td>
                      <td className="px-3 text-right">{inr(earned)}</td>
                      <td className="px-2 text-right"><MoneyInput label={`Bonus for ${s.employee.full_name}`} value={s.earnings[1].amount} onCommit={(v) => saveAdj(s, 'bonus', v)} /></td>
                      <td className="px-2 text-right"><MoneyInput label={`Incentive for ${s.employee.full_name}`} value={s.earnings[2].amount} onCommit={(v) => saveAdj(s, 'incentive', v)} /></td>
                      <td className="px-2 text-right"><MoneyInput label={`Travel expense for ${s.employee.full_name}`} value={s.earnings[3]?.amount || 0} onCommit={(v) => saveAdj(s, 'travel_expense', v)} /></td>
                      <td className="px-2 text-right"><MoneyInput label={`Other deduction for ${s.employee.full_name}`} value={s.deductions[1].amount} onCommit={(v) => saveAdj(s, 'other_deduction', v)} /></td>
                      <td className="px-3 text-right font-display font-bold text-[15px] whitespace-nowrap">{inr(s.net_pay)}</td>
                      <td className="px-3 text-right whitespace-nowrap">{canEmail && <button className="btn-icon" onClick={() => emailAll(s.employee.id)} aria-label={`Email slip to ${s.employee.full_name}`} title="Email slip and leave report"><Mail className="w-5 h-5" /></button>}<button className="btn-icon" onClick={() => openPreview(s)} aria-label={`Preview slip for ${s.employee.full_name}`} title="Preview slip"><Eye className="w-5 h-5" /></button></td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot><tr className="bg-surface-2 border-t border-line/70"><td className="px-5 py-3 font-semibold" colSpan={9}>Total payout</td><td className="px-3 text-right font-display font-extrabold text-[16px] whitespace-nowrap">{inr(total)}</td><td /></tr></tfoot>
            </table>
          </div>
        )}
      </section>

      <Modal open={!!comp} onClose={() => setComp(null)} title="Export unmasked for compliance" subtitle={`${monthLabel(ym)} · full PAN, UAN and ESIC number`}
        footer={<><button type="button" className="btn-ghost" onClick={() => setComp(null)}>Cancel</button><button type="button" className="btn-primary" onClick={exportCompliance} disabled={comp?.busy}>{comp?.busy ? 'Exporting…' : 'Export'}</button></>}>
        {comp && (
          <div className="grid gap-4">
            <Select label="What is it for?" name="purpose" value={comp.purpose} onChange={(e) => setComp((c) => ({ ...c, purpose: e.target.value }))}>
              {['TDS / Form 24Q', 'EPF return', 'ESIC return', 'Other statutory filing'].map((p) => <option key={p} value={p}>{p}</option>)}
            </Select>
            <p className="text-[14px] text-muted">The file has everyone’s full PAN. Your name, each employee and the time are written to the audit log. The standard Excel files keep PAN masked.</p>
          </div>
        )}
      </Modal>
      <DocViewer open={!!preview} onClose={() => setPreview(null)} title={preview ? `Slip preview — ${preview.s.employee.full_name}` : ''} subtitle={preview ? monthLabel(ym) : ''}
        bytes={preview?.bytes} name={preview ? `Salary-slip-${preview.s.employee.emp_code}-${ym}.pdf` : 'slip.pdf'} />
    </div>
  );
}
