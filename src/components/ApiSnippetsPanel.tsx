import { useEffect, useState, type FormEvent } from 'react';
import { Copy, Link2, Plus, RefreshCw, Trash2, XCircle } from 'lucide-react';
import { api } from '../lib/api';

type Snippet = Awaited<ReturnType<typeof api.getApiSnippets>>['snippets'][number];
type Share = Awaited<ReturnType<typeof api.getApiShares>>['shares'][number];

export function ApiSnippetsPanel() {
  const [snippets, setSnippets] = useState<Snippet[]>([]);
  const [shares, setShares] = useState<Share[]>([]);
  const [title, setTitle] = useState('');
  const [language, setLanguage] = useState('javascript');
  const [code, setCode] = useState('');
  const [visibility, setVisibility] = useState<'public' | 'private'>('public');
  const [recipient, setRecipient] = useState('');
  const [expires, setExpires] = useState('0');
  const [selected, setSelected] = useState('');
  const [generatedUrl, setGeneratedUrl] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function load() {
    const [s, sh] = await Promise.all([api.getApiSnippets(), api.getApiShares()]);
    setSnippets(s.snippets);
    setShares(sh.shares);
  }
  useEffect(() => { void load().catch((e) => setError(e instanceof Error ? e.message : 'تعذر تحميل المكتبة.')); }, []);

  async function create(e: FormEvent) {
    e.preventDefault(); setError(''); setBusy(true);
    try {
      await api.createApiSnippet({ title, language, code });
      setTitle(''); setCode(''); await load();
    } catch (e) { setError(e instanceof Error ? e.message : 'تعذر حفظ الكود.'); }
    finally { setBusy(false); }
  }

  async function share() {
    if (!selected) { setError('اختار كود الأول.'); return; }
    setError(''); setBusy(true);
    try {
      const result = await api.shareApiSnippet(selected, {
        visibility,
        ...(visibility === 'private' ? { recipientUsername: recipient } : {}),
        expiresInDays: expires === '0' ? null : Number(expires),
      });
      setGeneratedUrl(result.url); await load();
    } catch (e) { setError(e instanceof Error ? e.message : 'تعذر إنشاء الرابط.'); }
    finally { setBusy(false); }
  }

  async function removeSnippet(id: string) {
    if (!window.confirm('متأكد من حذف الكود وكل روابط مشاركته؟')) return;
    try { await api.deleteApiSnippet(id); await load(); if (selected === id) setSelected(''); }
    catch (e) { setError(e instanceof Error ? e.message : 'تعذر الحذف.'); }
  }

  async function revoke(id: string) {
    try { await api.revokeApiShare(id); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : 'تعذر إيقاف الرابط.'); }
  }

  return (
    <div className="space-y-5" dir="rtl">
      <section className="rh-surface rounded-2xl p-5">
        <div className="mb-4 flex items-center justify-between gap-3">
          <div><h2 className="text-lg font-black text-[#111111]">مكتبة ROSSI API</h2><p className="mt-1 text-xs text-[#4b5563]">إضافة أكواد JavaScript ومشاركتها بروابط قراءة فقط.</p></div>
          <button type="button" onClick={() => void load()} className="rounded-lg border-2 border-[#111111] p-2"><RefreshCw className="h-4 w-4" /></button>
        </div>
        {error && <div className="mb-3 rounded-lg border border-red-700 bg-red-50 p-3 text-xs text-red-800">{error}</div>}
        <form onSubmit={create} className="space-y-3">
          <input value={title} onChange={e => setTitle(e.target.value)} required minLength={2} maxLength={100} placeholder="اسم الكود" className="w-full rounded-lg border-2 border-[#111111] bg-white p-3 text-sm" />
          <select value={language} onChange={e => setLanguage(e.target.value)} className="rounded-lg border-2 border-[#111111] bg-white p-2 text-sm"><option value="javascript">JavaScript</option><option value="typescript">TypeScript</option><option value="json">JSON</option><option value="python">Python</option><option value="bash">Bash</option></select>
          <textarea value={code} onChange={e => setCode(e.target.value)} required maxLength={30000} rows={9} placeholder="الصق الكود هنا..." className="w-full rounded-lg border-2 border-[#111111] bg-[#111827] p-3 font-mono text-xs text-green-300" />
          <button disabled={busy} className="rh-btn-crimson flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-bold disabled:opacity-50"><Plus className="h-4 w-4" /> حفظ الكود</button>
        </form>
      </section>

      <section className="rh-surface rounded-2xl p-5">
        <h3 className="mb-3 font-black text-[#111111]">إنشاء رابط مشاركة</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <select value={selected} onChange={e => setSelected(e.target.value)} className="rounded-lg border-2 border-[#111111] bg-white p-2 text-sm"><option value="">اختار الكود</option>{snippets.map(s => <option key={s.id} value={s.id}>{s.title}</option>)}</select>
          <select value={visibility} onChange={e => setVisibility(e.target.value as 'public' | 'private')} className="rounded-lg border-2 border-[#111111] bg-white p-2 text-sm"><option value="public">عام — أي شخص معه الرابط</option><option value="private">خاص — حساب محدد فقط</option></select>
          {visibility === 'private' && <input value={recipient} onChange={e => setRecipient(e.target.value)} placeholder="اسم مستخدم الحساب المسموح له" className="rounded-lg border-2 border-[#111111] bg-white p-2 text-sm" />}
          <select value={expires} onChange={e => setExpires(e.target.value)} className="rounded-lg border-2 border-[#111111] bg-white p-2 text-sm"><option value="0">بدون انتهاء</option><option value="1">يوم واحد</option><option value="7">7 أيام</option><option value="30">30 يوماً</option><option value="90">90 يوماً</option></select>
        </div>
        <button type="button" disabled={busy || !selected || (visibility === 'private' && !recipient.trim())} onClick={() => void share()} className="rh-btn-crimson mt-3 flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-bold disabled:opacity-50"><Link2 className="h-4 w-4" /> إنشاء الرابط</button>
        {generatedUrl && <div className="mt-3 break-all rounded-lg border-2 border-[#111111] bg-white p-3 text-xs text-[#111111]"><div className="mb-2 font-bold">الرابط جاهز — انسخه وابعته:</div>{generatedUrl}<button type="button" onClick={() => void navigator.clipboard.writeText(generatedUrl)} className="mt-2 flex items-center gap-1 font-bold text-blue-700"><Copy className="h-3.5 w-3.5" /> نسخ الرابط</button></div>}
      </section>

      <section className="rh-surface rounded-2xl p-5">
        <h3 className="mb-3 font-black text-[#111111]">الأكواد المنشورة ({snippets.length})</h3>
        <div className="space-y-2">{snippets.map(s => <div key={s.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border-2 border-[#111111] bg-white p-3"><div><div className="font-bold text-[#111111]">{s.title}</div><div className="text-[11px] text-[#4b5563]">{s.language} · {s.active_shares} رابط نشط</div></div><button type="button" onClick={() => void removeSnippet(s.id)} className="rounded-lg border border-red-700 p-2 text-red-700"><Trash2 className="h-4 w-4" /></button></div>)}</div>
      </section>

      <section className="rh-surface rounded-2xl p-5">
        <h3 className="mb-3 font-black text-[#111111]">روابط المشاركة ({shares.length})</h3>
        <div className="space-y-2">{shares.map(sh => <div key={sh.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#111111] bg-white p-3 text-xs"><div><div className="font-bold text-[#111111]">{sh.title}</div><div className="text-[#4b5563]">{sh.visibility === 'private' ? 'خاص: @' + sh.recipient_username : 'عام'} · {sh.is_active ? 'نشط' : 'متوقف'}{sh.expires_at ? ' · ينتهي ' + new Date(sh.expires_at).toLocaleDateString('ar-EG') : ''}</div></div>{sh.is_active === 1 && <button type="button" onClick={() => void revoke(sh.id)} className="flex items-center gap-1 rounded-lg border border-red-700 px-2 py-1 text-red-700"><XCircle className="h-3.5 w-3.5" /> إيقاف الرابط</button>}</div>)}</div>
      </section>
    </div>
  );
}
