'use client';

import { useState } from 'react';
import type { MacroStep, MacroWorkflow } from '@/lib/types';
import { readPrivate, writePrivate } from '@/lib/secureSession';

export function MacroLibrary({ deviceId, steps, busy, load }: {
  deviceId:string; steps:MacroStep[]; busy:boolean; load:(steps:MacroStep[])=>void;
}) {
  const key = 'library/' + deviceId;
  const [library,setLibrary] = useState<MacroWorkflow[]>(() => JSON.parse(readPrivate(key) || '[]'));
  const [name,setName] = useState('');
  const [selected,setSelected] = useState('');
  const entry = library.find(item => item.id === selected);

  function save(next:MacroWorkflow[]) {
    writePrivate(key,JSON.stringify(next));
    setLibrary(next);
  }

  return <details className="rounded-xl border border-white/10 px-3 py-2 text-xs text-slate-300">
    <summary className="cursor-pointer">My macros ({library.length})</summary>
    <fieldset disabled={busy} className="mt-3 grid grid-cols-[1fr_auto] items-center gap-2 min-w-0">
      <input className="min-w-0 rounded-lg bg-slate-950 p-2" placeholder="Name this version"
        aria-label="Macro name" maxLength={64} value={name} onChange={e => setName(e.target.value)}/>
      <button className="text-indigo-200 disabled:opacity-40" disabled={!steps.length || !name.trim()}
        onClick={() => {
          const item = {id:crypto.randomUUID(),name:name.trim(),createdAt:Date.now(),steps};
          save([item,...library]);
          setSelected(item.id);
          setName('');
        }}>Save</button>
      {!!library.length && <>
        <select className="col-span-2 w-full rounded-lg bg-slate-950 p-2" aria-label="Saved macros"
          value={selected} onChange={e => setSelected(e.target.value)}>
          <option value="">Select a version</option>
          {library.map(item => <option key={item.id} value={item.id}>
            {item.name} · {new Date(item.createdAt).toLocaleString()}
          </option>)}
        </select>
        {entry && <>
          <button className="text-left text-indigo-200" onClick={() => {
            if (!steps.length || confirm('Replace your current draft with this version?')) load(entry.steps);
          }}>Load {entry.steps.length} steps</button>
          <button className="text-rose-300" onClick={() => {
            if (confirm('Delete this saved version?')) {
              save(library.filter(item => item !== entry));
              setSelected('');
            }
          }}>Delete</button>
        </>}
      </>}
    </fieldset>
  </details>;
}
