import React from 'react';

export default function TotpCodeInput({ value, onChange, disabled }) {
  return (
    <label className="block text-sm font-medium text-slate-800">
      Authenticator code
      <input
        type="text"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]{6}"
        maxLength={6}
        required
        value={value}
        onChange={event => onChange(event.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
        disabled={disabled}
        className="mt-1.5 min-h-[48px] w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-base tabular-nums tracking-[0.22em] text-slate-950 focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-600 disabled:opacity-60"
      />
    </label>
  );
}
