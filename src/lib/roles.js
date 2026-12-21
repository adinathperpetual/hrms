// Who can do what in the HRMS.
// The database has four roles: employee, manager, hr and admin.
// The admin can do everything HR can (and also change people's roles), so every
// "is this person HR?" check in the app should use isHrRole, never role === 'hr'.

export const ROLE_LABELS = { employee: 'Employee', manager: 'Manager', hr: 'HR', admin: 'Admin', settings_admin: 'Settings admin' };

// True for HR and the admin: both get the HR desk, all employees and payroll.
export const isHrRole = (role) => role === 'hr' || role === 'admin';

// Only the admin can give someone a role or change it (the database enforces this too).
export const isAdminRole = (role) => role === 'admin';

// Settings admin: manages the company's set-up (Settings, Policies, the company compliance
// checklist) but never sees staff. The database enforces this (is_settings_admin()).
export const isSettingsAdminRole = (role) => role === 'settings_admin';
// Who gets the desk menu at all: HR, the admin and the settings admin.
export const hasDesk = (role) => isHrRole(role) || isSettingsAdminRole(role);
// The only desk pages a settings admin may open.
export const SETTINGS_ADMIN_PAGES = ['/hr/settings', '/hr/compliance'];

// Who may see full PAN ("View full PAN" and "Export unmasked for compliance"):
// HR Admin = the admin role; Payroll = an HR person whose "Payroll access" switch is on.
// General HR, managers and staff always see ABC****34F. The database enforces this (can_see_full_pan()).
export const canSeeFullPan = (me) => !!me?.active && (me.role === 'admin' || (me.role === 'hr' && !!me.payroll_access));

// Plain name of a role for screens and Excel files, e.g. 'hr' -> 'HR'.
export const roleLabel = (role) => ROLE_LABELS[role] || 'Employee';

// What each role can see, shown under the Role box on the employee form.
export const ROLE_HINTS = {
  employee: 'Sees only their own data.',
  manager: 'Sees their own data, and approves leave and attendance for the people who report to them. Never sees salary.',
  hr: 'Can see and change everyone’s data, but can’t change roles.',
  admin: 'Can do everything HR can, and change people’s roles.',
  settings_admin: 'Manages company settings, policies and the company compliance checklist. Never sees staff or their data, and is not on staff lists or payroll.',
};
