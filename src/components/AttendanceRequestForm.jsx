import { useState } from 'react';
import Modal from './Modal.jsx';
import { TextInput, Field } from './ui.jsx';
import { useToast } from './Toast.jsx';
import { api, friendlyError } from '../data/api.js';
import { fmtDate, fmtTime, todayIST } from '../lib/dates.js';

export const REQUEST_TYPES = {
  missed_punch: 'Missed punch-out',
  late_arrival: 'Late arrival',
  work_from_office: 'I was in the office (no punch)',
  wfh: 'Work from home',
  client_visit: 'Client visit',
};

/**
 * One form for every attendance request (attendance_regularizations).
 * The employee picks the kind, the date and gives a reason; HR or their manager
 * then decides the day as Present, Half day or Absent.
 * A missed punch-out stays "Incomplete" (unpaid) until it is decided.
 */
export default function AttendanceRequestForm({ open, onClose, date, row, type: initialType, onDone }) {
  const toast = useToast();
  const [type, setType] = useState(initialType || (row?.in_time && !row?.out_time ? 'missed_punch' : 'work_from_office'));
  const [day, setDay] = useState(date || todayIST());
  const [inTime, setInTime] = useState('10:00');
  // Forgot to punch out today: the time defaults to now (it can't be later than now).
  const forgotToday = (initialType === 'missed_punch' || (!initialType && row?.in_time && !row?.out_time)) && (date || todayIST()) === todayIST();
  const nowHM = () => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
  const [outTime, setOutTime] = useState(forgotToday ? nowHM() : '19:00');
  const [reason, setReason] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const times = type === 'missed_punch' || type === 'work_from_office';
  const submit = async (e) => {
    e.preventDefault();
    if (reason.trim().length < 3) { setErr('Add a reason so it can be approved.'); return; }
    if (type === 'missed_punch' && day === todayIST() && outTime > nowHM()) { setErr('The time you left can’t be later than now.'); return; }
    setBusy(true); setErr('');
    try {
      await api.requestAttendanceChange({
        type, date: day, reason: reason.trim(),
        inTime: type === 'work_from_office' ? inTime : null, outTime: times ? outTime : null,
      });
      toast.success('Request sent for approval', { detail: `${REQUEST_TYPES[type]} · ${fmtDate(day)}` });
      onDone?.(); onClose();
    } catch (x) { setErr(friendlyError(x)); } finally { setBusy(false); }
  };
  const subtitle = forgotToday && type === 'missed_punch'
    ? `You punched in at ${fmtTime(row?.in_time)}. Enter the time you left the office; HR or your manager approves it.`
    : row?.in_time && !row?.out_time
    ? `You punched in at ${fmtTime(row.in_time)} but did not punch out. Until it is approved, this day is not paid.`
    : 'HR or your manager will mark the day Present, Half day or Absent.';
  return (
    <Modal open={open} onClose={onClose} title={forgotToday && type === 'missed_punch' ? 'Forgot to punch out' : 'Attendance request'} subtitle={subtitle}
      footer={<><button type="button" className="btn-ghost" onClick={onClose}>Cancel</button><button form="areq-form" className="btn-primary" disabled={busy}>{busy ? 'Sending…' : 'Send for approval'}</button></>}>
      <form id="areq-form" onSubmit={submit} className="space-y-4 pb-2">
        {!(forgotToday && initialType === 'missed_punch') && <Field label="Request for" htmlFor="areq-type">
          <select id="areq-type" className="input" value={type} onChange={(e) => setType(e.target.value)}>
            {Object.entries(REQUEST_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </Field>}
        <TextInput label="Date" name="areq-date" type="date" value={day} onChange={(e) => setDay(e.target.value)} disabled={!!date} />
        {type === 'work_from_office' && <TextInput label="Time you came in" name="areq-in" type="time" value={inTime} onChange={(e) => setInTime(e.target.value)} />}
        {times && <TextInput label="Time you left" name="areq-out" type="time" value={outTime} onChange={(e) => setOutTime(e.target.value)} />}
        <Field label="Reason (required)" htmlFor="areq-reason"><textarea id="areq-reason" className="input py-2.5 min-h-[76px]" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Forgot to punch out, left at 7 pm after the client call" /></Field>
        {err && <p className="err" role="alert">{err}</p>}
      </form>
    </Modal>
  );
}
