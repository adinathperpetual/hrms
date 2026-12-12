-- Undo for 2026-12-12_fill_perpetual_signoff.sql: empties Perpetual's sign-off boxes
-- again, but only where they still hold the wording that change put in
-- (anything HR has since written is kept).
update settings s set
  sign_off_letter  = case when s.sign_off_letter  = E'Yours sincerely,\nFor {company}' then null else s.sign_off_letter end,
  sign_off_email   = case when s.sign_off_email   = E'Warm regards,\nHR Team, {company}' then null else s.sign_off_email end,
  sign_off_payslip = case when s.sign_off_payslip = 'This is a computer-generated salary slip and does not require a signature.' then null else s.sign_off_payslip end
from companies c
where c.id = s.company_id and c.code = 'perpetual';
