'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { Connection, forget, unlock } from '@/lib/secureSession';

export function SecureGate({children,mode,onBack}:{mode:'mirror'|'re';onBack:()=>void;children:(session:Connection,lock:()=>void)=>React.ReactNode}) {
  const [session,setSession] = useState<Connection>();
  const [setup,setSetup] = useState<boolean>();
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const lock = useCallback(() => {
    forget();
    setSession(undefined);
    setError('');
  },[]);
  useEffect(() => {
    if (session) return;
    fetch('/secure/status',{cache:'no-store'}).then(async r => {
      if (!r.ok) throw Error();
      setSetup((await r.json()).setup);
    }).catch(() => setError('Secure connection unavailable. Restart Aether Mirror.'));
  },[session]);
  useEffect(() => {
    window.addEventListener('pagehide',lock);
    return () => window.removeEventListener('pagehide',lock);
  },[lock]);
  if (session) return <>{children(session,lock)}</>;
  return <main className="grid h-screen place-items-center bg-[#080406] p-6 overflow-auto">
    <form className="ultra-glass-card w-full max-w-sm rounded-3xl p-7 space-y-5" onSubmit={async e => {
      e.preventDefault();
      const form = new FormData(e.currentTarget);
      e.currentTarget.reset();
      setBusy(true);
      setError('');
      try {
        setSession(await unlock(String(form.get('username')),String(form.get('password')),mode));
        setSetup(false);
      } catch {
        setError('Could not unlock. Check your details, close other sessions and try again.');
      } finally { setBusy(false); }
    }}>
      <ShieldCheck className="text-rose-400" size={32}/>
      <h1 className="text-xl font-semibold">{mode === 'mirror' ? 'Screen Mirror' : 'Android Reverse Engineer'}</h1>
      <p className="text-sm text-slate-300">{setup ? 'Create the workspace owner account. These credentials will be used for future logins.' : 'Sign in to connect your phone.'}</p>
      <input name="username" required minLength={3} maxLength={64} pattern="[A-Za-z0-9._-]+" autoComplete="username" aria-label="Username" placeholder="Username"
        className="w-full rounded-xl p-3 bg-slate-900 border border-slate-700"/>
      <input name="password" type="password" required minLength={12} maxLength={256} aria-label="Password"
        autoComplete={setup?'new-password':'current-password'} placeholder={setup?'Password (12+ characters)':'Password'}
        className="w-full rounded-xl p-3 bg-slate-900 border border-slate-700"/>
      {error && <p role="alert" className="text-xs text-amber-200">{error}</p>}
      <button disabled={busy || setup === undefined} className="w-full rounded-xl p-3 font-semibold bg-red-700 hover:bg-red-600 disabled:opacity-50">
        {busy?'Opening…':setup?'Set up Secure Mode':'Unlock'}
      </button>
      <button type="button" disabled={busy} onClick={onBack} className="w-full text-sm text-slate-300 hover:text-white">Back to mode selection</button>
    </form>
  </main>;
}
