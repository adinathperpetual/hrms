// HR → Compliance: labour-law registrations, registers, filings and notices for the company,
// and the joining / PF / tax / exit forms for each employee (checklist in lib/compliance.js).
import { useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ShieldCheck } from 'lucide-react';
import ComplianceList from '../../components/ComplianceList.jsx';
import { useAsync } from '../../components/hooks.js';
import { PageHeader, Segmented, Select, ErrorNote, SkeletonRows, EmptyState, Avatar } from '../../components/ui.jsx';
import { api } from '../../data/api.js';
import { useApp } from '../../components/AppContext.jsx';
import { isSettingsAdminRole } from '../../lib/roles.js';
import { useState } from 'react';
import { COMPANY_GROUPS, EMPLOYEE_GROUPS, itemsFor, companyItems, progress, LAW_BASIS, SCHEMES, activeSchemes } from '../../lib/compliance.js';
import { Toggle } from '../../components/ui.jsx';
import { useToast } from '../../components/Toast.jsx';
import { friendlyError } from '../../data/api.js';

function Bar({ pct }) {
  return <div className="h-2 rounded-full bg-line/60 overflow-hidden"><div className="h-full rounded-full bg-present" style={{ width: `${pct}%` }} /></div>;
}

export default function Compliance() {
  const [params, setParams] = useSearchParams();
  // A settings admin sees only the company checklist, never employees' forms.
  const { me } = useApp();
  const companyOnly = isSettingsAdminRole(me?.role);
  const tab = params.get('tab') === 'employees' && !companyOnly ? 'employees' : 'company';
  const empId = params.get('emp') || '';
  const go = (next) => setParams({ tab: 'employees', ...next }, { replace: true });
  const emps = useAsync(() => api.listEmployees(), []);
  const recs = useAsync(() => api.listCompliance({ all: true }), []);
  const companyRecs = (recs.data || []).filter((r) => !r.employee_id);
  const schemes = activeSchemes(companyRecs);
  const cItems = companyItems(schemes);
  const companyP = progress(cItems, companyRecs);
  const toast = useToast();
  const [switching, setSwitching] = useState('');
  const setScheme = async (s, on) => {
    setSwitching(s.key);
    try {
      await api.saveCompliance({ item_key: s.item, status: on ? 'pending' : 'na', note: on ? '' : `${s.label} does not apply to us yet.` });
      toast.success(on ? `${s.label} turned on` : `${s.label} turned off`, { detail: on ? 'Its filings and employee forms are back on the checklists.' : 'Hidden until you turn it on. Forms already saved for employees are kept.' });
      recs.reload();
    } catch (e) { toast.error('Couldn’t change it', { detail: friendlyError(e) }); } finally { setSwitching(''); }
  };
  const people = useMemo(() => (emps.data || []).filter((e) => e.active || (recs.data || []).some((r) => r.employee_id === e.id))
    .map((e) => ({ e, p: progress(itemsFor(e, schemes), (recs.data || []).filter((r) => r.employee_id === e.id)) }))
    .sort((a, b) => a.p.pct - b.p.pct || a.e.full_name.localeCompare(b.e.full_name)), [emps.data, recs.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const emp = (emps.data || []).find((e) => e.id === empId);

  return (
    <div>
      <PageHeader title="Compliance" subtitle={`Labour-law registrations, registers, filings and employee forms (${LAW_BASIS}). Attach the proof to each item.`} />
      {!companyOnly && <Segmented id="cmp-tab" value={tab} onChange={(v) => setParams({ tab: v }, { replace: true })} className="mb-4"
        options={[{ value: 'company', label: 'Company' }, { value: 'employees', label: 'Employees' }]} />}
      <ErrorNote error={emps.error || recs.error} onRetry={() => { emps.reload(); recs.reload(); }} />
      {!recs.data || !emps.data ? <div className="card p-5"><SkeletonRows rows={5} /></div> : tab === 'company' ? (
        <>
          <div className="card p-5 mb-5">
            <div className="flex items-center justify-between gap-3 mb-2"><span className="font-medium">Company checklist</span><span className="text-[14px] text-muted num">{companyP.done}/{companyP.total} done{companyP.expired ? ` · ${companyP.expired} due again` : ''}</span></div>
            <Bar pct={companyP.pct} />
          </div>
          <section className="card p-5 mb-5">
            <h2 className="section-title">Schemes that apply to us</h2>
            <p className="hint !mt-0.5">Turn one on when you register for it. Its monthly filings and the forms for each employee then appear on the checklists.</p>
            <div className="mt-3 divide-y divide-line/60">
              {SCHEMES.map((s) => <div key={s.key} className={switching === s.key ? 'opacity-60 pointer-events-none' : ''}><Toggle label={s.label} hint={schemes[s.key] ? s.hint : 'Off: does not apply to us yet.'} checked={schemes[s.key]} onChange={(on) => setScheme(s, on)} /></div>)}
            </div>
          </section>
          <ComplianceList items={cItems} groups={COMPANY_GROUPS} records={companyRecs} onSaved={recs.reload} />
        </>
      ) : (
        <div className="grid gap-5 lg:grid-cols-[300px_1fr] items-start">
          <section className="card overflow-hidden lg:sticky lg:top-4">
            <div className="p-4 lg:hidden">
              <Select label="Employee" name="cmp-emp" value={empId} onChange={(e) => go({ emp: e.target.value })}>
                <option value="">Choose…</option>
                {people.map(({ e, p }) => <option key={e.id} value={e.id}>{e.full_name} ({p.pct}%)</option>)}
              </Select>
            </div>
            <ul className="hidden lg:block divide-y divide-line/60 max-h-[70vh] overflow-y-auto">
              {people.map(({ e, p }) => (
                <li key={e.id}>
                  <button type="button" onClick={() => go({ emp: e.id })} aria-current={e.id === empId ? 'true' : undefined}
                    className={`w-full text-left flex items-center gap-3 px-4 py-3 min-h-[60px] ${e.id === empId ? 'bg-cobalt-50 dark:bg-cobalt/15' : 'hover:bg-surface-2'}`}>
                    <Avatar name={e.full_name} size={34} />
                    <span className="flex-1 min-w-0"><span className="block font-medium truncate">{e.full_name}{!e.active && <span className="text-muted font-normal"> · left</span>}</span><span className="block mt-1"><Bar pct={p.pct} /></span></span>
                    <span className="text-[13px] text-muted num w-10 text-right">{p.pct}%</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
          {!emp ? (
            <div className="card"><EmptyState icon={ShieldCheck} title="Choose an employee">See and update the joining, PF / ESIC, tax and exit forms for each person. Exit items appear once someone has left.</EmptyState></div>
          ) : (
            <div>
              <div className="card p-5 mb-5 flex items-center gap-3">
                <Avatar name={emp.full_name} size={40} />
                <div className="flex-1 min-w-0"><div className="font-semibold truncate">{emp.full_name}</div><div className="text-[13px] text-muted truncate">{emp.emp_code} · {emp.designation || '—'}</div></div>
              </div>
              <ComplianceList items={itemsFor(emp, schemes)} groups={EMPLOYEE_GROUPS} records={(recs.data || []).filter((r) => r.employee_id === emp.id)} employeeId={emp.id} onSaved={recs.reload} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
