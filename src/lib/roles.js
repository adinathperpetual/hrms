// Who can do what in the HRMS.
// The database has four roles: employee, manager, hr and admin.
// The admin can do everything HR can (and also change people's roles), so every
// "is this person HR?" check in the app should use isHrRole, never role === 'hr'.

export const ROLE_LABELS = { employee: 'Employee', manager: 'Manager', hr: 'HR', admin: 'Admin' };

// True for HR and the admin: both get the HR desk, all employees and payroll.
export const isHrRole = (role) => role === 'hr' || role === 'admin';

// Only the admin can give someone a role or change it (the database enforces this too).
export const isAdminRole = (role) => role === 'admin';

// Plain name of a role for screens and Excel files, e.g. 'hr' -> 'HR'.
export const roleLabel = (role) => ROLE_LABELS[role] || 'Employee';

// What each role can see, shown under the Role box on the employee form.
export const ROLE_HINTS = {
  employee: 'Sees only their own data.',
  manager: 'Sees their own data, and approves leave and attendance for the people who report to them. Never sees salary.',
  hr: 'Can see and change everyone’s data, but can’t change roles.',
  admin: 'Can do everything HR can, and change people’s roles.',
};
