-- Fill Perpetual Capital's sign-off boxes with the wording its documents used before
-- (12 Dec 2026, on Nikhil's "Publish, fill Perpetual's").
--
-- From now on the app has no default sign-off words: a company's empty box prints
-- nothing. So that Perpetual's letters, payslip emails and salary slips look the same
-- as before, its three boxes get that same wording. HR can change it any time in
-- Settings -> Sign-off on documents. Only empty boxes are filled.
update settings s set
  sign_off_letter  = coalesce(nullif(trim(s.sign_off_letter), ''),  E'Yours sincerely,\nFor {company}'),
  sign_off_email   = coalesce(nullif(trim(s.sign_off_email), ''),   E'Warm regards,\nHR Team, {company}'),
  sign_off_payslip = coalesce(nullif(trim(s.sign_off_payslip), ''), 'This is a computer-generated salary slip and does not require a signature.')
from companies c
where c.id = s.company_id and c.code = 'perpetual';
