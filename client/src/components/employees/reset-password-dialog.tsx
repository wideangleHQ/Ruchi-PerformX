'use client';

import { useState } from 'react';
import { employeesApi, type EmployeeRow } from '@/api/employees';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { adminResetPasswordSchema } from '@/lib/validation';

/**
 * Set a new password for one employee. Mounted only while open, so the typed
 * password is dropped with it on close. The values never go through a query
 * cache, which would hold them after the request.
 */
export function ResetPasswordDialog({ employee, onClose }: { employee: EmployeeRow; onClose: () => void }) {
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [show, setShow] = useState(false);
  const [errors, setErrors] = useState<{ newPassword?: string; confirmPassword?: string }>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setFailure(null);
    const parsed = adminResetPasswordSchema.safeParse({ newPassword, confirmPassword });
    if (!parsed.success) {
      const fields = parsed.error.flatten().fieldErrors;
      setErrors({ newPassword: fields.newPassword?.[0], confirmPassword: fields.confirmPassword?.[0] });
      return;
    }
    setErrors({});
    setSaving(true);
    try {
      const result = await employeesApi.resetPassword(employee.id, parsed.data);
      setNewPassword('');
      setConfirmPassword('');
      setDone(result.message);
    } catch (caught) {
      const message = (caught as { response?: { data?: { message?: string | string[] } } }).response?.data?.message;
      setFailure(Array.isArray(message) ? message.join('. ') : (message ?? 'The password could not be updated.'));
    } finally {
      setSaving(false);
    }
  };

  const field = (
    id: 'newPassword' | 'confirmPassword',
    label: string,
    value: string,
    onChange: (next: string) => void,
  ) => (
    <div>
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        type={show ? 'text' : 'password'}
        autoComplete="new-password"
        className="mt-1"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-invalid={errors[id] ? true : undefined}
        aria-describedby={errors[id] ? `${id}-error` : undefined}
      />
      {errors[id] ? (
        <p id={`${id}-error`} role="alert" className="mt-1 text-sm text-red-600">
          {errors[id]}
        </p>
      ) : null}
    </div>
  );

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-md overflow-y-auto bg-white">
        <DialogHeader>
          <DialogTitle className="text-lg font-semibold text-slate-900">Change password</DialogTitle>
          <DialogDescription className="text-sm text-slate-500">
            {employee.fullName} (@{employee.username}
            {employee.personnelNumber ? `, ${employee.personnelNumber}` : ''}
            {employee.department ? `, ${employee.department.name}` : ''})
          </DialogDescription>
        </DialogHeader>

        {done ? (
          <div className="mt-4 space-y-4">
            <p role="status" className="text-sm text-green-700">{done}</p>
            <div className="flex justify-end">
              <Button type="button" onClick={onClose}>Close</Button>
            </div>
          </div>
        ) : (
          <form className="mt-4 space-y-4" onSubmit={submit} noValidate>
            {field('newPassword', 'New password', newPassword, setNewPassword)}
            {field('confirmPassword', 'Confirm new password', confirmPassword, setConfirmPassword)}
            <label className="flex items-center gap-2 text-sm text-slate-600">
              <input type="checkbox" checked={show} onChange={(event) => setShow(event.target.checked)} />
              Show password
            </label>
            <p className="text-xs text-slate-500">
              They are signed out everywhere and have to sign in with the new password. Give it to them privately.
            </p>
            {failure ? <p role="alert" className="text-sm text-red-600">{failure}</p> : null}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
              <Button type="submit" disabled={saving}>{saving ? 'Updating...' : 'Update password'}</Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
